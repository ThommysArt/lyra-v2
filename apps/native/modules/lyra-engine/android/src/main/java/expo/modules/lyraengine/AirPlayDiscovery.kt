package expo.modules.lyraengine

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper

/** Bonjour discovery, with independent live resolutions on Android 14+. */
internal class AirPlayDiscovery(
 private val context: Context,
 private val updated: (NsdServiceInfo) -> Unit,
 private val lost: (String) -> Unit,
 private val failed: (String) -> Unit,
) {
 private val manager = context.getSystemService(NsdManager::class.java)
 private val main = Handler(Looper.getMainLooper())
 @Volatile private var active = true
 private val callbacks = mutableMapOf<String, NsdManager.ServiceInfoCallback>()
 private val pending = ArrayDeque<Pair<NsdServiceInfo, Int>>()
 private var resolving = false
 private val present = mutableSetOf<String>()
 private val listener = object : NsdManager.DiscoveryListener {
  override fun onDiscoveryStarted(type: String) {}
  override fun onDiscoveryStopped(type: String) {}
  override fun onStartDiscoveryFailed(type: String, code: Int) { if (!active) return; failed("AirPlay discovery could not start ($code). Try searching again."); stop() }
  override fun onStopDiscoveryFailed(type: String, code: Int) {}
  override fun onServiceLost(info: NsdServiceInfo) { main.post {
   if (!active) return@post
   present.remove(info.serviceName)
   lost(info.serviceName)
   pending.removeAll { it.first.serviceName == info.serviceName }
   if (Build.VERSION.SDK_INT >= 34) callbacks.remove(info.serviceName)?.let { try { manager.unregisterServiceInfoCallback(it) } catch (_: Exception) {} }
  } }
  override fun onServiceFound(info: NsdServiceInfo) { main.post {
   if (!active || !present.add(info.serviceName)) return@post
   if (Build.VERSION.SDK_INT >= 34) {
    if (callbacks.containsKey(info.serviceName)) return@post
    val callback = object : NsdManager.ServiceInfoCallback {
     override fun onServiceInfoCallbackRegistrationFailed(code: Int) { callbacks.remove(info.serviceName); enqueue(info) }
     override fun onServiceUpdated(service: NsdServiceInfo) { if (active && service.serviceName in present) updated(service) }
     override fun onServiceLost() { if (active) lost(info.serviceName) }
     override fun onServiceInfoCallbackUnregistered() {}
    }
    callbacks[info.serviceName] = callback
    try { manager.registerServiceInfoCallback(info, context.mainExecutor, callback) }
    catch (_: Exception) { callbacks.remove(info.serviceName); enqueue(info) }
   } else enqueue(info)
  } }
 }
 @Suppress("DEPRECATION")
 private fun resolveNext() {
  if (!active || resolving || pending.isEmpty()) return
  val (info, attempt) = pending.removeFirst()
  resolving = true
  try {
   manager.resolveService(info, object : NsdManager.ResolveListener {
    override fun onResolveFailed(service: NsdServiceInfo, code: Int) { main.post {
     resolving = false
     if (active && attempt < 2) pending.addLast(info to attempt + 1)
     else if (active) failed("Some receivers could not be resolved. Try searching again.")
     main.postDelayed({ resolveNext() }, 250)
    } }
    override fun onServiceResolved(service: NsdServiceInfo) { main.post {
     resolving = false
     if (active && service.serviceName in present) updated(service)
     resolveNext()
    } }
   })
  } catch (_: Exception) { resolving = false; if (attempt < 2) pending.addLast(info to attempt + 1); main.postDelayed({ resolveNext() }, 250) }
 }
 private fun enqueue(info: NsdServiceInfo) { if (!active) return; pending.addLast(info to 0); resolveNext() }
 fun start() { main.post { if (active) try { manager.discoverServices("_airplay._tcp.", NsdManager.PROTOCOL_DNS_SD, listener) } catch (e: Exception) { failed(e.message ?: "AirPlay discovery failed"); stop() } } }
 fun stop() {
  active = false
  main.post {
   try { manager.stopServiceDiscovery(listener) } catch (_: Exception) {}
   if (Build.VERSION.SDK_INT >= 34) callbacks.values.forEach { try { manager.unregisterServiceInfoCallback(it) } catch (_: Exception) {} }
   callbacks.clear(); pending.clear(); present.clear()
  }
 }
}
