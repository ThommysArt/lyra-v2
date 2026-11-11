package com.henry.kite.airplay.session

import com.henry.kite.airplay.discovery.AirPlayReceiver
import com.henry.kite.airplay.discovery.FeatureFlags
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assume.assumeTrue
import org.junit.Test

class WindowsReceiverInteropTest {
    @Test fun androidSenderAuthenticatesAndSetsUpWindowsReceiver() = runBlocking {
        val binary = System.getenv("LYRA_WINDOWS_RECEIVER_TEST_BINARY")
        assumeTrue("Native receiver protocol adapter required", !binary.isNullOrEmpty())
        // The local JVM Android stub leaves this platform value null.
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val unsafe = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        val field = android.os.Build.VERSION::class.java.getField("RELEASE")
        val base = unsafeClass.getMethod("staticFieldBase", java.lang.reflect.Field::class.java).invoke(unsafe, field)
        val offset = unsafeClass.getMethod("staticFieldOffset", java.lang.reflect.Field::class.java).invoke(unsafe, field)
        unsafeClass.getMethod("putObject", Any::class.java, Long::class.javaPrimitiveType, Any::class.java).invoke(unsafe, base, offset, "17")
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { video ->
            val builder = ProcessBuilder(binary!!, "-name", "Lyra Windows interop", "-video-port", video.localPort.toString())
            builder.environment()["LYRA_AIRPLAY_RECEIVER_CODE"] = "748521"
            builder.redirectError(ProcessBuilder.Redirect.INHERIT)
            builder.redirectOutput(ProcessBuilder.Redirect.INHERIT)
            val receiver = builder.start()
            val session = MirrorSession(AirPlayReceiver("Lyra Windows interop", InetAddress.getLoopbackAddress(), 7101, null, "AppleTV3,2", "220.68", null, null, FeatureFlags(0x527ffee6L), txtRecords = mapOf("pw" to "true")), InMemoryCredentialStore(), "Lyra Android interop")
            try {
                var ready = false
                for (attempt in 0 until 50) {
                    if (runCatching { Socket("127.0.0.1", 7101).close() }.isSuccess) { ready = true; break }
                    Thread.sleep(50)
                }
                check(ready) { "Receiver did not start" }
                withTimeout(20000) {
                    val stream = checkNotNull(session.connect(640, 360, 30, { "748521" }, { "748521" }))
                    val frame = byteArrayOf(0, 0, 0, 1, 0x65, 0x88.toByte())
                    stream.sendCodecConfig(ParameterSets(byteArrayOf(0x67, 0x42, 0, 0x1f), byteArrayOf(0x68, 1)), 640, 360, 0)
                    stream.sendVideoFrame(frame, 33333)
                    video.soTimeout = 3000
                    video.accept().use { bridge ->
                        bridge.soTimeout = 3000
                        val input = java.io.DataInputStream(bridge.getInputStream())
                        repeat(2) { index ->
                            val size = input.readInt(); input.readLong()
                            val flags = input.readInt(); input.readInt(); input.readInt()
                            check(size in 1..4096)
                            val payload = ByteArray(size); input.readFully(payload)
                            if (index == 0) check(flags == 2) else check(flags == 1 && payload.contentEquals(frame))
                        }
                    }
                }
            } finally {
                session.close()
                receiver.destroy()
                receiver.waitFor()
            }
        }
        Unit
    }
}
