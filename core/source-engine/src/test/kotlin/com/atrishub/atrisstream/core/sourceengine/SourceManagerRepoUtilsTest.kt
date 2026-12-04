package com.atrishub.atrisstream.core.sourceengine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.MessageDigest

class SourceManagerRepoUtilsTest {

    @Test
    fun `compareSemver orders versions accurately`() {
        assertEquals(0, SourceManager.compareSemver("1.2.3", "v1.2.3"))
        assertTrue(SourceManager.compareSemver("1.2.4", "1.2.3") > 0)
        assertTrue(SourceManager.compareSemver("2.0.0", "1.9.9") > 0)
        assertTrue(SourceManager.compareSemver("1.0.0", "1.1.0") < 0)
        assertEquals(0, SourceManager.compareSemver("1.2.0-beta.1", "1.2"))
    }

    @Test
    fun `verifySha256 accepts matching digest case-insensitively and rejects mismatch`() {
        val payload = """{"id":"test","version":"1.0.0"}"""
        val expected = MessageDigest.getInstance("SHA-256")
            .digest(payload.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

        SourceManager.verifySha256(payload, expected)
        SourceManager.verifySha256(payload, expected.uppercase())

        val mismatch = runCatching {
            SourceManager.verifySha256(payload, "0".repeat(64))
        }
        assertTrue(mismatch.isFailure)

        val empty = runCatching {
            SourceManager.verifySha256(payload, "   ")
        }
        assertTrue(empty.isFailure)
    }

    @Test
    fun `validateRemoteSourceUrl allows https and localhost dev only`() {
        SourceManager.validateRemoteSourceUrl("https://example.com/repo.json")
        SourceManager.validateRemoteSourceUrl("http://localhost:8080/repo.json")
        SourceManager.validateRemoteSourceUrl("http://127.0.0.1:8787/plugin.js")

        assertTrue(runCatching { SourceManager.validateRemoteSourceUrl("http://example.com/repo.json") }.isFailure)
        assertTrue(runCatching { SourceManager.validateRemoteSourceUrl("") }.isFailure)
        assertTrue(runCatching { SourceManager.validateRemoteSourceUrl("https://") }.isFailure)
        assertTrue(runCatching { SourceManager.validateRemoteSourceUrl("https://bad host/repo.json") }.isFailure)
    }
}
