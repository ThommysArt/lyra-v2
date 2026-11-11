package app.lyra.share

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import expo.modules.lyraengine.NativeBridge
import expo.modules.lyraengine.LyraService
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.MessageDigest

/** Only the temporary benchmark peer and its generated files are touched. */
@RunWith(AndroidJUnit4::class)
class TransferBenchmarkTest {
 @Test fun physicalWifiBothDirections() {
  val runner=InstrumentationRegistry.getInstrumentation()
  val context=runner.targetContext
  val args=InstrumentationRegistry.getArguments()
  val invite=args.getString("benchmarkInvite") ?: error("Provide benchmarkInvite")
  val peer=JSONObject(String(android.util.Base64.decode(invite.substringAfter("lyra://pair/"),android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP))).getString("id")
  val source=File(context.cacheDir,"lyra-wifi-benchmark.bin")
  var destination:Uri?=null
  val acknowledged=CountDownLatch(1)
  val receiver=object:BroadcastReceiver(){override fun onReceive(context:Context,intent:Intent){if(intent.getStringExtra("peerId")==peer)acknowledged.countDown()}}
  val filter=IntentFilter("app.lyra.TEST_BENCH_DONE")
  if(Build.VERSION.SDK_INT>=33)context.registerReceiver(receiver,filter,Context.RECEIVER_EXPORTED) else context.registerReceiver(receiver,filter)
  runner.uiAutomation.adoptShellPermissionIdentity("android.permission.START_FOREGROUND_SERVICES_FROM_BACKGROUND",Manifest.permission.POST_NOTIFICATIONS,"android.permission.ACCESS_LOCAL_NETWORK")
  try {
   if(Build.VERSION.SDK_INT>=33)runner.uiAutomation.grantRuntimePermission(context.packageName,Manifest.permission.POST_NOTIFICATIONS)
   if(Build.VERSION.SDK_INT>=37)runner.uiAutomation.grantRuntimePermission(context.packageName,"android.permission.ACCESS_LOCAL_NETWORK")
   LyraService.start(context)
   var started=false
   for(attempt in 0..100){try{NativeBridge.call("snapshot");started=true;break}catch(_:Exception){Thread.sleep(100)}}
   assertTrue("Native engine did not start",started)
   NativeBridge.call("pair","invite" to invite)
   var paired=false
   for(attempt in 0..300){val peers=NativeBridge.call("snapshot").getJSONArray("peers");for(index in 0 until peers.length()){val item=peers.getJSONObject(index);if(item.getJSONObject("device").getString("id")==peer&&item.optBoolean("confirmed"))paired=true};if(paired)break;Thread.sleep(100)}
   assertTrue("Temporary benchmark pairing did not finish",paired)
   val block=ByteArray(1024*1024);java.security.SecureRandom().nextBytes(block)
   source.outputStream().use { output -> repeat(32){output.write(block)} }
   val sent=NativeBridge.call("send","peerId" to peer,"path" to source.absolutePath,"name" to "lyra-wifi-phone.bin").getString("id")
   var outgoing:JSONObject?=null
   var incoming:JSONObject?=null
   for(attempt in 0..2400){
    val transfers=NativeBridge.call("snapshot").getJSONArray("transfers")
    for(index in 0 until transfers.length()){
     val transfer=transfers.getJSONObject(index)
     if(transfer.optString("peerId")!=peer)continue
     if(transfer.getString("id")==sent){
      assertFalse(transfer.optString("error"),transfer.optString("state")=="paused")
      if(transfer.optString("state")=="complete")outgoing=transfer
     }
     if(transfer.optString("name")=="lyra-wifi-host.bin"&&transfer.optString("direction")=="receive"){
      if(transfer.optString("state")=="offered")NativeBridge.call("accept","id" to transfer.getString("id"))
      assertFalse(transfer.optString("error"),transfer.optString("state")=="paused")
      if(transfer.optString("state")=="complete")incoming=transfer
     }
    }
    if(outgoing!=null&&incoming!=null)break
    Thread.sleep(100)
   }
   assertNotNull("Phone to laptop did not complete",outgoing)
   assertNotNull("Laptop to phone did not complete",incoming)
   destination=Uri.parse(incoming!!.getString("destination"))
   val hash=MessageDigest.getInstance("SHA-256")
   context.contentResolver.openInputStream(destination!!)!!.use{ input -> val buffer=ByteArray(1024*1024);while(true){val count=input.read(buffer);if(count<0)break;hash.update(buffer,0,count)} }
   assertEquals(incoming!!.getString("hash"),hash.digest().joinToString(""){"%02x".format(it)})
   val result=JSONObject().put("passed",true).put("phoneToLaptopBytesPerSecond",outgoing!!.getDouble("bytesPerSecond")).put("laptopToPhoneBytesPerSecond",incoming!!.getDouble("bytesPerSecond")).put("senderMetrics",outgoing!!.getJSONObject("metrics"))
   runner.sendStatus(2,Bundle().apply{putString("stream","LYRA_WIFI_BENCHMARK=$result\n")})
   assertTrue("Host did not acknowledge completion",acknowledged.await(60,TimeUnit.SECONDS))
  } finally {
   try{NativeBridge.call("unpair","peerId" to peer)}catch(_:Exception){}
   context.unregisterReceiver(receiver)
   source.delete()
   destination?.let{context.contentResolver.delete(it,null,null)}
   runner.uiAutomation.dropShellPermissionIdentity()
  }
 }
}
