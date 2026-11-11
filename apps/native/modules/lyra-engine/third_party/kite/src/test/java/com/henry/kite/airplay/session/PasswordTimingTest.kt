package com.henry.kite.airplay.session

import com.henry.kite.airplay.discovery.AirPlayReceiver
import com.henry.kite.airplay.discovery.FeatureFlags
import java.net.InetAddress
import java.net.ServerSocket
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test

class PasswordTimingTest {
    private fun receiver(port: Int, txt: Map<String, String>) = AirPlayReceiver(
        "Test", InetAddress.getLoopbackAddress(), port, null, null, null, null, null,
        FeatureFlags(0L), txtRecords = txt,
    )

    @Test fun passwordFlagsRequireAnExplicitAdvertisement() {
        assertFalse(receiver(7000, emptyMap()).requiresPassword)
        assertFalse(receiver(7000, mapOf("sf" to "invalid")).requiresPassword)
        assertTrue(receiver(7000, mapOf("pw" to "true")).requiresPassword)
        assertTrue(receiver(7000, mapOf("sf" to "0x8c")).requiresPassword)
        assertTrue(receiver(7000, mapOf("sf" to "80000004")).requiresPassword)
        assertFalse(receiver(7000, mapOf("pw" to "false", "sf" to "0x8c")).requiresPassword)
    }

    @Test fun waitingForTheCodeDoesNotOpenAReceiverConnection() = runBlocking {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { listener ->
            listener.soTimeout = 200
            val requested = CompletableDeferred<Unit>()
            val entry = CompletableDeferred<String?>()
            val session = MirrorSession(receiver(listener.localPort, mapOf("pw" to "true")), InMemoryCredentialStore(), "Test")
            val result = async {
                runCatching { session.connect(360, 800, 30, { null }, { requested.complete(Unit); entry.await() }) }
            }
            withTimeout(3000) { requested.await() }
            try {
                listener.accept().use { fail("RTSP was opened before the password was entered") }
            } catch (_: java.net.SocketTimeoutException) {
                // No receiver deadline can start while its connection is unopened.
            }
            entry.complete(null)
            assertTrue(withTimeout(3000) { result.await() }.isFailure)
            session.close()
        }
    }
}
