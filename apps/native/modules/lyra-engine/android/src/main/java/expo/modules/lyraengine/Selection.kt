package expo.modules.lyraengine

import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.net.Uri
import android.os.*
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import expo.modules.kotlin.Promise
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

object Selection {
 private val executor=java.util.concurrent.Executors.newSingleThreadExecutor()
 @Volatile var pending:Promise?=null
 private fun directory(context:Context)=File(context.noBackupFilesDir,"sources").apply{mkdirs()}
 fun info(context:Context,uri:Uri,kind:String="file"):JSONObject {
  var name=uri.lastPathSegment?:"Shared file";var size=0L
  try{context.contentResolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE),null,null,null)?.use{if(it.moveToFirst()){name=it.getString(0)?:name;if(!it.isNull(1))size=it.getLong(1)}}}catch(_:Exception){}
  return JSONObject().put("uri",uri.toString()).put("name",name).put("size",size).put("kind",kind)
 }
 fun text(context:Context,value:String):JSONObject {
  val bytes=value.toByteArray(Charsets.UTF_8);require(bytes.isNotEmpty()&&bytes.size<=256*1024){"Text must contain between 1 byte and 256 KB"}
  val file=File(directory(context),"${UUID.randomUUID()}.txt");file.outputStream().use{it.write(bytes);it.fd.sync()}
  return JSONObject().put("uri",Uri.fromFile(file).toString()).put("name","Text-${System.currentTimeMillis()}.txt").put("kind","text").put("size",bytes.size)
 }
 fun paste(context:Context):String {
  val clip=context.getSystemService(ClipboardManager::class.java).primaryClip?:return JSONObject().put("files",JSONArray()).toString()
  val files=JSONArray();val texts=mutableListOf<String>()
  for(i in 0 until clip.itemCount){val item=clip.getItemAt(i);val uri=item.uri;if(uri!=null){val mime=context.contentResolver.getType(uri)?:"";files.put(info(context,uri,if(mime.startsWith("image/")||mime.startsWith("video/")||mime.startsWith("audio/"))"media"else"file"))}else item.coerceToText(context)?.toString()?.takeIf{it.isNotEmpty()}?.let{texts.add(it)}}
  val text=texts.joinToString("\n");require(text.toByteArray().size<=256*1024){"Clipboard text is larger than 256 KB"}
  return JSONObject().put("files",files).put("text",text).toString()
 }
 @Synchronized fun pick(context:Context,activity:Activity?,kind:String,promise:Promise){
  require(kind in listOf("media","audio","folder"));check(activity!=null){"Open Lyra to select content"};check(pending==null){"A picker is already open"};pending=promise
  activity.runOnUiThread{try{activity.startActivity(Intent(activity,LyraSelectionActivity::class.java).putExtra("kind",kind))}catch(e:Exception){pending?.reject("SELECTION",e.message,null);pending=null}}
 }
 fun result(context:Context,kind:String,data:Intent?,promise:Promise){executor.execute{try{
  val selected=mutableListOf<Uri>();data?.clipData?.let{clip->for(i in 0 until clip.itemCount)clip.getItemAt(i).uri?.let{selected.add(it)}};if(selected.isEmpty())data?.data?.let{selected.add(it)}
  val files=JSONArray();for(uri in selected.distinct()){
   try{context.contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION)}catch(_:Exception){}
   files.put(if(kind=="folder")folder(context,uri)else info(context,uri,"media"))
  };promise.resolve(files.toString())
 }catch(e:Exception){promise.reject("SELECTION",e.message,null)}}}
 private fun safe(name:String):String {require(name.isNotBlank()&&name!="."&&name!=".."&&!name.contains('/')&&!name.contains('\\')&&!name.contains('\u0000')){"Unsupported file name in folder"};return name}
 private fun archive(context:Context,name:String,kind:String,writer:(ZipOutputStream)->Unit):JSONObject {
  val file=File(directory(context),"${UUID.randomUUID()}.zip");try{file.outputStream().use{output->val zip=ZipOutputStream(output);zip.setLevel(0);writer(zip);zip.finish();zip.flush();output.fd.sync()}}catch(e:Exception){file.delete();throw e}
  return JSONObject().put("uri",Uri.fromFile(file).toString()).put("name",name).put("kind",kind).put("size",file.length())
 }
 fun batch(context: Context, items: JSONArray): JSONObject {
  require(items.length() >= 2) { "Choose two or more files" }
  return archive(context, "Lyra files.zip", "folder") { zip ->
   val used = mutableSetOf<String>()
   for (index in 0 until items.length()) {
    val item = items.getJSONObject(index)
    val original = safe(item.getString("name"))
    require(!original.contains(':')) { "Unsupported archive name" }
    var name = original
    var number = 2
    while (!used.add(name.lowercase())) name = "${number++}-$original"
    val uri = Uri.parse(item.getString("uri"))
    zip.putNextEntry(ZipEntry(name))
    val input = context.contentResolver.openInputStream(uri) ?: error("Cannot open $original")
    input.use { it.copyTo(zip, 256 * 1024) }
    zip.closeEntry()
   }
  }
 }
 private fun folder(context:Context,tree:Uri):JSONObject {
  val id=DocumentsContract.getTreeDocumentId(tree);val root=DocumentsContract.buildDocumentUriUsingTree(tree,id)
  var title="Folder";context.contentResolver.query(root,arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),null,null,null)?.use{if(it.moveToFirst())title=it.getString(0)}
  return archive(context,"${safe(title)}.zip","folder"){zip->
   val seen=mutableSetOf<String>()
   fun walk(document:String,path:String,depth:Int){require(depth<=64&&seen.add(document)){"Folder contains an unsupported recursive structure"}
    val children=DocumentsContract.buildChildDocumentsUriUsingTree(tree,document)
    context.contentResolver.query(children,arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID,DocumentsContract.Document.COLUMN_DISPLAY_NAME,DocumentsContract.Document.COLUMN_MIME_TYPE),null,null,null)?.use{cursor->
     while(cursor.moveToNext()){val child=cursor.getString(0);val name=safe(cursor.getString(1));val full=if(path.isEmpty())name else "$path/$name";val isDirectory=cursor.getString(2)==DocumentsContract.Document.MIME_TYPE_DIR
      zip.putNextEntry(ZipEntry(if(isDirectory)"$full/"else full));if(!isDirectory){val uri=DocumentsContract.buildDocumentUriUsingTree(tree,child);context.contentResolver.openInputStream(uri)?.use{it.copyTo(zip,64*1024)}?:throw IllegalStateException("Cannot read $name")};zip.closeEntry();if(isDirectory)walk(child,full,depth+1)
     }
    }?:throw IllegalStateException("Cannot read the selected folder")
   };walk(id,"",0)
  }
 }
 @Suppress("DEPRECATION") fun apps(context:Context):String {
  val intent=Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
  val entries=context.packageManager.queryIntentActivities(intent,0).distinctBy{it.activityInfo.packageName}.sortedBy{it.loadLabel(context.packageManager).toString().lowercase()}
  return JSONArray().apply{for(app in entries)put(JSONObject().put("name",app.loadLabel(context.packageManager).toString()).put("packageId",app.activityInfo.packageName))}.toString()
 }
 @Suppress("DEPRECATION") fun app(context:Context,id:String):JSONObject {
  val visible=JSONArray(apps(context));require((0 until visible.length()).any{visible.getJSONObject(it).getString("packageId")==id}){"Select a launchable app"}
  val application=context.packageManager.getApplicationInfo(id,0);val name=application.loadLabel(context.packageManager).toString();val paths=listOf(application.sourceDir)+application.splitSourceDirs.orEmpty()
  return if(paths.size==1){val out=File(directory(context),"${UUID.randomUUID()}.apk");try{File(paths[0]).inputStream().use{input->out.outputStream().use{output->input.copyTo(output,64*1024);output.fd.sync()}}}catch(e:Exception){out.delete();throw e};JSONObject().put("uri",Uri.fromFile(out).toString()).put("name","$name.apk").put("kind","app").put("size",out.length())}
  else archive(context,"$name.apks","app"){zip->for((index,path)in paths.withIndex()){zip.putNextEntry(ZipEntry(if(index==0)"base.apk"else "split-$index.apk"));File(path).inputStream().use{it.copyTo(zip,64*1024)};zip.closeEntry()}}
 }
 fun readText(context:Context,id:String):String {
  val transfer=NativeBridge.call("transferDetails","id" to id)
  require(transfer.optString("kind")=="text"&&transfer.getString("direction")=="receive"&&transfer.getString("state")=="complete"&&transfer.getLong("size")<=256*1024){"Text is not ready"}
  return context.contentResolver.openInputStream(Uri.parse(transfer.getString("destination")))?.use{input->val buffer=ByteArray(8192);val output=java.io.ByteArrayOutputStream();while(output.size()<=256*1024){val count=input.read(buffer,0,minOf(buffer.size,256*1024+1-output.size()));if(count<0)break;output.write(buffer,0,count)};val bytes=output.toByteArray();require(bytes.size<=256*1024){"Text is too large"};bytes.toString(Charsets.UTF_8)}?:throw IllegalStateException("Cannot open received text")
 }
}
class LyraSelectionActivity:Activity(){
 private var kind="media"
 override fun onCreate(state:Bundle?){super.onCreate(state);kind=intent.getStringExtra("kind")?:"media";if(state!=null){Selection.pending?.resolve("[]");Selection.pending=null;finish();return}
  val pick=when {
   kind=="folder"->Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
   kind=="media"&&Build.VERSION.SDK_INT>=33->Intent(MediaStore.ACTION_PICK_IMAGES).putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX,minOf(50,MediaStore.getPickImagesMaxLimit()))
   else->Intent(Intent.ACTION_OPEN_DOCUMENT).setType(if(kind=="audio")"audio/*"else "*/*").putExtra(Intent.EXTRA_MIME_TYPES,if(kind=="audio")arrayOf("audio/*")else arrayOf("image/*","video/*")).putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true).addCategory(Intent.CATEGORY_OPENABLE)
  };pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
  try{startActivityForResult(pick,7304)}catch(e:Exception){Selection.pending?.reject("SELECTION",e.message,null);Selection.pending=null;finish()}
 }
 @Deprecated("Platform callback") override fun onActivityResult(request:Int,result:Int,data:Intent?){super.onActivityResult(request,result,data);if(request!=7304)return;val promise=Selection.pending;Selection.pending=null;if(promise!=null){if(result==RESULT_OK){val grants=mutableListOf<Uri>();data?.data?.let{grants.add(it)};data?.clipData?.let{clip->for(i in 0 until clip.itemCount)clip.getItemAt(i).uri?.let{grants.add(it)}};for(uri in grants)try{contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION)}catch(_:Exception){};Selection.result(applicationContext,kind,data,promise)}else promise.resolve("[]")};finish()}
}
