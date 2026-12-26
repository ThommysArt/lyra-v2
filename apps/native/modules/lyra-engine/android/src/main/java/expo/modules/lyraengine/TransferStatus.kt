package expo.modules.lyraengine

import android.app.*
import android.appwidget.*
import android.content.*
import android.net.Uri
import android.os.Build
import android.view.View
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import org.json.JSONArray

internal fun transfersIntent(context: Context): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("lyra:///transfers"))
        .setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(context, 21, intent, PendingIntent.FLAG_IMMUTABLE)
}

internal data class TransferStatus(
    val id: String, val state: String, val title: String, val name: String, val percent: Int?, val sending: Boolean
) {
    companion object {
        fun current(records: JSONArray): TransferStatus? {
            val labels = mapOf("sending" to "Sending", "receiving" to "Receiving",
                "finalizing" to "Saving", "offered" to "Review incoming file",
                "offering" to "Waiting for approval", "accepted" to "Starting download",
                "queued" to "Preparing file", "waiting" to "Waiting for device")
            val active = (0 until records.length()).map { records.getJSONObject(it) }
                .filter { it.optString("state") in labels }
            val item = active.minByOrNull { labels.keys.indexOf(it.getString("state")) } ?: return null
            val state = item.getString("state")
            val size = item.optLong("size")
            val progress = if (size > 0 && state in listOf("sending", "receiving"))
                (100.0 * item.optLong("offset") / size).toInt().coerceIn(0, 100) else null
            val extra = if (active.size > 1) " · +${active.size - 1} more" else ""
            return TransferStatus(item.getString("id"), state,
                labels.getValue(state) + (progress?.let { " $it%" } ?: "") + extra,
                item.optString("name"), progress, item.getString("direction") == "send")
        }
    }
}

class TransferWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        update(context, latest)
    }

    companion object {
        @Volatile private var latest: TransferStatus? = null

        internal fun update(context: Context, status: TransferStatus?) {
            latest = status
            val manager = AppWidgetManager.getInstance(context)
            val component = ComponentName(context, TransferWidget::class.java)
            if (manager.getAppWidgetIds(component).isEmpty()) return
            val views = RemoteViews(context.packageName, R.layout.lyra_transfers)
            views.setTextViewText(R.id.transfer_status, status?.title ?:
                if (LyraService.running) "Ready · Open transfers" else "Offline · Open transfers")
            views.setViewVisibility(R.id.transfer_progress, if (status?.percent == null) View.GONE else View.VISIBLE)
            views.setProgressBar(R.id.transfer_progress, 100, status?.percent ?: 0, false)
            views.setOnClickPendingIntent(R.id.transfer_card, transfersIntent(context))
            manager.updateAppWidget(component, views)
        }
    }
}

internal class TransferNotifications(private val service: LyraService, private val idle: Notification) {
    private val manager = service.getSystemService(NotificationManager::class.java)
    private val prefs = service.getSharedPreferences("lyra", 0)
    private var previous: TransferStatus? = null
    private var promoted = false
    private var widget: TransferStatus? = null

    fun refresh(records: JSONArray) {
        val active = TransferStatus.current(records)
        if (widget != active) {
            widget = active
            TransferWidget.update(service, active)
        }
        val visible = active?.takeIf { prefs.getBoolean("progress", true) && manager.areNotificationsEnabled() }
        val promote = visible?.state == "sending" && prefs.getBoolean("promote", false) &&
            Build.VERSION.SDK_INT >= 36 && manager.canPostPromotedNotifications()
        if (visible == previous && promote == promoted) return
        val notice = if (visible == null) idle else {
            val builder = NotificationCompat.Builder(service, "lyra")
                .setSmallIcon(if (visible.sending) android.R.drawable.stat_sys_upload else android.R.drawable.stat_sys_download)
                .setContentTitle(visible.title).setContentText(visible.name).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(transfersIntent(service)).setOngoing(true).setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_PROGRESS).setShowWhen(false)
                .setProgress(100, visible.percent ?: 0, visible.percent == null && visible.state != "offered")
            if (Build.VERSION.SDK_INT >= 36 && promote) {
                builder.setRequestPromotedOngoing(true)
                visible.percent?.let { builder.setShortCriticalText("$it%") }
            }
            if (visible.state !in listOf("finalizing", "offered")) {
                val cancel = Intent(service, LyraService::class.java).setAction("cancel-transfer")
                    .setData(Uri.fromParts("lyra-transfer", visible.id, null))
                builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, "Cancel transfer",
                    PendingIntent.getService(service, 22, cancel, PendingIntent.FLAG_IMMUTABLE))
            }
            builder.build()
        }
        manager.notify(1, notice)
        previous = visible
        promoted = promote
    }
}
