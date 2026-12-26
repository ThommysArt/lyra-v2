package expo.modules.lyraengine

import android.Manifest
import android.content.*
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import java.io.File
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import expo.modules.interfaces.permissions.Permissions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

object OpenSources {
 val descriptors=ConcurrentHashMap<String,ParcelFileDescriptor>()
 fun send(context:Context,peerId:String,uri:String,name:String,id:String=java.util.UUID.randomUUID().toString(),kind:String="file"):JSONObject {
  val parsed=Uri.parse(uri)
  try{context.contentResolver.takePersistableUriPermission(parsed,Intent.FLAG_GRANT_READ_URI_PERMISSION)}catch(_:Exception){}
  var descriptor=context.contentResolver.openFileDescriptor(parsed,"r")?:throw IllegalStateException("Cannot open selected file")
  var sourceUri=uri
  val seekable=try{Os.lseek(descriptor.fileDescriptor,0,OsConstants.SEEK_CUR);true}catch(_:Exception){false}
  if(!seekable) {
   // Cloud providers may return a pipe. Stage it natively so hashing and resume can seek.
   val directory=File(context.noBackupFilesDir,"sources").apply{mkdirs()}
   val staged=File(directory,id)
   try {
    ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { input ->
     staged.outputStream().use { output -> input.copyTo(output,1024*1024);output.fd.sync() }
    }
    descriptor=ParcelFileDescriptor.open(staged,ParcelFileDescriptor.MODE_READ_ONLY)
    sourceUri=Uri.fromFile(staged).toString()
   }catch(e:Exception){staged.delete();throw e}
  }
  return synchronized(this) {
  descriptors.remove(id)?.close();descriptors[id]=descriptor
  context.getSharedPreferences("lyra-sources",0).edit().putString(id,JSONObject().put("uri",sourceUri).put("name",name).put("peerId",peerId).put("kind",kind).toString()).apply()
  try{NativeBridge.call("send","peerId" to peerId,"path" to "/proc/self/fd/${descriptor.fd}","name" to name,"id" to id,"kind" to kind)}catch(e:Exception){descriptors.remove(id)?.close();throw e}
  }
 }
 @Synchronized fun releaseFinished(context:Context,snapshot:JSONObject){val transfers=snapshot.getJSONArray("transfers");for(i in 0 until transfers.length()){val t=transfers.getJSONObject(i);if(t.optString("state") in listOf("complete","cancelled","paused")){val id=t.getString("id");descriptors.remove(id)?.close()
   if(t.optString("state") in listOf("complete","cancelled")) {
    val prefs=context.getSharedPreferences("lyra-sources",0)
    prefs.getString(id,null)?.let{record->val uri=Uri.parse(JSONObject(record).getString("uri"));if(uri.scheme=="file"){val path=File(uri.path?:"");if(path.parentFile==File(context.noBackupFilesDir,"sources"))path.delete()}}
    prefs.edit().remove(id).apply()
   }
  }}}
}
class LyraEngineModule:Module(){
 override fun definition()=ModuleDefinition {
  Name("LyraEngine")
  OnActivityEntersForeground { Tailscale.foreground = appContext.currentActivity?.let { java.lang.ref.WeakReference(it) } }
  OnActivityEntersBackground { Tailscale.foreground = null }
  AsyncFunction("stageBatchAsync") Coroutine { items:String ->
   withContext(Dispatchers.IO) { Selection.batch(appContext.reactContext!!, JSONArray(items)).toString() }
  }
  AsyncFunction("usbAccessoryAsync"){connect:Boolean->if(connect)AccessoryBridge.request(appContext.reactContext!!)else{AccessoryBridge.stop();AccessoryBridge.status()}}
  AsyncFunction("usbAccessoryStatusAsync"){AccessoryBridge.status()}
  AsyncFunction("playUriAsync"){peer:String,uri:String,name:String->PlaybackSources.play(appContext.reactContext!!,peer,uri,name)}
  AsyncFunction("openPlaybackAsync"){id:String->val snapshot=NativeBridge.call("dashboard");val sessions=snapshot.getJSONArray("playback");var approved=false;for(i in 0 until sessions.length()){val s=sessions.getJSONObject(i);if(s.optString("id")==id&&s.optString("direction")=="receive"&&s.optString("status") !in listOf("incoming","stopped"))approved=true};check(approved){"Approve playback first"};val context=appContext.reactContext!!;context.startActivity(Intent(context,LyraPlaybackActivity::class.java).putExtra("sessionId",id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));Unit}
  AsyncFunction("airplayAsync"){value:String,promise:Promise->AirPlaySender.command(appContext.reactContext!!,appContext.currentActivity,value,promise)}
  AsyncFunction("pickContentAsync"){kind:String,promise:Promise->Selection.pick(appContext.reactContext!!,appContext.currentActivity,kind,promise)}
  AsyncFunction("pasteContentAsync"){Selection.paste(appContext.reactContext!!)}
  AsyncFunction("stageTextAsync"){text:String->Selection.text(appContext.reactContext!!,text).toString()}
  AsyncFunction("listAppsAsync"){Selection.apps(appContext.reactContext!!)}
  AsyncFunction("exportAppAsync"){id:String->Selection.app(appContext.reactContext!!,id).toString()}
  AsyncFunction("listRemoteFilesAsync") Coroutine { request: String ->
   withContext(Dispatchers.IO) {
    check(LyraService.running) { "Start Lyra to connect your devices" }
    val command = JSONObject(request).put("action", "listRemoteFiles").toString()
    NativeBridge.result(NativeBridge.command(command)).toString()
   }
  }
  AsyncFunction("fetchRemoteFileAsync") Coroutine { request: String, copyImage: Boolean ->
   RemoteFiles.fetch(appContext.reactContext!!, JSONObject(request), copyImage)
  }
  AsyncFunction("readTextAsync"){id:String->Selection.readText(appContext.reactContext!!,id)}

  AsyncFunction("receiveFolderAsync"){ReceiveFolder.current(appContext.reactContext!!)}
  AsyncFunction("chooseReceiveFolderAsync"){promise:Promise->ReceiveFolder.choose(appContext.reactContext!!,appContext.currentActivity,promise)}
  AsyncFunction("resetReceiveFolderAsync"){appContext.reactContext!!.getSharedPreferences("lyra",0).edit().remove("receiveTree").commit();""}

  AsyncFunction("screenFeedbackAsync"){value:String->NativeCapture.service?.feedback(JSONObject(value));Unit}
  AsyncFunction("requestScreenAudioAsync"){promise:Promise->Permissions.askForPermissionsWithPermissionsManager(appContext.permissions,promise,Manifest.permission.RECORD_AUDIO)}
  AsyncFunction("screenOptionsAsync"){value:String->val prefs=appContext.reactContext!!.getSharedPreferences("lyra-capture",0);val options=JSONObject(value);if(options.has("audio"))prefs.edit().putBoolean("audio",options.getBoolean("audio")).apply();if(options.has("quality")){check(options.getString("quality") in listOf("responsive","quality"));prefs.edit().putString("quality",options.getString("quality")).apply()};JSONObject().put("audio",prefs.getBoolean("audio",true)).put("quality",prefs.getString("quality","responsive")).toString()}
  AsyncFunction("startScreenAsync"){target:String,promise:Promise->val context=appContext.reactContext!!;val prefs=context.getSharedPreferences("lyra-capture",0);val value=JSONObject(target).put("captureAudio",prefs.getBoolean("audio",true)).put("quality",prefs.getString("quality","responsive"));NativeCapture.request(context,appContext.currentActivity,value.toString(),promise)}
  AsyncFunction("stopScreenAsync"){sessionId:String->NativeCapture.cancel(appContext.reactContext!!,sessionId);Unit}
  AsyncFunction("screenStatusAsync"){NativeCapture.status()}
  AsyncFunction("notificationOptionsAsync") { value: String ->
   val context = appContext.reactContext!!
   val prefs = context.getSharedPreferences("lyra", 0)
   val options = JSONObject(value)
   val manager = context.getSystemService(android.app.NotificationManager::class.java)
   val keys = listOf("progress", "completion", "promote")
   val result = JSONObject()
   for (key in keys) {
    if (options.has(key)) prefs.edit().putBoolean(key, options.getBoolean(key)).apply()
    result.put(key, prefs.getBoolean(key, key != "promote"))
   }
   result.put("allowed", manager.areNotificationsEnabled())
    .put("supported", Build.VERSION.SDK_INT >= 36)
    .put("promotionAllowed", Build.VERSION.SDK_INT >= 36 && manager.canPostPromotedNotifications())
    .toString()
  }
  AsyncFunction("notificationSettingsAsync") { promotion: Boolean ->
   val context = appContext.reactContext!!
   val settings = android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS
   val intent = Intent(if (promotion && Build.VERSION.SDK_INT >= 36)
    android.provider.Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS else settings)
    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, context.packageName)
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
   try { context.startActivity(intent) }
   catch (_: ActivityNotFoundException) { context.startActivity(intent.setAction(settings)) }
  }
  AsyncFunction("requestNotificationsAsync"){promise:Promise->
   if(Build.VERSION.SDK_INT>=33) Permissions.askForPermissionsWithPermissionsManager(appContext.permissions,promise,Manifest.permission.POST_NOTIFICATIONS)
   else promise.resolve(mapOf("granted" to true))
  }
  AsyncFunction("requestPermissionsAsync"){promise:Promise->
   val required=mutableListOf<String>();if(Build.VERSION.SDK_INT>=37)required.add("android.permission.ACCESS_LOCAL_NETWORK")
   if(required.isEmpty())promise.resolve(mapOf("granted" to true))else Permissions.askForPermissionsWithPermissionsManager(appContext.permissions,promise,*required.toTypedArray())
  }
  AsyncFunction("startAsync") {
   val context=appContext.reactContext?:throw IllegalStateException("App context unavailable")
   if(Build.VERSION.SDK_INT>=37&&ContextCompat.checkSelfPermission(context,"android.permission.ACCESS_LOCAL_NETWORK")!=PackageManager.PERMISSION_GRANTED)throw IllegalStateException("Allow local network access to find and connect your devices")
   LyraService.start(context)
  }
  AsyncFunction("stopAsync") {val context=appContext.reactContext!!;context.getSharedPreferences("lyra",0).edit().putBoolean("enabled",false).apply();NativeCapture.cancel(context);context.stopService(Intent(context,LyraService::class.java))}
  AsyncFunction("commandAsync"){value:String->
   val command=JSONObject(value);val context=appContext.reactContext!!
   if(command.optString("action")=="resume") {
    val id=command.getString("id");val source=context.getSharedPreferences("lyra-sources",0).getString(id,null)
    if(source!=null){val s=JSONObject(source);JSONObject().put("result",OpenSources.send(context,s.getString("peerId"),s.getString("uri"),s.getString("name"),id,s.optString("kind","file"))).toString()}else NativeBridge.command(value)
   }else{if(!LyraService.running)throw IllegalStateException(LyraService.failure?:"Start Lyra to connect your devices");NativeBridge.command(value)}
  }
  AsyncFunction("sendUriAsync"){peerId:String,uri:String,name:String,kind:String->JSONObject().put("result",OpenSources.send(appContext.reactContext!!,peerId,uri,name,kind=kind)).toString()}
  AsyncFunction("takeSharedFilesAsync"){val context=appContext.reactContext!!;val prefs=context.getSharedPreferences("lyra-shares",0);val files=prefs.getString("pending","[]")?:"[]";prefs.edit().remove("pending").apply();files}
  AsyncFunction("exportAsync"){id:String->val transfer=NativeBridge.call("transferDetails","id" to id);check(transfer.optString("state")=="complete"){"File is not ready"};transfer.getString("destination")}
 }
}
