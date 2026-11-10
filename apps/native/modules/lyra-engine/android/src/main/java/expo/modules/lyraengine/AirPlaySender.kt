package expo.modules.lyraengine

import android.app.Activity
import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.util.Base64
import com.henry.kite.airplay.discovery.AirPlayReceiver
import com.henry.kite.airplay.discovery.FeatureFlags
import com.henry.kite.airplay.pairing.PairingCredentials
import com.henry.kite.airplay.pairing.PairingProtocol
import com.henry.kite.airplay.session.CredentialStore
import com.henry.kite.airplay.session.MirrorSession
import com.henry.kite.airplay.session.NaluRepacker
import com.henry.kite.airplay.rtsp.RtspClient
import com.henry.kite.airplay.rtsp.RtspRequest
import com.henry.kite.airplay.plist.*
import expo.modules.kotlin.Promise
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap

/** AirPlay is independent of Lyra pairing. Receiver PINs never become Lyra trust records. */
object AirPlaySender {
 private val receivers=ConcurrentHashMap<String,AirPlayReceiver>()
 private var discovery:NsdManager.DiscoveryListener?=null
 @Volatile private var mirror:MirrorSession?=null
 @Volatile private var credential:CompletableDeferred<String?>?=null
 @Volatile private var phase="idle"
 @Volatile private var error=""
 private var target=""
 private var multicast:android.net.wifi.WifiManager.MulticastLock?=null
 private fun descriptor(r:AirPlayReceiver)=JSONObject().put("ip",r.address.hostAddress).put("port",r.port).put("name",r.name).put("model",r.model?:"")
 fun status():String {if(NativeCapture.target?.optBoolean("airplay")==true&&NativeCapture.error.isNotEmpty()){error=NativeCapture.error;phase="error"};return JSONObject().put("state",phase).put("error",error).put("target",target).put("receivers",JSONArray(receivers.values.map{descriptor(it)})).put("capture",JSONObject(NativeCapture.status())).toString()}
 @Suppress("DEPRECATION")
 fun discover(context:Context) {
  if(discovery!=null)return
  val manager=context.getSystemService(NsdManager::class.java)
  multicast=(context.applicationContext.getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager).createMulticastLock("Lyra AirPlay").apply{setReferenceCounted(false);acquire()}
  val listener=object:NsdManager.DiscoveryListener {
   override fun onDiscoveryStarted(type:String){}
   override fun onDiscoveryStopped(type:String){}
   override fun onStartDiscoveryFailed(type:String,code:Int){error="AirPlay discovery failed ($code)";stopDiscovery(context)}
   override fun onStopDiscoveryFailed(type:String,code:Int){}
   override fun onServiceLost(info:NsdServiceInfo){receivers.entries.removeIf{it.value.name==info.serviceName}}
   override fun onServiceFound(info:NsdServiceInfo){manager.resolveService(info,object:NsdManager.ResolveListener {
    override fun onResolveFailed(service:NsdServiceInfo,code:Int){}
    override fun onServiceResolved(service:NsdServiceInfo){
     val host=(if(android.os.Build.VERSION.SDK_INT>=34)service.hostAddresses.firstOrNull{it is java.net.Inet4Address}else service.host)?:return
     if(host !is java.net.Inet4Address)return
     val txt=service.attributes.mapValues{String(it.value,Charsets.UTF_8)}
     val receiver=AirPlayReceiver(service.serviceName,host,service.port,txt["deviceid"],txt["model"],txt["srcvers"],txt["pi"],txt["pk"],FeatureFlags.parse(txt["features"]),txtRecords=txt)
     if(receiver.supportsMirroring)receivers["${host.hostAddress}:${service.port}"]=receiver
    }
   })}
  }
  discovery=listener
  try{manager.discoverServices("_airplay._tcp.",NsdManager.PROTOCOL_DNS_SD,listener)}catch(e:Exception){stopDiscovery(context);throw e}
 }
 fun stopDiscovery(context:Context){discovery?.let{try{context.getSystemService(NsdManager::class.java).stopServiceDiscovery(it)}catch(_:Exception){}};discovery=null;multicast?.let{if(it.isHeld)it.release()};multicast=null}
 fun command(context:Context,activity:Activity?,json:String,promise:Promise) {
  try {
   val value=JSONObject(json)
   when(value.getString("cmd")) {
    "status"->promise.resolve(status())
    "stop-discovery"->{stopDiscovery(context);promise.resolve(status())}
    "discover"->{discover(context);promise.resolve(status())}
    "stop"->{if(NativeCapture.target?.optBoolean("airplay")==true)NativeCapture.cancel(context);stop();promise.resolve(status())}
    "credential"->{val code=value.getString("value");check(code.isNotEmpty()&&code.length<=256){"Enter the receiver code or password"};check(credential?.complete(code)==true){"No receiver is waiting for a code"};promise.resolve(status())}
    "connect"->{
     val ip=value.getString("ip");check(android.util.Patterns.IP_ADDRESS.matcher(ip).matches()){ "Enter a receiver IP address" }
     val port=value.optInt("port",7000);check(port in 1..65535){"Invalid receiver port"}
     check(!NativeCapture.active&&NativeCapture.promise==null){"Stop the current screen session first"}
     stopDiscovery(context);phase="connecting";error="";target=ip
     NativeCapture.request(context,activity,JSONObject().put("sessionId",java.util.UUID.randomUUID().toString()).put("airplay",true).put("ip",ip).put("port",port).toString(),promise)
    }
    else->throw IllegalArgumentException("Invalid AirPlay command")
   }
  }catch(e:Exception){promise.reject("AIRPLAY",e.message,e)}
 }
 private fun protect(data:String,decrypt:Boolean=false):String {
  val ks=java.security.KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
  val alias="lyra.airplay.credentials.v1"
  if(!ks.containsAlias(alias)){javax.crypto.KeyGenerator.getInstance("AES","AndroidKeyStore").apply{init(android.security.keystore.KeyGenParameterSpec.Builder(alias,android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or android.security.keystore.KeyProperties.PURPOSE_DECRYPT).setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());generateKey()}}
  val cipher=javax.crypto.Cipher.getInstance("AES/GCM/NoPadding");val key=ks.getKey(alias,null)
  if(decrypt){val bytes=Base64.decode(data,Base64.NO_WRAP);cipher.init(javax.crypto.Cipher.DECRYPT_MODE,key,javax.crypto.spec.GCMParameterSpec(128,bytes.copyOfRange(0,12)));return String(cipher.doFinal(bytes.copyOfRange(12,bytes.size)),Charsets.UTF_8)}
  cipher.init(javax.crypto.Cipher.ENCRYPT_MODE,key);return Base64.encodeToString(cipher.iv+cipher.doFinal(data.toByteArray(Charsets.UTF_8)),Base64.NO_WRAP)
 }
 private fun store(context:Context):CredentialStore {
  val prefs=context.getSharedPreferences("lyra-airplay",Context.MODE_PRIVATE)
  return object:CredentialStore {
   override suspend fun load(receiverId:String):PairingCredentials? = prefs.getString(receiverId,null)?.let{
    val j=JSONObject(protect(it,true));PairingCredentials(j.getString("clientId"),Base64.decode(j.getString("seed"),Base64.NO_WRAP),Base64.decode(j.getString("key"),Base64.NO_WRAP),j.getString("receiverId"),PairingProtocol.fromStored(j.optString("protocol")))
   }
   override suspend fun save(receiverId:String,credentials:PairingCredentials,receiverName:String?){val j=JSONObject().put("clientId",credentials.clientId).put("seed",Base64.encodeToString(credentials.clientSeed,Base64.NO_WRAP)).put("key",Base64.encodeToString(credentials.receiverPublicKey,Base64.NO_WRAP)).put("receiverId",credentials.receiverId).put("protocol",credentials.protocol.name);check(prefs.edit().putString(receiverId,protect(j.toString())).commit()){ "Could not save AirPlay pairing" }}
   override suspend fun forget(receiverId:String){prefs.edit().remove(receiverId).commit()}
   override suspend fun pairedReceiverIds():Set<String> = prefs.all.keys
  }
 }
 private suspend fun prompt(kind:String):String? {
  val pending=CompletableDeferred<String?>();credential=pending;phase=kind
  return try{withTimeout(90000){pending.await()}}finally{if(credential===pending)credential=null;phase="connecting"}
 }
 private suspend fun receiver(ip:String,port:Int):AirPlayReceiver {
  receivers["$ip:$port"]?.let{return it}
  val host=InetAddress.getByName(ip)
  val client=RtspClient(host,port,"Lyra")
  client.digestPasswordProvider={prompt("password_required")?:throw IllegalStateException("AirPlay authentication cancelled")}
  val info=try{client.connect();val reply=client.send(RtspRequest("GET","/info"));check(reply.isSuccess){"Receiver information unavailable (${reply.statusCode}). Use discovery to select this receiver."};BinaryPlistReader.read(reply.body).asDict() ?: throw IllegalStateException("Invalid receiver information")}finally{client.close()}
  val r=AirPlayReceiver((info["name"] as? PlistValue.Str)?.value?:ip,host,port,(info["deviceID"] as? PlistValue.Str)?.value,(info["model"] as? PlistValue.Str)?.value,null,null,null,FeatureFlags(info["features"]?.asLong()?:0L))
  check(r.supportsMirroring){"This receiver does not advertise screen mirroring"};return r
 }
 fun transmit(context:Context,value:JSONObject,take:()->LyraCaptureService.Packet?,closing:()->Boolean) = runBlocking(Dispatchers.IO) {
  val session=MirrorSession(receiver(value.getString("ip"),value.getInt("port")),store(context),"Lyra ${android.os.Build.MODEL}")
  mirror=session
  session.onConnectionLost={failure->error=failure.message?:"Receiver disconnected";NativeCapture.fail(error);NativeCapture.cancel(context)}
  try {
   val stream=session.connect(NativeCapture.width,NativeCapture.height,30,{prompt("pin_required")},{prompt("password_required")})?:throw IllegalStateException("Receiver did not open a video channel")
   phase="sharing"
   var configSent=false
   while(!closing()){
    val packet=take()?:continue
    if(packet.flags and 2!=0){val sets=NaluRepacker.parseParameterSets(packet.data)?:continue;stream.sendCodecConfig(sets,packet.width,packet.height,packet.pts);configSent=true}
    else if(configSent){stream.sendVideoFrame(packet.data,packet.pts);NativeCapture.record(value.getString("sessionId"),packet.data.size,false)}
   }
  }catch(e:Exception){if(!closing()){error=e.message?:e.javaClass.simpleName;phase="error";NativeCapture.fail(error);NativeCapture.cancel(context)}}
  finally{session.close();if(mirror===session)mirror=null;if(phase!="error")phase="idle"}
 }
 fun stop(){credential?.cancel();credential=null;mirror?.close();mirror=null;if(phase!="error")phase="idle"}
}
