package expo.modules.lyraengine

import android.app.PendingIntent
import java.util.concurrent.ConcurrentHashMap
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.net.Uri
import androidx.mediarouter.media.MediaControlIntent
import androidx.mediarouter.media.MediaItemStatus
import androidx.mediarouter.media.MediaRouteDescriptor
import androidx.mediarouter.media.MediaRouteDiscoveryRequest
import androidx.mediarouter.media.MediaRouteProvider
import androidx.mediarouter.media.MediaRouteProviderDescriptor
import androidx.mediarouter.media.MediaRouteProviderService
import androidx.mediarouter.media.MediaRouter
import androidx.mediarouter.media.MediaSessionStatus
import org.json.JSONObject
import java.util.concurrent.Executors

// Only apps implementing Android's remote-playback contract can use these routes.
class LyraRouteService:MediaRouteProviderService(){
 private var provider:LyraRouteProvider?=null
 override fun onCreateMediaRouteProvider():MediaRouteProvider {return LyraRouteProvider(this).also{provider=it}}
 override fun onDestroy(){provider?.close();super.onDestroy()}
}
class LyraRouteProvider(context:Context):MediaRouteProvider(context){
 private val main=Handler(Looper.getMainLooper());private val worker=Executors.newSingleThreadExecutor();private var closed=false;@Volatile private var discovering=false
 private val filter=IntentFilter().apply{addCategory(MediaControlIntent.CATEGORY_REMOTE_PLAYBACK);for(action in listOf(MediaControlIntent.ACTION_PLAY,MediaControlIntent.ACTION_PAUSE,MediaControlIntent.ACTION_RESUME,MediaControlIntent.ACTION_SEEK,MediaControlIntent.ACTION_STOP,MediaControlIntent.ACTION_GET_STATUS,MediaControlIntent.ACTION_END_SESSION))addAction(action);addDataScheme("https");addDataScheme("content");addDataType("video/*");addDataType("audio/*")}
 private val updates=ConcurrentHashMap<String,PendingIntent>()
 private val controls=IntentFilter().apply{addCategory(MediaControlIntent.CATEGORY_REMOTE_PLAYBACK);for(action in listOf(MediaControlIntent.ACTION_PAUSE,MediaControlIntent.ACTION_RESUME,MediaControlIntent.ACTION_SEEK,MediaControlIntent.ACTION_STOP,MediaControlIntent.ACTION_GET_STATUS,MediaControlIntent.ACTION_END_SESSION))addAction(action)}
 override fun onDiscoveryRequestChanged(request:MediaRouteDiscoveryRequest?){discovering=request!=null;main.removeCallbacksAndMessages(null);if(discovering||updates.isNotEmpty())refresh()}
 private fun refresh(){if(closed||(!discovering&&updates.isEmpty()))return;worker.execute{val routes=MediaRouteProviderDescriptor.Builder();try{if(LyraService.running){val snapshot=NativeBridge.call("dashboard");publishUpdates(snapshot);val peers=snapshot.getJSONArray("peers");for(i in 0 until peers.length()){val peer=peers.getJSONObject(i);if(peer.optBoolean("confirmed")&&peer.optBoolean("online")){val d=peer.getJSONObject("device");routes.addRoute(MediaRouteDescriptor.Builder(d.getString("id"),"Lyra ${d.getString("name")}").addControlFilter(filter).addControlFilter(controls).setPlaybackType(1).setEnabled(true).build())}}}}catch(_:Exception){};main.post{if(!closed&&(discovering||updates.isNotEmpty())){if(discovering)setDescriptor(routes.build());main.postDelayed({refresh()},3000)}}}}
 override fun onCreateRouteController(routeId:String):RouteController = object:RouteController(){
  private var session:String?=null
  override fun onControlRequest(intent:Intent,callback:MediaRouter.ControlRequestCallback?):Boolean {
   if(!intent.hasCategory(MediaControlIntent.CATEGORY_REMOTE_PLAYBACK))return false
   val supported=listOf(MediaControlIntent.ACTION_PLAY,MediaControlIntent.ACTION_PAUSE,MediaControlIntent.ACTION_RESUME,MediaControlIntent.ACTION_SEEK,MediaControlIntent.ACTION_STOP,MediaControlIntent.ACTION_GET_STATUS,MediaControlIntent.ACTION_END_SESSION)
   if(intent.action !in supported)return false
   worker.execute{try{
    if(intent.action==MediaControlIntent.ACTION_PLAY){
     if(session!=null)try{NativeBridge.call("playbackControl","id" to session!!,"command" to "stop")}catch(_:Exception){}
     val uri=intent.data?:error("No media source supplied")
     val result=if(uri.scheme=="content")JSONObject(PlaybackSources.play(context,routeId,uri.toString(),uri.lastPathSegment?:"Media",intent.getLongExtra(MediaControlIntent.EXTRA_ITEM_CONTENT_POSITION,0)/1000.0))else NativeBridge.call("playbackStart","peerId" to routeId,"title" to (uri.lastPathSegment?:"Media"),"position" to intent.getLongExtra(MediaControlIntent.EXTRA_ITEM_CONTENT_POSITION,0)/1000.0,"source" to JSONObject().put("kind","remote-media").put("url",uri.toString()).put("mime",intent.type?:""))
     session=result.getString("id")
     @Suppress("DEPRECATION") val update=intent.getParcelableExtra<PendingIntent>(MediaControlIntent.EXTRA_ITEM_STATUS_UPDATE_RECEIVER)
     if(update!=null)updates[session!!]=update
    }else if(intent.action!=MediaControlIntent.ACTION_GET_STATUS){
     val id=session?:error("No active playback session")
     val command=when(intent.action){MediaControlIntent.ACTION_PAUSE->"pause";MediaControlIntent.ACTION_RESUME->"play";MediaControlIntent.ACTION_SEEK->"seek";else->"stop"}
     val cmd=JSONObject().put("action","playbackControl").put("id",id).put("command",command);if(command=="seek")cmd.put("position",intent.getLongExtra(MediaControlIntent.EXTRA_ITEM_CONTENT_POSITION,0)/1000.0);NativeBridge.result(NativeBridge.command(cmd.toString()))
    }
    val id=session?:error("No active playback session");val all=NativeBridge.call("dashboard").getJSONArray("playback");var s:JSONObject?=null;for(i in 0 until all.length())if(all.getJSONObject(i).optString("id")==id)s=all.getJSONObject(i)
    val status=when(s?.optString("status")){"playing"->MediaItemStatus.PLAYBACK_STATE_PLAYING;"paused"->MediaItemStatus.PLAYBACK_STATE_PAUSED;"buffering","loading"->MediaItemStatus.PLAYBACK_STATE_BUFFERING;"ended"->MediaItemStatus.PLAYBACK_STATE_FINISHED;"stopped"->MediaItemStatus.PLAYBACK_STATE_CANCELED;"error"->MediaItemStatus.PLAYBACK_STATE_ERROR;else->MediaItemStatus.PLAYBACK_STATE_PENDING}
    val bundle=Bundle().apply{putString(MediaControlIntent.EXTRA_SESSION_ID,id);putString(MediaControlIntent.EXTRA_ITEM_ID,id);putBundle(MediaControlIntent.EXTRA_SESSION_STATUS,MediaSessionStatus.Builder(MediaSessionStatus.SESSION_STATE_ACTIVE).build().asBundle());putBundle(MediaControlIntent.EXTRA_ITEM_STATUS,MediaItemStatus.Builder(status).setContentPosition(((s?.optDouble("position",0.0)?:0.0)*1000).toLong()).setContentDuration(((s?.optDouble("duration",0.0)?:0.0)*1000).toLong()).build().asBundle())}
    main.post{callback?.onResult(bundle)}
   }catch(e:Exception){main.post{callback?.onError(e.message,null)}}};return true
  }
 }
 private fun publishUpdates(snapshot:JSONObject){
  val all=snapshot.optJSONArray("playback")?:return
  val sessions=(0 until all.length()).associate{val s=all.getJSONObject(it);s.getString("id") to s}
  for((id,receiver) in updates){val s=sessions[id];val state=when(s?.optString("status")){"playing"->MediaItemStatus.PLAYBACK_STATE_PLAYING;"paused"->MediaItemStatus.PLAYBACK_STATE_PAUSED;"buffering","loading"->MediaItemStatus.PLAYBACK_STATE_BUFFERING;"ended"->MediaItemStatus.PLAYBACK_STATE_FINISHED;"stopped",null->MediaItemStatus.PLAYBACK_STATE_CANCELED;"error"->MediaItemStatus.PLAYBACK_STATE_ERROR;else->MediaItemStatus.PLAYBACK_STATE_PENDING}
   val status=MediaItemStatus.Builder(state).setContentPosition(((s?.optDouble("position",0.0)?:0.0)*1000).toLong()).setContentDuration(((s?.optDouble("duration",0.0)?:0.0)*1000).toLong()).build()
   try{receiver.send(context,0,Intent().putExtra(MediaControlIntent.EXTRA_SESSION_ID,id).putExtra(MediaControlIntent.EXTRA_ITEM_ID,id).putExtra(MediaControlIntent.EXTRA_ITEM_STATUS,status.asBundle()))}catch(_:PendingIntent.CanceledException){updates.remove(id)}
   if(state in listOf(MediaItemStatus.PLAYBACK_STATE_FINISHED,MediaItemStatus.PLAYBACK_STATE_CANCELED,MediaItemStatus.PLAYBACK_STATE_ERROR))updates.remove(id)
  }
 }
 fun close(){closed=true;updates.clear();main.removeCallbacksAndMessages(null);worker.shutdownNow()}
}
