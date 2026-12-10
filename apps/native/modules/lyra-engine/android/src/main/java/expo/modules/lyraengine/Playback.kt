package expo.modules.lyraengine

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

object PlaybackSources {
 private val descriptors=ConcurrentHashMap<String,ParcelFileDescriptor>()
 private val staged=ConcurrentHashMap<String,File>()
 private val opened=ConcurrentHashMap<String,Long>()
 fun play(context:Context,peer:String,uri:String,name:String,position:Double=0.0):String {
  val parsed=Uri.parse(uri)
  try{context.contentResolver.takePersistableUriPermission(parsed,Intent.FLAG_GRANT_READ_URI_PERMISSION)}catch(_:Exception){}
  var fd=context.contentResolver.openFileDescriptor(parsed,"r")?:error("Cannot open selected media")
  var copy:File?=null
  try {
   // Scoped-storage providers can return a seekable descriptor that the engine
   // cannot reopen through /proc. Stage those sources just like provider pipes.
   val seekable=try{Os.lseek(fd.fileDescriptor,0,OsConstants.SEEK_CUR);true}catch(_:Exception){false}
   val reopenable=try{java.io.FileInputStream("/proc/self/fd/${fd.fd}").use{};true}catch(_:Exception){false}
   if(!seekable||!reopenable) {
    android.util.Log.i("LyraPlayback","Preparing selected media in private storage")
    val dir=File(context.cacheDir,"playback").apply{mkdirs()};val file=File.createTempFile("source-",".media",dir);copy=file
    ParcelFileDescriptor.AutoCloseInputStream(fd).use{input->file.outputStream().use{out->val bytes=ByteArray(64*1024);var count=0L;while(true){val n=input.read(bytes);if(n<0)break;count+=n;if(count>4L*1024*1024*1024||dir.usableSpace<16L*1024*1024)error("Not enough space to prepare this source");out.write(bytes,0,n)}}}
    fd=ParcelFileDescriptor.open(file,ParcelFileDescriptor.MODE_READ_ONLY)
   }
   val mime=context.contentResolver.getType(parsed)?.takeIf{it.startsWith("video/")||it.startsWith("audio/")}
   val source=JSONObject().put("kind","peer-media").put("path","/proc/self/fd/${fd.fd}");if(mime!=null)source.put("mime",mime)
   val result=NativeBridge.call("playbackStart","peerId" to peer,"title" to name,"position" to position,"source" to source)
   val id=result.getString("id");descriptors[id]=fd;opened[id]=android.os.SystemClock.elapsedRealtime();if(copy!=null)staged[id]=copy
   return result.toString()
  }catch(e:Exception){fd.close();copy?.delete();throw e}
 }
 fun release(snapshot:JSONObject) {
  val sessions=snapshot.optJSONArray("playback");val active=mutableSetOf<String>();if(sessions!=null)for(i in 0 until sessions.length()){val s=sessions.getJSONObject(i);if(s.optString("status")!="stopped")active.add(s.getString("id"))}
  for(id in descriptors.keys)if(id !in active&&android.os.SystemClock.elapsedRealtime()-(opened[id]?:0)>5000){descriptors.remove(id)?.close();staged.remove(id)?.delete();opened.remove(id)}
 }
}

@androidx.annotation.OptIn(markerClass = [androidx.media3.common.util.UnstableApi::class])
class LyraPlaybackActivity:Activity() {
 private val main=Handler(Looper.getMainLooper())
 private val worker=Executors.newSingleThreadExecutor()
 private lateinit var player:ExoPlayer
 private var id=""
 private var revision=-1L
 private var seekRevision=0L
 private var loaded=false
 private var closed=false
 private var error=""
 override fun onCreate(state:Bundle?){super.onCreate(state)
  id=intent.getStringExtra("sessionId")?:run{finish();return}
  window.decorView.systemUiVisibility=View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
  window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  player=ExoPlayer.Builder(this).build()
  val view=PlayerView(this).apply{this.player=this@LyraPlaybackActivity.player;setShowSubtitleButton(true)};setContentView(view)
  player.addListener(object:Player.Listener{override fun onPlayerError(failure:PlaybackException){error="This source could not be played: ${failure.errorCodeName}"}})
  poll()
 }
 private fun poll(){if(closed)return;worker.execute{
  try{
   val snapshot=NativeBridge.call("dashboard");val all=snapshot.optJSONArray("playback");var found:JSONObject?=null
   if(all!=null)for(i in 0 until all.length()){val s=all.getJSONObject(i);if(s.optString("id")==id)found=s}
   val s=found
   main.post{
    if(closed)return@post
    if(s==null||s.optString("direction")!="receive"||s.optString("status") in listOf("incoming","stopped")){finish();return@post}
    if(!loaded){val item=MediaItem.Builder().setUri(s.getString("url"));s.optString("mime").takeIf{it.isNotEmpty()&&it!="application/octet-stream"}?.let{mime->
     // Media3 treats an explicit unrecognized MIME as progressive content,
     // even when the URL ends in .m3u8. Normalize the standard HLS aliases.
     item.setMimeType(when(mime.lowercase(java.util.Locale.ROOT)){"application/vnd.apple.mpegurl","application/x-mpegurl","audio/mpegurl","audio/x-mpegurl"->androidx.media3.common.MimeTypes.APPLICATION_M3U8;else->mime})
    };player.setMediaItem(item.build());player.seekTo((s.optDouble("position",0.0)*1000).toLong());player.prepare();player.playWhenReady=true;loaded=true}
    val next=s.getLong("revision");if(next!=revision){
     val seek=s.optLong("seekRevision",0L)
     if(seek>seekRevision||(seek==0L&&s.optString("command")=="seek")){player.seekTo((s.optDouble("seekPosition",s.getDouble("position"))*1000).toLong());seekRevision=seek}
     player.volume=s.getDouble("volume").toFloat()
     if(s.has("playWhenReady"))player.playWhenReady=s.getBoolean("playWhenReady")else when(s.optString("command")){"play"->player.play();"pause"->player.pause()}
     revision=next
    }
    val status=when{error.isNotEmpty()->"error";player.playbackState==Player.STATE_ENDED->"ended";player.playbackState==Player.STATE_BUFFERING->"buffering";player.isPlaying->"playing";else->"paused"}
    val pos=player.currentPosition.coerceAtLeast(0)/1000.0;val duration=player.duration.coerceAtLeast(0)/1000.0;val ownRevision=revision;val volume=player.volume.toDouble()
    worker.execute{try{NativeBridge.call("playbackReport","id" to id,"status" to status,"position" to pos,"duration" to duration,"revision" to ownRevision,"volume" to volume,"error" to error)}catch(_:Exception){}}
    main.postDelayed({poll()},500)
   }
  }catch(_:Exception){main.postDelayed({poll()},1000)}
 }}
 override fun onDestroy(){closed=true;main.removeCallbacksAndMessages(null);if(::player.isInitialized){player.release()};worker.execute{try{NativeBridge.call("playbackControl","id" to id,"command" to "stop")}catch(_:Exception){}};worker.shutdown();super.onDestroy()}
}
