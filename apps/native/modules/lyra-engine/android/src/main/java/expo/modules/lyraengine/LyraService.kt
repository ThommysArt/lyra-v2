package expo.modules.lyraengine

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.net.*
import android.net.wifi.WifiManager
import android.os.*
import android.provider.DocumentsContract
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class LyraService:Service(){
 private lateinit var notices: TransferNotifications
 private val publishing=java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
 private val publisher=Executors.newSingleThreadExecutor()
 private val watcher=Executors.newSingleThreadScheduledExecutor()
 private var revision=-1L
 private var waitMs=0
 private val worker=Executors.newSingleThreadScheduledExecutor()
 private var multicast:WifiManager.MulticastLock?=null
 private var connectivity:ConnectivityManager?=null
 private var networkCallback:ConnectivityManager.NetworkCallback?=null
 private var lastEvent=0L
 private var engineInstance=""
 private val playbackNotices=mutableSetOf<String>()
 companion object { @Volatile var running=false; @Volatile var failure:String?=null
  fun start(context:Context){val intent=Intent(context,LyraService::class.java);if(Build.VERSION.SDK_INT>=26)context.startForegroundService(intent)else context.startService(intent)}
 }
 override fun onBind(intent:Intent?):IBinder?=null
 override fun onCreate(){super.onCreate();running=true;failure=null
  val manager=getSystemService(NotificationManager::class.java);manager.createNotificationChannel(NotificationChannel("lyra","Lyra connections",NotificationManager.IMPORTANCE_LOW));manager.createNotificationChannel(NotificationChannel("lyra-events","Lyra activity",NotificationManager.IMPORTANCE_DEFAULT))
  val open=packageManager.getLaunchIntentForPackage(packageName)!!;val pending=PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  val notification=Notification.Builder(this,"lyra").setSmallIcon(android.R.drawable.stat_sys_upload).setContentTitle("Lyra is available").setContentText("Ready for your paired devices").setContentIntent(pending).setOngoing(true).addAction(Notification.Action.Builder(null,"Stop",PendingIntent.getService(this,1,Intent(this,LyraService::class.java).setAction("stop"),PendingIntent.FLAG_IMMUTABLE)).build()).build()
  if(Build.VERSION.SDK_INT>=29)startForeground(1,notification,ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)else startForeground(1,notification)
  notices = TransferNotifications(this, notification)
  TransferWidget.update(this, null)
  try{multicast=(applicationContext.getSystemService(WIFI_SERVICE)as WifiManager).createMulticastLock("Lyra discovery").apply{setReferenceCounted(false);acquire()}}catch(_:Exception){}
  getSharedPreferences("lyra",0).edit().putBoolean("enabled",true).apply()
  worker.execute{try{
   connectivity=getSystemService(ConnectivityManager::class.java)
   val host=localAddress()
   val config=JSONObject().put("root",File(noBackupFilesDir,"engine").absolutePath).put("downloads",File(filesDir,"received").absolutePath).put("name",Build.MODEL).put("platform","android").put("port",53328).put("advertisedHost",host).put("disableDiscovery",false)
   NativeBridge.result(NativeBridge.start(config.toString(),NativeBridge.protectionKey(this)))
   networkCallback=object:ConnectivityManager.NetworkCallback(){
    private fun refresh() {
     runCatching { worker.execute {
      runCatching { NativeBridge.call("setAddress","host" to localAddress()) }
      discover()
     } }
    }
    override fun onLinkPropertiesChanged(network:Network,properties:LinkProperties) = refresh()
    override fun onLost(network:Network) = refresh()
   }
   connectivity?.registerNetworkCallback(NetworkRequest.Builder()
    .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build(),networkCallback!!)
  }catch(e:Exception){failure=e.message;stopSelf()}}
  watcher.scheduleWithFixedDelay({try{poll(pending)}catch(_:Exception){Thread.sleep(1000)}},500,200,TimeUnit.MILLISECONDS)
  worker.scheduleWithFixedDelay({discover()},0,60,TimeUnit.SECONDS)
 }
 private var releaseLock:java.util.concurrent.ScheduledFuture<*>?=null
 private fun discover() {
  // Keep the unicast listener running. Allow mDNS discovery on link changes
  // and periodically while idle without holding a permanent multicast lock.
  runCatching {
   releaseLock?.cancel(false)
   multicast?.acquire()
   releaseLock=worker.schedule({
    runCatching { if (multicast?.isHeld==true) multicast?.release() }
   },15,TimeUnit.SECONDS)
  }
 }
 private fun localAddress():String {
  val manager=connectivity?:getSystemService(ConnectivityManager::class.java)
  val networks=manager.allNetworks.sortedBy { network ->
   val capabilities=manager.getNetworkCapabilities(network)
   when { capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)==true -> 0; capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)==true -> 1; else -> 2 }
  }
  return networks.flatMap{manager.getLinkProperties(it)?.linkAddresses?:emptyList()}.firstOrNull{it.address is java.net.Inet4Address&&!it.address.isLoopbackAddress}?.address?.hostAddress?:"127.0.0.1"
 }
 override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{
  if (intent?.action == "cancel-transfer") {
   val id = intent.data?.schemeSpecificPart ?: return START_NOT_STICKY
   worker.execute {
    runCatching {
     val transfer = NativeBridge.call("transferDetails", "id" to id)
     if (transfer.optString("state") in listOf("sending","receiving","offering","accepted","queued","waiting"))
      NativeBridge.call("cancel", "id" to id)
    }
   }
   return START_STICKY
  }
  if(intent?.action=="stop"){getSharedPreferences("lyra",0).edit().putBoolean("enabled",false).apply();stopSelf();return START_NOT_STICKY};return START_STICKY}
 private fun poll(open:PendingIntent){
  val published = getSharedPreferences("lyra-published",0).all.keys
  val sources = getSharedPreferences("lyra-sources",0).all.keys
  val watched = JSONArray(published + sources + OpenSources.descriptors.keys)
  val snapshot = NativeBridge.call("backgroundSnapshot", "instance" to engineInstance,
   "afterEvent" to lastEvent, "watchTransfers" to watched, "revision" to revision, "waitMs" to waitMs)
  if (watcher.isShutdown) return
  revision=snapshot.getLong("revision")
  waitMs=if (snapshot.getJSONArray("transfers").length()>0 || snapshot.optJSONArray("playback")?.length()!=0) 800 else 15000
  val instance = snapshot.getString("instance")
  if (instance != engineInstance) lastEvent = 0
  engineInstance = instance
  OpenSources.releaseFinished(this,snapshot);PlaybackSources.release(snapshot);val playback=snapshot.optJSONArray("playback");val incoming=mutableSetOf<String>();if(playback!=null)for(i in 0 until playback.length()){val session=playback.getJSONObject(i);if(session.optString("status")=="incoming"){val id=session.getString("id");incoming.add(id);if(playbackNotices.add(id)){getSystemService(NotificationManager::class.java).notify(id.hashCode(),Notification.Builder(this,"lyra-events").setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("Playback request").setContentText(session.optString("title","Open Lyra to review")).setContentIntent(open).setAutoCancel(true).build())}}};playbackNotices.retainAll(incoming);val transfers=snapshot.getJSONArray("transfers")
  runCatching { notices.refresh(transfers) }
  for (i in 0 until transfers.length()) {
   val transfer = transfers.getJSONObject(i)
   val id = transfer.getString("id")
   if (transfer.optString("state") != "finalizing" || !publishing.add(id)) continue
   publisher.execute {
    try {
     if (NativeBridge.call("transferDetails", "id" to id).optString("state") != "finalizing") return@execute
     val uri = publish(transfer)
     NativeBridge.call("finalizeReceive", "id" to id, "destination" to uri)
     clearPublished(id)
    } catch (e: Exception) {
     runCatching { NativeBridge.call("finalizeReceive", "id" to id, "error" to (e.message ?: "Cannot save to Downloads")) }
    } finally { publishing.remove(id) }
   }
  }
  // Finish cleanup if the process stopped after the engine saved its acknowledgement.
  for(i in 0 until transfers.length()){val t=transfers.getJSONObject(i);if(t.optString("state")=="complete"&&t.optString("direction")=="receive")clearPublished(t.getString("id"))}
  val events = snapshot.getJSONArray("events")
  val manager = getSystemService(NotificationManager::class.java)
  val prefs = getSharedPreferences("lyra", 0)
  for (i in 0 until events.length()) {
   val event = events.getJSONObject(i)
   val seq = event.getLong("seq")
   if (seq <= lastEvent) continue
   lastEvent = seq
   val kind = event.getString("kind")
   val data = event.getJSONObject("data")
   if (kind == "resumeSource") {
    val id = data.getString("id")
    val saved = getSharedPreferences("lyra-sources",0).getString(id,null)
    if (saved != null) worker.execute {
     runCatching {
      val source = JSONObject(saved)
      OpenSources.send(this,source.getString("peerId"),source.getString("uri"),source.getString("name"),id,source.optString("kind","file"))
     }
    }
    continue
   }
   if (kind == "connectTailscale" && System.currentTimeMillis()/1000 - data.optLong("at") in 0L..20L) {
    val dashboard = NativeBridge.call("dashboard")
    val peers = dashboard.getJSONArray("peers")
    if (dashboard.optBoolean("autoTailscale") && (0 until peers.length()).any {
      val peer = peers.getJSONObject(it)
      peer.optBoolean("confirmed") && peer.getJSONObject("device").getString("id") == data.getString("peerId") &&
       peer.getJSONObject("network").optBoolean("allowTailscale")
    }) Tailscale.connect(this) { message ->
     if (manager.areNotificationsEnabled()) manager.notify(2, Notification.Builder(this,"lyra-events")
      .setSmallIcon(android.R.drawable.stat_notify_error).setContentTitle("Lyra").setContentText(message)
      .setContentIntent(open).setAutoCancel(true).build())
    }
    continue
   }
   if (!manager.areNotificationsEnabled()) continue
   val title = when (kind) {
    "pairRequest" -> "Pairing request"
    "transferOffer" -> {
     // Skip auto-accepted offers and offers that have already been resolved.
     if ((0 until transfers.length()).none {
       val item = transfers.getJSONObject(it)
       item.optString("id") == data.optString("id") && item.optString("state") == "offered"
     }) continue
     "Incoming file"
    }
    "transferComplete" -> if (prefs.getBoolean("completion", true)) "Transfer complete" else continue
    "signal" -> if (data.optJSONObject("message")?.optString("type") in listOf("share-request","view-request"))
     "Screen-sharing request" else continue
    else -> continue
   }
   val sending = data.optString("direction") == "send"
   val notice = Notification.Builder(this,"lyra-events")
    .setSmallIcon(if (sending) android.R.drawable.stat_sys_upload else android.R.drawable.stat_sys_download)
    .setContentTitle(title)
    .setContentText(data.optString("name",data.optJSONObject("device")?.optString("name") ?: "Open Lyra to review"))
    .setContentIntent(if (kind.startsWith("transfer")) transfersIntent(this) else open)
    .setAutoCancel(true).build()
   manager.notify(seq.toInt()+10, notice)
  }
 }
 private fun clearPublished(id:String) {
  val prefs=getSharedPreferences("lyra-published",0)
  val record=prefs.getString(id,null)?:return
  File(JSONObject(record).getString("source")).delete()
  prefs.edit().remove(id).commit()
 }
 private fun publish(t:JSONObject):String {
  val source=File(t.getString("destination"))
  val id=t.getString("id")
  val prefs=getSharedPreferences("lyra-published",0)
  val saved=prefs.getString(id,null)?.let{JSONObject(it)}
  val uri=if(saved!=null) Uri.parse(saved.getString("uri")) else {
   val tree=ReceiveFolder.current(this)
   val custom=if(tree.isNotEmpty()){val root=Uri.parse(tree);DocumentsContract.createDocument(contentResolver,DocumentsContract.buildDocumentUriUsingTree(root,DocumentsContract.getTreeDocumentId(root)),"application/octet-stream",t.getString("name"))?:throw IllegalStateException("Cannot create file in the chosen folder")}else null
   val values=ContentValues().apply {
    put(MediaStore.Downloads.DISPLAY_NAME,t.getString("name"))
    put(MediaStore.Downloads.MIME_TYPE,"application/octet-stream")
    put(MediaStore.Downloads.RELATIVE_PATH,"Download/lyra")
    put(MediaStore.Downloads.IS_PENDING,1)
   }
   val created=custom?:contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values)?:throw IllegalStateException("Cannot create Downloads entry")
   if(!prefs.edit().putString(id,JSONObject().put("uri",created.toString()).put("source",source.absolutePath).toString()).commit()) {
    contentResolver.delete(created,null,null)
    throw IllegalStateException("Cannot checkpoint Downloads entry")
   }
   created
  }
  val media=uri.authority=="media"
  try {
   val digest=MessageDigest.getInstance("SHA-256")
   // Rewriting a checkpointed entry is safe after a crash and avoids duplicate downloads.
   if(media)contentResolver.update(uri,ContentValues().apply{put(MediaStore.Downloads.IS_PENDING,1)},null,null)
   val descriptor=contentResolver.openFileDescriptor(uri,"wt")?:throw IllegalStateException("Cannot open Downloads entry")
   ParcelFileDescriptor.AutoCloseOutputStream(descriptor).use { output ->
    source.inputStream().use { input ->
     val buffer=ByteArray(1024*1024)
     while(true){if(Thread.currentThread().isInterrupted)throw java.io.InterruptedIOException("Saving interrupted");val n=input.read(buffer);if(n<0)break;digest.update(buffer,0,n);output.write(buffer,0,n)}
    }
    output.flush();output.fd.sync()
   }
   val actual=digest.digest().joinToString(""){"%02x".format(it)}
   if(actual!=t.getString("hash"))throw IllegalStateException("Saved file checksum mismatch")
   if(media && contentResolver.update(uri,ContentValues().apply{put(MediaStore.Downloads.IS_PENDING,0)},null,null)!=1)throw IllegalStateException("Cannot publish Downloads entry")
   // Keep the verified source until the native engine durably records completion.
   return uri.toString()
  }catch(e:Exception){if(media)contentResolver.delete(uri,null,null)else DocumentsContract.deleteDocument(contentResolver,uri);prefs.edit().remove(id).commit();throw e}
 }

 override fun onDestroy(){AccessoryBridge.stop();running=false;worker.shutdownNow();watcher.shutdownNow();publisher.shutdownNow();TransferWidget.update(this,null);try{networkCallback?.let{connectivity?.unregisterNetworkCallback(it)}}catch(_:Exception){};try{multicast?.release()}catch(_:Exception){};NativeBridge.stop();super.onDestroy()}
}
class LyraBoot:BroadcastReceiver(){override fun onReceive(context:Context,intent:Intent){if(context.getSharedPreferences("lyra",0).getBoolean("enabled",false)){try{LyraService.start(context)}catch(_:Exception){}}}}
