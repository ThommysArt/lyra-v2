package expo.modules.lyraengine

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.UUID

class LyraClipboardProvider : FileProvider()

object RemoteFiles {
    suspend fun fetch(context: Context, request: JSONObject, copyImage: Boolean): String =
        withContext(Dispatchers.IO) {
            check(LyraService.running) { "Start Lyra to connect your devices" }
            val path = request.getJSONArray("path")
            val name = path.getString(path.length() - 1)
            require(name.isNotEmpty() && !name.startsWith('.') && name.none { it in "/\\:" || it.isISOControl() }) {
                "Invalid file name"
            }
            val extension = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
                ?: "application/octet-stream"
            require(!copyImage || extension in setOf("png", "jpg", "jpeg", "webp", "gif", "bmp")) {
                "Choose a supported image"
            }

            val cache = File(context.cacheDir, if (copyImage) "file-clipboard" else "file-downloads")
            cache.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 24 * 60 * 60 * 1000 }?.forEach {
                it.deleteRecursively()
            }
            val folder = File(cache, UUID.randomUUID().toString())
            check(folder.mkdirs()) { "Cannot stage this file" }
            val file = File(folder, name)
            var keepForClipboard = false
            try {
                val result = NativeBridge.result(NativeBridge.command(
                    request.put("action", "fetchRemoteFile")
                        .put("image", copyImage)
                        .put("destination", file.absolutePath)
                        .toString()
                ))
                if (copyImage) {
                    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileClipboard", file)
                    withContext(Dispatchers.Main) {
                        val clipboard = context.getSystemService(ClipboardManager::class.java)
                        clipboard.setPrimaryClip(ClipData(name, arrayOf(mime), ClipData.Item(uri)))
                        keepForClipboard = true
                    }
                } else {
                    publish(context, file, mime)
                }
                result.getString("channel")
            } finally {
                if (!keepForClipboard) folder.deleteRecursively()
            }
        }

    private fun publish(context: Context, file: File, mime: String) {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, file.name)
            put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, "Download/lyra")
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: error("Cannot create the file in Downloads")
        try {
            val output = resolver.openOutputStream(uri, "w") ?: error("Cannot write to Downloads")
            output.use { stream -> file.inputStream().use { it.copyTo(stream) } }
            val ready = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
            check(resolver.update(uri, ready, null, null) == 1) { "Cannot publish the download" }
        } catch (failure: Exception) {
            resolver.delete(uri, null, null)
            throw failure
        }
    }
}
