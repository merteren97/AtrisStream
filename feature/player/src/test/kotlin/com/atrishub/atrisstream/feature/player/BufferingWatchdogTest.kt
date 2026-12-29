package com.atrishub.atrisstream.feature.player

import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BufferingWatchdogTest {

    @Test
    fun `watchdog fires after 18s when not cancelled`() = runTest {
        var timedOut = 0
        val watchdog = BufferingWatchdog(scope = this, timeoutMs = 18_000L) {
            timedOut++
        }

        watchdog.start()
        advanceTimeBy(17_999L)
        runCurrent()
        assertEquals(0, timedOut)

        advanceTimeBy(1L)
        runCurrent()
        assertEquals(1, timedOut)
    }

    @Test
    fun `watchdog does not fire when cancelled before timeout`() = runTest {
        var timedOut = 0
        val watchdog = BufferingWatchdog(scope = this, timeoutMs = 18_000L) {
            timedOut++
        }

        watchdog.start()
        advanceTimeBy(10_000L)
        runCurrent()
        watchdog.cancel()

        advanceTimeBy(20_000L)
        runCurrent()
        assertEquals(0, timedOut)
    }

    @Test
    fun `watchdog restart resets timer`() = runTest {
        var timedOut = 0
        val watchdog = BufferingWatchdog(scope = this, timeoutMs = 18_000L) {
            timedOut++
        }

        watchdog.start()
        advanceTimeBy(15_000L)
        runCurrent()
        watchdog.start()

        advanceTimeBy(15_000L)
        runCurrent()
        assertEquals(0, timedOut)

        advanceTimeBy(3_000L)
        runCurrent()
        assertEquals(1, timedOut)
    }

    @Test
    fun `nextFallbackServerIndex selects untried servers and returns null when exhausted`() {
        assertNull(AtrisPlayerState.nextFallbackServerIndex(0, 1, setOf(0)))

        assertEquals(1, AtrisPlayerState.nextFallbackServerIndex(0, 3, setOf(0)))
        assertEquals(2, AtrisPlayerState.nextFallbackServerIndex(1, 3, setOf(0, 1)))
        assertEquals(0, AtrisPlayerState.nextFallbackServerIndex(1, 3, setOf(1, 2)))
        assertNull(AtrisPlayerState.nextFallbackServerIndex(2, 3, setOf(0, 1, 2)))
    }

    @Test
    fun `shouldAutoFallbackOnHttpCode allows 403 404 and server errors only`() {
        assertTrue(AtrisPlayerState.shouldAutoFallbackOnHttpCode(403))
        assertTrue(AtrisPlayerState.shouldAutoFallbackOnHttpCode(404))
        assertTrue(AtrisPlayerState.shouldAutoFallbackOnHttpCode(410))
        assertTrue(AtrisPlayerState.shouldAutoFallbackOnHttpCode(429))
        assertTrue(AtrisPlayerState.shouldAutoFallbackOnHttpCode(502))
        assertFalse(AtrisPlayerState.shouldAutoFallbackOnHttpCode(200))
        assertFalse(AtrisPlayerState.shouldAutoFallbackOnHttpCode(400))
    }

    @androidx.annotation.OptIn(UnstableApi::class)
    private fun httpException(code: Int): HttpDataSource.InvalidResponseCodeException {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val unsafe = unsafeClass.getDeclaredField("theUnsafe").apply {
            isAccessible = true
        }.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        val dummyDataSpec = allocateInstance.invoke(unsafe, DataSpec::class.java) as DataSpec
        return HttpDataSource.InvalidResponseCodeException(
            code,
            "HTTP $code",
            null,
            emptyMap(),
            dummyDataSpec,
            ByteArray(0)
        )
    }

    @Test
    fun `findHttpResponseCode returns code for direct http error`() {
        val error = httpException(404)
        assertEquals(404, AtrisPlayerState.findHttpResponseCode(error))
    }

    @Test
    fun `findHttpResponseCode unwraps nested cause chain`() {
        val nested = RuntimeException("outer", IllegalStateException("mid", httpException(503)))
        assertEquals(503, AtrisPlayerState.findHttpResponseCode(nested))
    }

    @Test
    fun `findHttpResponseCode stops at depth 8 cap`() {
        var current: Throwable = httpException(429)
        repeat(8) { idx ->
            current = RuntimeException("wrap-$idx", current)
        }
        assertNull(AtrisPlayerState.findHttpResponseCode(current))
    }

    @Test
    fun `findHttpResponseCode returns null for non-http exception and null`() {
        assertNull(AtrisPlayerState.findHttpResponseCode(null))
        assertNull(AtrisPlayerState.findHttpResponseCode(IllegalStateException("codec error")))
    }
}
