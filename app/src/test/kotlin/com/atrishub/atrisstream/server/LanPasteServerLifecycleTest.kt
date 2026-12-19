package com.atrishub.atrisstream.server

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets

class LanPasteServerLifecycleTest {

    private suspend fun waitUntil(timeoutMs: Long = 3_000L, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            delay(25L)
        }
        return condition()
    }

    private fun httpRequest(
        port: Int,
        method: String,
        path: String,
        body: String = ""
    ): Pair<Int, String> {
        val bodyBytes = body.toByteArray(StandardCharsets.UTF_8)
        Socket().use { socket ->
            socket.connect(InetSocketAddress("127.0.0.1", port), 2_000)
            socket.soTimeout = 5_000
            val req = buildString {
                append("$method $path HTTP/1.1\r\n")
                append("Host: 127.0.0.1:$port\r\n")
                append("Content-Type: application/json\r\n")
                append("Content-Length: ${bodyBytes.size}\r\n")
                append("Connection: close\r\n\r\n")
            }.toByteArray(StandardCharsets.UTF_8)
            val out = socket.getOutputStream()
            out.write(req)
            if (bodyBytes.isNotEmpty()) out.write(bodyBytes)
            out.flush()

            val reader = BufferedReader(InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8))
            val statusLine = reader.readLine().orEmpty()
            val statusCode = statusLine.split(" ").getOrNull(1)?.toIntOrNull() ?: 0
            val text = reader.readText()
            return statusCode to text
        }
    }

    @Test
    fun rapidStartStopRestart_endsInCleanStoppedState() = runBlocking {
        val server = LanPasteServer(port = 0)
        repeat(5) {
            server.start()
            delay(10L)
            server.stop()
            delay(10L)
        }
        assertTrue(waitUntil { server.serverState.value == LanServerState.STOPPED && !server.isRunning.value })
        assertFalse(server.isRunning.value)
    }

    @Test
    fun requestStopDebounce_cancelledByQuickStart_keepsServerRunningOnSamePort() = runBlocking {
        val server = LanPasteServer(port = 0)
        server.start()
        assertTrue(waitUntil { server.isRunning.value && server.serverState.value == LanServerState.RUNNING })
        val originalPort = server.boundPortForTest()

        server.requestStop(debounceMs = 400L)
        delay(100L)
        server.start()
        delay(500L)

        assertTrue(server.isRunning.value)
        assertEquals(LanServerState.RUNNING, server.serverState.value)
        assertEquals(originalPort, server.boundPortForTest())

        server.stop()
        assertTrue(waitUntil { !server.isRunning.value })
    }

    @Test
    fun defaultPortBusy_fallsBackToEphemeralPort() = runBlocking {
        val blocker = try {
            ServerSocket(LanPasteServer.DEFAULT_PORT)
        } catch (_: Exception) {
            // Skip gracefully if port 8787 is already owned externally in CI/dev.
            return@runBlocking
        }

        val server = LanPasteServer(port = LanPasteServer.DEFAULT_PORT)
        try {
            server.start()
            assertTrue(waitUntil(timeoutMs = 5_000L) { server.isRunning.value })
            val bound = server.boundPortForTest()
            assertNotEquals(LanPasteServer.DEFAULT_PORT, bound)
            assertTrue(bound > 0)
            assertTrue(server.lastStatusMessage.value?.contains("Fallback port") == true)
        } finally {
            server.stop()
            waitUntil { !server.isRunning.value }
            runCatching { blocker.close() }
        }
    }

    @Test
    fun concurrentInfoRequests_succeedWithSemaphore() = runBlocking {
        val server = LanPasteServer(port = 0, isLowRamDevice = true)
        server.start()
        assertTrue(waitUntil { server.isRunning.value })
        val port = server.boundPortForTest()

        try {
            val codes = (1..6).map {
                async(Dispatchers.IO) {
                    httpRequest(port, "GET", "/api/v1/info").first
                }
            }.awaitAll()
            assertTrue(codes.all { it == 200 })
        } finally {
            server.stop()
            waitUntil { !server.isRunning.value }
        }
    }

    @Test
    fun pairRateLimit_blocksAfterFiveFailedAttempts() = runBlocking {
        val server = LanPasteServer(port = 0)
        server.setupVisible = true
        server.start()
        assertTrue(waitUntil { server.isRunning.value })
        val port = server.boundPortForTest()

        try {
            val wrongPin = if (server.pairingPin.value == "000000") "000001" else "000000"
            repeat(LanPasteServer.PAIR_MAX_FAILED_ATTEMPTS) {
                val (code, _) = httpRequest(port, "POST", "/api/v1/pair", """{"pin":"$wrongPin","deviceName":"Test"}""")
                assertEquals(403, code)
            }
            val (limitedCode, _) = httpRequest(port, "POST", "/api/v1/pair", """{"pin":"$wrongPin","deviceName":"Test"}""")
            assertEquals(429, limitedCode)
        } finally {
            server.stop()
            waitUntil { !server.isRunning.value }
        }
    }

    @Test
    fun clientSoTimeout_alignedWithDesktopTimeout() {
        assertEquals(15_000, LanPasteServer.CLIENT_SO_TIMEOUT_MS)
    }
}
