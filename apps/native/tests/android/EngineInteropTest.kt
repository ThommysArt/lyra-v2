package app.lyra.share

import android.Manifest
import android.content.Intent
import android.os.Build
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

@RunWith(AndroidJUnit4::class)
class EngineInteropTest {
 @Test fun servicePairTransferAndSave() {
  val instrumentation=InstrumentationRegistry.getInstrumentation();val context=instrumentation.targetContext
  instrumentation.uiAutomation.adoptShellPermissionIdentity("android.permission.START_FOREGROUND_SERVICES_FROM_BACKGROUND",Manifest.permission.POST_NOTIFICATIONS,"android.permission.ACCESS_LOCAL_NETWORK")
  try {
   if(Build.VERSION.SDK_INT>=33)instrumentation.uiAutomation.grantRuntimePermission(context.packageName,Manifest.permission.POST_NOTIFICATIONS)
   if(Build.VERSION.SDK_INT>=37)instrumentation.uiAutomation.grantRuntimePermission(context.packageName,"android.permission.ACCESS_LOCAL_NETWORK")
   LyraService.start(context)
   var snapshot:JSONObject?=null
   for(i in 0..100){try{snapshot=NativeBridge.call("snapshot");break}catch(_:Exception){Thread.sleep(100)}}
   assertNotNull("Native service did not start: ${LyraService.failure}",snapshot)
   NativeBridge.call("setAutoAccept","enabled" to true)
   val args=InstrumentationRegistry.getArguments();val invite=args.getString("peerInvite")?:throw IllegalStateException("Provide peerInvite from scripts/android-interop.mjs")
   val expectedPeer=JSONObject(String(android.util.Base64.decode(invite.substringAfter("lyra://pair/"),android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP),Charsets.UTF_8)).getString("id")
   val pair=NativeBridge.call("pair","invite" to invite);val pairId=pair.getString("id")
   var peerId:String?=null
   for(i in 0..300){val peers=NativeBridge.call("snapshot").getJSONArray("peers");for(j in 0 until peers.length()){val peer=peers.getJSONObject(j);if(peer.optBoolean("confirmed")&&peer.getJSONObject("device").getString("id")==expectedPeer){peerId=expectedPeer}};if(peerId!=null)break;Thread.sleep(100)}
   assertNotNull("Pairing did not complete",peerId)
   NativeBridge.call("setAutoAccept","enabled" to true)
   val source=File(context.filesDir,"interop-source.bin");source.outputStream().use{out->val block=ByteArray(1024*1024){(it%251).toByte()};repeat(20){out.write(block)}}
   // The test host holds the first offer so a fast emulator cannot skip the notification.
   val probe = NativeBridge.call("send", "peerId" to peerId!!, "path" to source.absolutePath,
    "name" to "notification-probe.bin").getString("id")
   val manager = context.getSystemService(android.app.NotificationManager::class.java)
   val cancel = (0..100).firstNotNullOfOrNull {
    Thread.sleep(100)
    manager.activeNotifications.firstOrNull {
     it.id == 1 && it.notification.extras.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString() == "notification-probe.bin"
       && it.notification.extras.getCharSequence(android.app.Notification.EXTRA_TITLE)?.startsWith("Waiting for approval") == true
    }?.notification?.actions?.firstOrNull { it.title == "Cancel transfer" }
   }
   assertNotNull("Missing ongoing send and cancel action", cancel)
   cancel!!.actionIntent.send()
   assertTrue("Cancel did not reach the engine", (0..100).any {
    Thread.sleep(100)
    NativeBridge.call("transferDetails", "id" to probe).getString("state") == "cancelled"
   })
   val transfer=NativeBridge.call("send","peerId" to peerId!!,"path" to source.absolutePath,"name" to "android-20mb.bin");val transferId=transfer.getString("id")
   var completed=false
   for(i in 0..1200){val items=NativeBridge.call("snapshot").getJSONArray("transfers");for(j in 0 until items.length()){val t=items.getJSONObject(j);if(t.getString("id")==transferId){if(t.getString("state")=="paused")fail(t.optString("error"));if(t.getString("state")=="complete")completed=true}};if(completed)break;Thread.sleep(100)}
   assertTrue("Android to host transfer did not finish",completed)
   var received=false
   for(i in 0..1200){val items=NativeBridge.call("snapshot").getJSONArray("transfers");for(j in 0 until items.length()){val t=items.getJSONObject(j);if(t.optString("direction")=="receive"&&t.optString("state")=="complete"){
      val uri=android.net.Uri.parse(t.getString("destination"));val digest=MessageDigest.getInstance("SHA-256");context.contentResolver.openInputStream(uri)!!.use{input->val buffer=ByteArray(1024*1024);while(true){val n=input.read(buffer);if(n<0)break;digest.update(buffer,0,n)}}
      assertEquals(t.getString("hash"),digest.digest().joinToString(""){"%02x".format(it)});received=true
   }};if(received)break;Thread.sleep(100)}
   assertTrue("Host to Android file did not reach MediaStore Downloads",received)
   val originalId=NativeBridge.call("snapshot").getJSONObject("device").getString("id");context.stopService(Intent(context,LyraService::class.java));Thread.sleep(1200);LyraService.start(context)
   var restarted:JSONObject?=null;for(i in 0..100){try{restarted=NativeBridge.call("snapshot");break}catch(_:Exception){Thread.sleep(100)}}
   assertEquals(originalId,restarted!!.getJSONObject("device").getString("id"));assertTrue(restarted.getJSONArray("peers").length()>0)
   File(context.filesDir,"android-interop-result.json").writeText(JSONObject().put("passed",true).put("sdk",Build.VERSION.SDK_INT).put("pairId",pairId).put("sourceBytes",source.length()).put("snapshot",restarted).toString())
  }finally{instrumentation.uiAutomation.dropShellPermissionIdentity()}
 }
}
