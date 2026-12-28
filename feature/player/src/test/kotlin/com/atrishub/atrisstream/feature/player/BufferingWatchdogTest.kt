package com.atrishub.atrisstream.feature.player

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
}
