package expo.modules.lyraengine
import android.app.*
import android.content.*
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

class LyraShareActivity:Activity(){
 private val worker=Executors.newSingleThreadExecutor()
 override fun onDestroy(){worker.shutdown();super.onDestroy()}
 override fun onCreate(state:Bundle?){super.onCreate(state)
  val uris=mutableListOf<Uri>();val clips=intent.clipData;if(clips!=null)for(i in 0 until clips.itemCount){clips.getItemAt(i).uri?.let{uris.add(it)}}
  @Suppress("DEPRECATION") if(uris.isEmpty()){if(intent.action==Intent.ACTION_SEND_MULTIPLE)uris.addAll(intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?:emptyList())else intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let{uris.add(it)}}
  val files=JSONArray();for(uri in uris.distinct().filter{it.scheme=="content"}){files.put(Selection.info(this,uri,if(intent.type?.let{it.startsWith("image/")||it.startsWith("video/")||it.startsWith("audio/")}==true)"media"else"file"))}
  if(files.length()==0){intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.takeIf{it.isNotEmpty()}?.let{try{files.put(Selection.text(this,it).apply{if(it.trim().startsWith("https://"))put("url",it.trim())})}catch(e:Exception){AlertDialog.Builder(this).setMessage(e.message).setPositiveButton("Close"){_,_->finish()}.show();return}}}
  if(files.length()==0){finish();return}
  fun openMain(){
   val launch=packageManager.getLaunchIntentForPackage(packageName)!!
   if(uris.isNotEmpty()){val clips=ClipData.newRawUri("Shared files",uris.first());for(uri in uris.drop(1))clips.addItem(ClipData.Item(uri));launch.clipData=clips;launch.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)}
   startActivity(launch);finish()
  }
  try{LyraService.start(this)}catch(_:Exception){}
  // Route all shares through the app's destination drawer, including Play on device.
  getSharedPreferences("lyra-shares",0).edit().putString("pending",files.toString()).apply()
  openMain()
 }
}
