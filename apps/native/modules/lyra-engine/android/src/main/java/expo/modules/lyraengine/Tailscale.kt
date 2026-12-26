package expo.modules.lyraengine

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import java.lang.ref.WeakReference

internal object Tailscale {
    @Volatile var foreground: WeakReference<Activity>? = null
    private const val pkg = "com.tailscale.ipn"

    fun connect(context: Context, failed: (String) -> Unit) {
        Handler(Looper.getMainLooper()).post {
            try {
                val networks = context.getSystemService(ConnectivityManager::class.java)
                // Never displace a VPN the user has already connected.
                if (networks.allNetworks.any {
                    networks.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
                }) return@post
                val activity = foreground?.get()
                val connect = Intent("$pkg.CONNECT_VPN").setClassName(pkg, "$pkg.AutomationActivity")
                val legacy = Intent("$pkg.CONNECT_VPN").setClassName(pkg, "$pkg.IPNReceiver")
                val manager = context.packageManager
                when {
                    activity != null && !activity.isFinishing && !activity.isDestroyed &&
                        manager.resolveActivity(connect, 0) != null -> activity.startActivity(connect)
                    manager.queryBroadcastReceivers(legacy, 0).isNotEmpty() -> context.sendBroadcast(legacy)
                    else -> failed("Install or open Tailscale to connect this phone.")
                }
            } catch (_: Exception) {
                failed("Open Tailscale to sign in and allow the VPN connection.")
            }
        }
    }
}
