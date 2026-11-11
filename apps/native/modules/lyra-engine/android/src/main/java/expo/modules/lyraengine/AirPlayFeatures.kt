package expo.modules.lyraengine

import com.henry.kite.airplay.discovery.FeatureFlags
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64

/** Current receivers may publish only the extended Bonjour capability vector. */
object AirPlayFeatures {
 fun parse(txt: Map<String, String>): FeatureFlags {
  val legacy = FeatureFlags.parse(txt["features"])
  val extended = try { Base64.getDecoder().decode(txt["fex"] ?: return legacy) }
  catch (_: IllegalArgumentException) { return legacy }
  return FeatureFlags(legacy.raw or ByteBuffer.wrap(extended.copyOf(8)).order(ByteOrder.LITTLE_ENDIAN).long)
 }
}
