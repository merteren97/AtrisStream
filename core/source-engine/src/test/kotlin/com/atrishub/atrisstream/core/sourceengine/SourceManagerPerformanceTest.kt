package com.atrishub.atrisstream.core.sourceengine

import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceDriverType
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.sourceengine.driver.JsPluginProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

class SourceManagerPerformanceTest {

    private fun allocateUnusedRepository(): AtrisRepository {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafe = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        val allocateInstance = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateInstance.invoke(theUnsafe, AtrisRepository::class.java) as AtrisRepository
    }

    @Test
    fun `computeProviderConfigKey is deterministic compact and omits raw config body`() {
        val largeScript = "function getHome() { return []; }\n" + "x".repeat(4096)
        val key1 = SourceManager.computeProviderConfigKey(SourceDriverType.JS_PLUGIN, "1.0.0", largeScript)
        val key2 = SourceManager.computeProviderConfigKey(SourceDriverType.JS_PLUGIN, "1.0.0", largeScript)
        val keyDifferentVersion = SourceManager.computeProviderConfigKey(SourceDriverType.JS_PLUGIN, "1.0.1", largeScript)

        assertEquals(key1, key2)
        assertNotEquals(key1, keyDifferentVersion)
        assertTrue("Key should be compact SHA-256 based, got len=${key1.length}", key1.length < 100)
        assertFalse("Key must not contain raw config text", key1.contains("function getHome"))
    }

    @Test
    fun `maxCachedJsProviders scales down on low RAM devices`() {
        val repo = allocateUnusedRepository()
        val stdManager = SourceManager(AtrisNetworkClient(), repo, isLowRamDevice = false)
        val lowRamManager = SourceManager(AtrisNetworkClient(), repo, isLowRamDevice = true)

        assertEquals(6, stdManager.maxCachedJsProviders)
        assertEquals(3, lowRamManager.maxCachedJsProviders)
    }

    @Test
    fun `buildProvider is thread-safe and reuses single cached instance under contention`() {
        val manager = SourceManager(AtrisNetworkClient(), allocateUnusedRepository(), isLowRamDevice = true)
        val source = InstalledSource(
            id = "concurrent_js_test",
            name = "Concurrent JS",
            version = "1.0.0",
            baseUrl = "https://example.com",
            manifestUrl = "https://example.com/plugin.js",
            driverType = SourceDriverType.JS_PLUGIN,
            enabled = true,
            isBuiltIn = false,
            supportedTypes = listOf(MediaType.MOVIE),
            languages = listOf("en"),
            rawConfig = "function getHome() { return []; }",
            addedAt = 1L
        )

        val threadCount = 6
        val pool = Executors.newFixedThreadPool(threadCount)
        val startLatch = CountDownLatch(1)
        val doneLatch = CountDownLatch(threadCount)
        val results = arrayOfNulls<Any>(threadCount)
        val failure = AtomicReference<Throwable?>(null)

        try {
            for (i in 0 until threadCount) {
                pool.execute {
                    try {
                        startLatch.await()
                        results[i] = manager.buildProvider(source)
                    } catch (t: Throwable) {
                        failure.compareAndSet(null, t)
                    } finally {
                        doneLatch.countDown()
                    }
                }
            }
            startLatch.countDown()
            doneLatch.await()

            assertEquals(null, failure.get())
            val first = results[0]
            assertTrue(first != null)
            for (i in 1 until threadCount) {
                assertTrue("All concurrent callers must receive the same cached provider", results[i] === first)
            }
            assertEquals(1, manager.cachedProviderCount())
            val key = manager.cachedConfigKey(source.id)!!
            assertFalse(key.contains("function getHome"))
        } finally {
            manager.close()
            pool.shutdownNow()
        }
    }

    @Test
    fun `building more JS providers than low-RAM cap never closes earlier providers`() {
        val manager = SourceManager(AtrisNetworkClient(), allocateUnusedRepository(), isLowRamDevice = true)
        try {
            val providers = (1..7).map { idx ->
                val src = InstalledSource(
                    id = "js_src_$idx",
                    name = "JS Source $idx",
                    version = "1.0.0",
                    baseUrl = "https://example.com/$idx",
                    manifestUrl = "https://example.com/$idx.js",
                    driverType = SourceDriverType.JS_PLUGIN,
                    enabled = true,
                    isBuiltIn = false,
                    supportedTypes = listOf(MediaType.MOVIE, MediaType.TV),
                    languages = listOf("en"),
                    rawConfig = "function getHome() { return []; }",
                    addedAt = idx.toLong()
                )
                manager.buildProvider(src) as JsPluginProvider
            }
            assertEquals(7, providers.size)
            for (provider in providers) {
                assertFalse("Provider ${provider.manifest.id} must stay open for ViewModels", provider.isClosed())
                assertFalse("Lazy JS runtime must not allocate thread before evaluation", provider.hasLoadedRuntime())
            }
            manager.trimMemory()
            for (provider in providers) {
                assertFalse("trimMemory must not permanently close ${provider.manifest.id}", provider.isClosed())
            }
        } finally {
            manager.close()
        }
    }
}
