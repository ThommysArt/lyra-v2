package app.lyra.share

import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import expo.modules.lyraengine.AirPlayFeatures
import expo.modules.lyraengine.AirPlaySender
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AirPlayDiscoveryTest {
 @Test fun capabilityAdvertisements() {
  assertTrue(AirPlayFeatures.parse(mapOf("features" to "0x80")).supportsScreenMirroring)
  assertTrue(AirPlayFeatures.parse(mapOf("fex" to "gAAAAAAAAAA=")).supportsScreenMirroring)
  assertFalse(AirPlayFeatures.parse(mapOf("fex" to "invalid!")).supportsScreenMirroring)
  assertFalse(AirPlayFeatures.parse(emptyMap()).supportsScreenMirroring)
  assertTrue(AirPlayFeatures.parse(mapOf("features" to "0x200","fex" to "gAAAAAAAAAA=")).supportsScreenMirroring)
 }
 @Test fun discoversAllAdvertisedReceiversWithoutAddresses() {
  val instrumentation=InstrumentationRegistry.getInstrumentation()
  val expected=InstrumentationRegistry.getArguments().getString("receiverNames")?.split('|')?.toSet() ?: emptySet()
  assumeTrue("Provide temporary Bonjour fixture names",expected.isNotEmpty())
  val context=instrumentation.targetContext
  instrumentation.uiAutomation.adoptShellPermissionIdentity("android.permission.ACCESS_LOCAL_NETWORK")
  try {
   if(Build.VERSION.SDK_INT>=37)instrumentation.uiAutomation.grantRuntimePermission(context.packageName,"android.permission.ACCESS_LOCAL_NETWORK")
   repeat(3){
    AirPlaySender.stopDiscovery(context)
    AirPlaySender.discover(context)
    var names=emptySet<String>()
    for(attempt in 0..120){
     val receivers=JSONObject(AirPlaySender.status()).getJSONArray("receivers")
     names=(0 until receivers.length()).map{receivers.getJSONObject(it).getString("name")}.toSet()
     if(names.containsAll(expected))break
     Thread.sleep(250)
    }
    assertTrue("Not all Bonjour fixtures discovered after refresh: $names",names.containsAll(expected))
   }
  } finally { AirPlaySender.stopDiscovery(context); instrumentation.uiAutomation.dropShellPermissionIdentity() }
 }
}
