package expo.modules.lyraengine

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.*
import android.media.projection.*
import android.os.*
import android.view.Surface
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.*

object NativeCapture {
 @Volatile var target:JSONObject?=null
 @Volatile var promise:Promise?=null
 @Volatile var sessionId=""
 @Volatile var active=false
 @Volatile var stopped=false
 @Volatile var error=""
 @Volatile var limitation=""
 @Volatile var width=0
 @Volatile var height=0
 @Volatile var encoder=""
 val networkStalls=AtomicLong(0);val encoderRestarts=AtomicLong(0);val dropped=AtomicLong(0);val feedbacks=AtomicLong(0);@Volatile var bitrate=12_000_000;@Volatile var queueAgeMs=0L;@Volatile var sound=false;@Volatile var service:LyraCaptureService?=null
 val bytes=AtomicLong(0); val frames=AtomicLong(0)
 private var lastAt=SystemClock.elapsedRealtime();private var lastBytes=0L;private var lastFrames=0L
 @Synchronized fun request(context:Context,activity:Activity?,value:String,result:Promise) {
  check(!active&&promise==null){"Stop the current screen session first"}
  check(activity!=null){"Open Lyra before sharing your screen"}
  target=JSONObject(value);sessionId=target!!.getString("sessionId");promise=result;error="";limitation="";stopped=false;width=0;height=0;bytes.set(0);frames.set(0);dropped.set(0);encoderRestarts.set(0);networkStalls.set(0);feedbacks.set(0);bitrate=12_000_000;sound=false;lastBytes=0;lastFrames=0;lastAt=SystemClock.elapsedRealtime()
  check(activity!=null){"Open Lyra before sharing your screen"}
  val requestId=sessionId
  activity.runOnUiThread { activity.startActivity(Intent(activity,LyraCaptureActivity::class.java).putExtra("sessionId",requestId)) }
 }
 @Synchronized fun cancel(context:Context,expected:String?=null){if(expected!=null&&expected!=sessionId)return;target=null;stopped=true;error="";limitation="";promise?.reject("SCREEN_CANCELLED","Screen sharing stopped",null);promise=null;context.stopService(Intent(context,LyraCaptureService::class.java))}
 @Synchronized fun fail(message:String,expected:String?=null){if(stopped||(expected!=null&&expected!=sessionId))return;error=message;promise?.reject("SCREEN_CAPTURE",message,null);promise=null}
 @Synchronized fun ready(expected:String):Boolean {if(expected!=sessionId||target==null)return false;active=true;promise?.resolve(null);promise=null;return true}
 @Synchronized fun ended(expected:String){if(expected==sessionId){active=false;stopped=true}}
 @Synchronized fun format(expected:String,w:Int,h:Int,name:String){if(expected==sessionId){width=w;height=h;encoder=name}}
 @Synchronized fun record(expected:String,length:Int,configuration:Boolean){if(expected==sessionId){bytes.addAndGet(length.toLong());if(!configuration)frames.incrementAndGet()}}
 @Synchronized fun status():String {
  val at=SystemClock.elapsedRealtime();val elapsed=(at-lastAt).coerceAtLeast(1)/1000.0;val count=bytes.get();val encoded=frames.get()
  val stats=JSONObject().put("fps",(encoded-lastFrames)/elapsed).put("bytes",count).put("bitrate",8*(count-lastBytes)/elapsed).put("width",width).put("height",height).put("codec","video/H264").put("encoder",encoder).put("limitation",limitation).put("encodeMs",-1).put("queueAgeMs",queueAgeMs).put("dropped",dropped.get()).put("feedbacks",feedbacks.get()).put("audio",sound).put("targetBitrate",bitrate).put("encoderRestarts",encoderRestarts.get()).put("networkStalls",networkStalls.get())
  lastAt=at;lastBytes=count;lastFrames=encoded
  return JSONObject().put("sessionId",sessionId).put("active",active).put("stopped",stopped).put("error",error).put("stats",stats).toString()
 }
}
class LyraCaptureActivity:Activity(){
 private var requestId=""
 override fun onCreate(state:Bundle?){super.onCreate(state);requestId=intent.getStringExtra("sessionId")?:"";if(state!=null||NativeCapture.target==null||requestId!=NativeCapture.sessionId){finish();return};val manager=getSystemService(MediaProjectionManager::class.java);startActivityForResult(if(Build.VERSION.SDK_INT>=34)manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())else manager.createScreenCaptureIntent(),7301)}
 @Deprecated("Platform callback") override fun onActivityResult(request:Int,result:Int,data:Intent?){super.onActivityResult(request,result,data);if(request==7301){val destination=NativeCapture.target;if(result==RESULT_OK&&data!=null&&destination!=null&&requestId==NativeCapture.sessionId){ContextCompat.startForegroundService(this,Intent(this,LyraCaptureService::class.java).putExtra("result",result).putExtra("data",data).putExtra("sessionId",requestId).putExtra("target",destination.toString()))}else NativeCapture.fail("Screen sharing was not allowed",requestId);finish()}}
}
class LyraCaptureService:Service(){
 private val worker=HandlerThread("LyraHardwareCapture").apply{start()}
 private val handler=Handler(worker.looper)
 private val queue=ArrayBlockingQueue<Packet>(4)
 @Volatile private var connection:java.net.Socket?=null
 @Volatile private var writingSince=0L
 @Volatile private var closing=false
 private var audioRecord:AudioRecord?=null
 private var lastFeedback=0L
 private var stableSince=SystemClock.elapsedRealtime()
 private var wifiLock:android.net.wifi.WifiManager.WifiLock?=null
 private var projection:MediaProjection?=null
 private var display:VirtualDisplay?=null
 private var codec:MediaCodec?=null
 private var surface:Surface?=null
 private var config:Packet?=null
 private var waitingKey=true
 private var ownSession="";private var receiver:JSONObject?=null
 private var sourceWidth=0;private var sourceHeight=0
 private var lastVideoOutput=0L;private var capturedVisible=true
 data class Packet(val data:ByteArray,val pts:Long,val flags:Int,val width:Int,val height:Int)
 override fun onBind(intent:Intent?):IBinder?=null
 override fun onStartCommand(intent:Intent?,flags:Int,id:Int):Int {
  if(intent==null){stopSelf();return START_NOT_STICKY}
  NativeCapture.service=this
  ownSession=intent.getStringExtra("sessionId")?:"";receiver=intent.getStringExtra("target")?.let{JSONObject(it)}
  if(ownSession!=NativeCapture.sessionId||receiver?.optString("sessionId")!=ownSession||NativeCapture.target==null){stopSelf();return START_NOT_STICKY}
  val manager=getSystemService(NotificationManager::class.java);manager.createNotificationChannel(NotificationChannel("lyra-capture","Screen sharing",NotificationManager.IMPORTANCE_LOW))
  val open=packageManager.getLaunchIntentForPackage(packageName)
  val notification=Notification.Builder(this,"lyra-capture").setSmallIcon(android.R.drawable.stat_sys_upload).setContentTitle("Sharing your screen").setContentText("Stop from Lyra or the screen-sharing indicator").setOngoing(true).setContentIntent(PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_IMMUTABLE)).build()
  startForeground(7302,notification,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
  try{wifiLock=(applicationContext.getSystemService(WIFI_SERVICE) as android.net.wifi.WifiManager).createWifiLock(android.net.wifi.WifiManager.WIFI_MODE_FULL_LOW_LATENCY,"Lyra screen latency").apply{setReferenceCounted(false);acquire()}}catch(_:Exception){}
  val result=intent.getIntExtra("result",Activity.RESULT_CANCELED)
  @Suppress("DEPRECATION") val data=intent.getParcelableExtra<Intent>("data")
  if(data==null){NativeCapture.fail("Screen capture permission is missing",ownSession);stopSelf();return START_NOT_STICKY}
  handler.post{if(closing||ownSession!=NativeCapture.sessionId){stopSelf();return@post};try{
   projection=getSystemService(MediaProjectionManager::class.java).getMediaProjection(result,data)
   projection!!.registerCallback(object:MediaProjection.Callback(){
    override fun onStop(){stopSelf()}
    override fun onCapturedContentVisibilityChanged(visible:Boolean){capturedVisible=visible}
    override fun onCapturedContentResize(width:Int,height:Int){if(!closing&&ownSession==NativeCapture.sessionId&&width>0&&height>0&&(width!=sourceWidth||height!=sourceHeight)){sourceWidth=width;sourceHeight=height;try{configureEncoder()}catch(e:Exception){NativeCapture.fail("Could not rotate the hardware encoder",ownSession);stopSelf()}}}
   },handler)
   val metrics=DisplayMetrics();@Suppress("DEPRECATION") val wm=getSystemService(WindowManager::class.java);@Suppress("DEPRECATION") wm.defaultDisplay.getRealMetrics(metrics)
   sourceWidth=metrics.widthPixels;sourceHeight=metrics.heightPixels
   configureEncoder();if(!NativeCapture.ready(ownSession)||closing){stopSelf();return@post}
   handler.postDelayed(object:Runnable{override fun run(){
    if(closing||ownSession!=NativeCapture.sessionId)return
    if(capturedVisible&&getSystemService(PowerManager::class.java).isInteractive&&SystemClock.elapsedRealtime()-lastVideoOutput>3000){
     if(NativeCapture.encoderRestarts.incrementAndGet()>3){NativeCapture.fail("Hardware encoder stopped producing video. Try responsive mode.",ownSession);stopSelf();return}
     if(NativeCapture.encoderRestarts.get()==2L&&receiver?.optString("quality")=="quality"){
      receiver?.put("quality","responsive");NativeCapture.limitation="Hardware encoder stalled; switched to responsive resolution"
     }
     android.util.Log.w("LyraCapture","Recovering stalled video encoder, attempt ${NativeCapture.encoderRestarts.get()}")
     try{configureEncoder()}catch(_:Exception){NativeCapture.fail("Could not recover the hardware encoder",ownSession);stopSelf();return}
    }
    handler.postDelayed(this,1000)
   }},1000)
   Thread({writeStream()},"LyraEncodedVideoTLS").start()
   if(receiver?.optBoolean("audio")==true&&receiver?.optBoolean("captureAudio")==true)startAudio()
  }catch(e:Exception){NativeCapture.fail("Could not start hardware capture: ${e.javaClass.simpleName}",ownSession);stopSelf()}}
  return START_NOT_STICKY
 }
 private fun configureEncoder(){
  if(closing||ownSession!=NativeCapture.sessionId)return
  lastVideoOutput=SystemClock.elapsedRealtime()
  display?.surface=null
  val old=codec;codec=null;old?.let{try{it.stop()}catch(_:Exception){};try{it.release()}catch(_:Exception){}};surface?.release();surface=null;queue.clear();config=null;waitingKey=true
  val next=MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);codec=next
  val emulated=Build.FINGERPRINT.contains("generic")||Build.MODEL.contains("Emulator")||Build.HARDWARE.contains("ranchu")
  check(next.codecInfo.isHardwareAccelerated||emulated){"No hardware H.264 encoder available"}
  val caps=next.codecInfo.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC)
  val maxEdge=if(receiver?.optString("quality")=="responsive")1280.0 else 1920.0
  val scale=minOf(1.0,maxEdge/maxOf(sourceWidth,sourceHeight));val aw=caps.videoCapabilities!!.widthAlignment;val ah=caps.videoCapabilities!!.heightAlignment
  val width=maxOf(aw,(sourceWidth*scale).toInt()/aw*aw);val height=maxOf(ah,(sourceHeight*scale).toInt()/ah*ah)
  NativeCapture.format(ownSession,width,height,next.name)
  val baseline=caps.profileLevels.map{it.profile}.let{profiles->when {profiles.contains(MediaCodecInfo.CodecProfileLevel.AVCProfileConstrainedBaseline)->MediaCodecInfo.CodecProfileLevel.AVCProfileConstrainedBaseline;profiles.contains(MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline)->MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline;else->null}}
  val format=MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC,width,height).apply{
   baseline?.let{setInteger(MediaFormat.KEY_PROFILE,it)}
   setInteger(MediaFormat.KEY_COLOR_FORMAT,MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);setInteger(MediaFormat.KEY_BIT_RATE,NativeCapture.bitrate);setInteger(MediaFormat.KEY_FRAME_RATE,30);setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER,30f);setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER,100_000L);setFloat(MediaFormat.KEY_I_FRAME_INTERVAL,0.5f);setInteger(MediaFormat.KEY_LATENCY,0);setInteger(MediaFormat.KEY_PRIORITY,0);setInteger(MediaFormat.KEY_MAX_B_FRAMES,0)
   if(caps.encoderCapabilities?.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)==true)setInteger(MediaFormat.KEY_BITRATE_MODE,MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)
  }
  next.setCallback(object:MediaCodec.Callback(){
   override fun onInputBufferAvailable(c:MediaCodec,index:Int){}
   override fun onOutputFormatChanged(c:MediaCodec,f:MediaFormat){if(c!==codec||closing)return;val out=java.io.ByteArrayOutputStream();for(key in listOf("csd-0","csd-1")){f.getByteBuffer(key)?.duplicate()?.let{b->val data=ByteArray(b.remaining());b.get(data);out.write(data)}};if(out.size()>0)enqueue(Packet(out.toByteArray(),0,2 or (if(receiver?.optBoolean("audio")==true&&receiver?.optBoolean("captureAudio")==true)512 else 0),width,height))}
   override fun onOutputBufferAvailable(c:MediaCodec,index:Int,info:MediaCodec.BufferInfo){if(closing||c!==codec)return;try{if(info.size>0){if(info.flags and 2==0)lastVideoOutput=SystemClock.elapsedRealtime();val buffer=c.getOutputBuffer(index)!!;buffer.position(info.offset);buffer.limit(info.offset+info.size);val data=ByteArray(info.size);buffer.get(data);enqueue(Packet(data,info.presentationTimeUs,info.flags,width,height))}}finally{try{c.releaseOutputBuffer(index,false)}catch(_:Exception){}}}
   override fun onError(c:MediaCodec,e:MediaCodec.CodecException){if(closing||c!==codec)return;NativeCapture.fail("Hardware encoder failed: ${e.errorCode}",ownSession);stopSelf()}
  },handler)
  next.configure(format,null,null,MediaCodec.CONFIGURE_FLAG_ENCODE);surface=next.createInputSurface();codec=next;next.start()
  val dpi=resources.displayMetrics.densityDpi
  if(display==null)display=projection!!.createVirtualDisplay("Lyra",width,height,dpi,DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,surface,null,handler)
  else{display!!.resize(width,height,dpi);display!!.surface=surface}
 }
 private fun enqueue(incoming:Packet){
  val packet=if(incoming.flags and 2!=0&&receiver?.optBoolean("audio")==true&&receiver?.optBoolean("captureAudio")==true)incoming.copy(flags=incoming.flags or 512)else incoming
  if(packet.flags and 2!=0){config=packet;queue.clear();queue.offer(packet);waitingKey=true;return}
  val key=packet.flags and 1!=0
  if(waitingKey&&!key)return
  if(key&&waitingKey){queue.clear();config?.let{queue.offer(it)};waitingKey=false}
  if(!queue.offer(packet)){if(packet.flags and 256!=0){NativeCapture.dropped.incrementAndGet();return};NativeCapture.dropped.addAndGet(queue.size.toLong());queue.clear();waitingKey=true;try{codec?.setParameters(Bundle().apply{putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME,0)})}catch(_:Exception){}}
 }
 fun feedback(value:JSONObject){handler.post{
  if(value.optString("sessionId")!=ownSession||closing)return@post
  val now=SystemClock.elapsedRealtime();if(now-lastFeedback<500)return@post;lastFeedback=now;NativeCapture.feedbacks.incrementAndGet()
  if(value.optBoolean("keyframe"))try{codec?.setParameters(Bundle().apply{putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME,0)})}catch(_:Exception){}
  val previousBitrate=NativeCapture.bitrate
  val congested=value.optBoolean("congested")||value.optInt("decodeQueue")>6
  if(congested){stableSince=now;NativeCapture.bitrate=(NativeCapture.bitrate*0.75).toInt().coerceAtLeast(2_000_000)}else if(now-stableSince>5000){stableSince=now;NativeCapture.bitrate=(NativeCapture.bitrate+500_000).coerceAtMost(12_000_000)}
  if(previousBitrate!=NativeCapture.bitrate)try{codec?.setParameters(Bundle().apply{putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE,NativeCapture.bitrate)})}catch(_:Exception){}
 }}
 @Suppress("MissingPermission") private fun startAudio(){
  if(Build.VERSION.SDK_INT<29||ContextCompat.checkSelfPermission(this,android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED){NativeCapture.limitation="App audio requires recording permission. Video sharing continues.";return}
  try{
   val capture=AudioPlaybackCaptureConfiguration.Builder(projection!!).addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).build()
   val format=AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()
   val record=AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(maxOf(19200,AudioRecord.getMinBufferSize(48000,AudioFormat.CHANNEL_IN_STEREO,AudioFormat.ENCODING_PCM_16BIT))).setAudioPlaybackCaptureConfig(capture).build()
   audioRecord=record;record.startRecording();NativeCapture.sound=true
   Thread({val data=ByteArray(3840);try{while(!closing){val n=record.read(data,0,data.size);if(n<=0)break;val pts=System.nanoTime()/1000-(n/4)*1_000_000L/48000;val packet=Packet(data.copyOf(n),pts,256,48000,2);handler.post{if(!closing)enqueue(packet)}}}catch(_:Exception){}finally{NativeCapture.sound=false}},"LyraPlaybackAudio").start()
  }catch(_:Exception){NativeCapture.sound=false}
 }
 private fun writeStream(){
  if(receiver?.optBoolean("airplay")==true){try{AirPlaySender.transmit(this,receiver!!,{queue.poll(1,java.util.concurrent.TimeUnit.SECONDS)},{closing})}catch(e:Exception){if(!closing)NativeCapture.fail("AirPlay connection failed: ${e.message?:e.javaClass.simpleName}",ownSession)}finally{stopSelf()};return}
  try{
   val target=receiver!!;val expected=target.getString("fingerprint")
   val trust=object:X509TrustManager{override fun getAcceptedIssuers()=emptyArray<X509Certificate>();override fun checkClientTrusted(chain:Array<X509Certificate>,type:String){};override fun checkServerTrusted(chain:Array<X509Certificate>,type:String){val fingerprint=MessageDigest.getInstance("SHA-256").digest(chain[0].encoded).joinToString(""){"%02x".format(it)};if(fingerprint!=expected)throw java.security.cert.CertificateException("Receiver certificate changed")}}
   val tls=SSLContext.getInstance("TLSv1.3").apply{init(null,arrayOf<TrustManager>(trust),null)}
   val url=java.net.URL(target.getString("url"));check(url.protocol=="https"){"TLS required"}
   val socket=tls.socketFactory.createSocket() as SSLSocket;connection=socket
   socket.tcpNoDelay=true;socket.sendBufferSize=64*1024;socket.soTimeout=8000
   socket.connect(java.net.InetSocketAddress(url.host,if(url.port>0)url.port else 443),8000);socket.startHandshake()
   val out=java.io.BufferedOutputStream(socket.outputStream,16*1024)
   val host=if(url.port>0)"${url.host}:${url.port}"else url.host
   out.write(("POST ${url.file} HTTP/1.1\r\nHost: $host\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n").toByteArray(Charsets.US_ASCII));out.flush()
   handler.post(object:Runnable{
    private var softenedWrite=0L
    override fun run(){
     if(closing)return
     val started=writingSince;val age=if(started>0)SystemClock.elapsedRealtime()-started else 0L
     if(age>8000){NativeCapture.fail("Screen network stalled. Start sharing again when the connection recovers.",ownSession);stopSelf();return}
     if(age>2000&&softenedWrite!=started){
      softenedWrite=started;NativeCapture.networkStalls.incrementAndGet();stableSince=SystemClock.elapsedRealtime()
      queue.clear();waitingKey=true
      val previous=NativeCapture.bitrate;NativeCapture.bitrate=(previous/2).coerceAtLeast(2_000_000)
      NativeCapture.limitation="Connection slowed; reduced stream bitrate"
      try{codec?.setParameters(Bundle().apply{if(previous!=NativeCapture.bitrate)putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE,NativeCapture.bitrate);putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME,0)})}catch(_:Exception){}
      if(NativeCapture.networkStalls.get()>=2L&&receiver?.optString("quality")=="quality"){
       receiver?.put("quality","responsive");NativeCapture.limitation="Connection slowed repeatedly; switched to responsive resolution"
       try{configureEncoder()}catch(_:Exception){NativeCapture.fail("Could not reduce capture resolution",ownSession);stopSelf();return}
      }
      android.util.Log.w("LyraCapture","Recovering stalled stream write, attempt ${NativeCapture.networkStalls.get()}")
     }
     handler.postDelayed(this,500)
    }
   })
   out.use{output->while(!closing){val packet=queue.poll(1,java.util.concurrent.TimeUnit.SECONDS)?:continue;NativeCapture.queueAgeMs=((System.nanoTime()/1000-packet.pts)/1000).coerceAtLeast(0);val header=ByteBuffer.allocate(24).order(ByteOrder.BIG_ENDIAN).putInt(packet.data.size).putLong(packet.pts).putInt(packet.flags).putInt(packet.width).putInt(packet.height).array();writingSince=SystemClock.elapsedRealtime();output.write((Integer.toHexString(24+packet.data.size)+"\r\n").toByteArray(Charsets.US_ASCII));output.write(header);output.write(packet.data);output.write("\r\n".toByteArray(Charsets.US_ASCII));output.flush();writingSince=0;NativeCapture.record(ownSession,24+packet.data.size,packet.flags and (2 or 256)!=0)}}

  }catch(e:Exception){if(!closing)NativeCapture.fail("Native screen connection failed: ${e.javaClass.simpleName}",ownSession);stopSelf()}finally{connection?.close();connection=null}
 }
 override fun onDestroy(){closing=true;try{connection?.close()}catch(_:Exception){};connection=null;NativeCapture.service=null;try{audioRecord?.stop()}catch(_:Exception){};audioRecord?.release();audioRecord=null;if(receiver?.optBoolean("airplay")==true)AirPlaySender.stop();try{wifiLock?.let{if(it.isHeld)it.release()}}catch(_:Exception){};wifiLock=null;NativeCapture.ended(ownSession);handler.post{display?.release();display=null;codec?.let{try{it.stop()}catch(_:Exception){};try{it.release()}catch(_:Exception){}};codec=null;surface?.release();try{projection?.stop()}catch(_:Exception){};projection=null;queue.clear();connection?.close();worker.quitSafely()};super.onDestroy()}
}
