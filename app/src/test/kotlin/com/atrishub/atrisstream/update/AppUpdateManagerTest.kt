package com.atrishub.atrisstream.update

import com.atrishub.atrisstream.server.LanPasteServer
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AppUpdateManagerTest {

    @Test
    fun semVer_parsesAndComparesCorrectly() {
        val v1 = SemVer.parse("v0.1.0")
        val v2 = SemVer.parse("0.2.0")
        val v3 = SemVer.parse("1.0.0-beta.2+build42")
        val v4 = SemVer.parse("1.0.0-beta.11")
        val v5 = SemVer.parse("1.0.0")

        assertNotNull(v1)
        assertNotNull(v2)
        assertNotNull(v3)
        assertNotNull(v4)
        assertNotNull(v5)
        assertNull(SemVer.parse("not-a-version"))

        assertTrue(SemVer.isNewer("0.2.0", "0.1.0"))
        assertTrue(SemVer.isNewer("v1.0.0", "0.9.9"))
        assertTrue(SemVer.isNewer("1.0.0-beta.11", "1.0.0-beta.2"))
        assertTrue(SemVer.isNewer("1.0.0", "1.0.0-rc.1"))
        assertFalse(SemVer.isNewer("0.1.0", "0.1.0"))
        assertFalse(SemVer.isNewer("0.1.0-beta.1", "0.1.0"))
        assertFalse(SemVer.isNewer("0.0.9", "0.1.0"))
    }

    @Test
    fun parseManifest_extractsAndroidTvAssetAndIgnoresDesktopAssets() {
        val manifestJson = """
            {
              "schemaVersion": 1,
              "version": "0.2.0",
              "tag": "v0.2.0",
              "publishedAt": "2026-11-28T12:00:00Z",
              "releaseNotes": "Added auto-update & LAN push.",
              "releaseUrl": "https://github.com/merteren97/AtrisStream/releases/tag/v0.2.0",
              "assets": {
                "windowsX64Nsis": {
                  "fileName": "AtrisStream-Setup-0.2.0.exe",
                  "url": "https://example.com/setup.exe",
                  "sha256": "aaaa",
                  "size": 99999
                },
                "androidTv": {
                  "fileName": "AtrisStream-AndroidTV-v0.2.0.apk",
                  "url": "https://github.com/merteren97/AtrisStream/releases/download/v0.2.0/AtrisStream-AndroidTV-v0.2.0.apk",
                  "sha256": "ABCDEF0123456789",
                  "size": 12345678,
                  "versionCode": 42
                }
              }
            }
        """.trimIndent()

        val release = AppUpdateManager.parseManifest(manifestJson, currentVersion = "0.1.0", currentVersionCode = 1)
        assertNotNull(release)
        assertEquals("0.2.0", release!!.version)
        assertEquals("v0.2.0", release.tag)
        assertEquals("AtrisStream-AndroidTV-v0.2.0.apk", release.fileName)
        assertEquals("abcdef0123456789", release.sha256)
        assertEquals(12345678L, release.sizeBytes)
        assertEquals(42, release.versionCode)

        // Same version & lower versionCode -> up to date (validManifest=true, release=null)
        val upToDateResult = AppUpdateManager.parseManifestResult(manifestJson, currentVersion = "0.2.0", currentVersionCode = 42)
        assertTrue(upToDateResult.validManifest)
        assertNull(upToDateResult.release)

        // Same version but higher versionCode -> update available
        val newerCode = AppUpdateManager.parseManifest(manifestJson, currentVersion = "0.2.0", currentVersionCode = 41)
        assertNotNull(newerCode)

        // sanitizeFileName hardening
        assertEquals("update.apk", AppUpdateManager.sanitizeFileName("."))
        assertEquals("update.apk", AppUpdateManager.sanitizeFileName(".."))
        assertEquals("update.apk", AppUpdateManager.sanitizeFileName("   "))
        assertEquals(120, AppUpdateManager.sanitizeFileName("a".repeat(200)).length)
    }

    @Test
    fun parseGitHubRelease_findsApkAndSkipsDrafts() {
        val releaseJson = """
            {
              "tag_name": "v0.1.2",
              "body": "Bug fixes",
              "html_url": "https://github.com/merteren97/AtrisStream/releases/tag/v0.1.2",
              "published_at": "2026-11-20T10:00:00Z",
              "draft": false,
              "prerelease": false,
              "assets": [
                {
                  "name": "AtrisStream-Desktop-0.1.2.exe",
                  "browser_download_url": "https://example.com/desktop.exe",
                  "size": 50000000
                },
                {
                  "name": "AtrisStream-AndroidTV-v0.1.2.apk",
                  "browser_download_url": "https://example.com/tv.apk",
                  "size": 25000000
                }
              ]
            }
        """.trimIndent()

        val parsed = AppUpdateManager.parseGitHubRelease(releaseJson, currentVersion = "0.1.0")
        assertNotNull(parsed)
        assertEquals("0.1.2", parsed!!.version)
        assertEquals("AtrisStream-AndroidTV-v0.1.2.apk", parsed.fileName)
        assertEquals("https://example.com/tv.apk", parsed.downloadUrl)
        assertNull(parsed.sha256)

        val draftJson = releaseJson.replace("\"draft\": false", "\"draft\": true")
        assertNull(AppUpdateManager.parseGitHubRelease(draftJson, currentVersion = "0.1.0"))
    }

    @Test
    fun sha256Helpers_verifyFileAndBytes() {
        val payload = "AtrisStream-APK-Test-Payload".toByteArray()
        val expected = AppUpdateManager.sha256Hex(payload)
        val tmpFile = File.createTempFile("atris_sha_test", ".apk")
        try {
            tmpFile.writeBytes(payload)
            val fileSha = AppUpdateManager.sha256Hex(tmpFile)
            assertEquals(expected, fileSha)
            assertTrue(AppUpdateManager.isSha256Match(expected.uppercase(), fileSha))
            assertTrue(AppUpdateManager.isSha256Match(null, fileSha))
            assertFalse(AppUpdateManager.isSha256Match("0000", fileSha))
        } finally {
            tmpFile.delete()
        }
    }

    @Test
    fun lanApkEndpoint_enforcesAuthAndSha256() = runBlocking {
        val server = LanPasteServer(port = 0)
        server.addAuthorizedTokenForTest("secret-token-123")
        server.start()

        // Wait briefly for ServerSocket(0) to bind
        var boundPort = 0
        repeat(30) {
            if (server.isRunning.value) {
                boundPort = server.boundPortForTest()
                if (boundPort > 0) return@repeat
            }
            delay(50)
        }
        assertTrue("Server failed to bind", boundPort > 0)

        val client = OkHttpClient()
        val apkBytes = "FAKE_APK_BINARY_CONTENT_1234567890".toByteArray()
        val apkSha = AppUpdateManager.sha256Hex(apkBytes)
        val mediaType = "application/vnd.android.package-archive".toMediaType()
        val url = "http://127.0.0.1:$boundPort/api/v1/update/apk"

        try {
            // 1. Unauthorized without token
            val unauthReq = Request.Builder()
                .url(url)
                .post(apkBytes.toRequestBody(mediaType))
                .build()
            client.newCall(unauthReq).execute().use { resp ->
                assertEquals(401, resp.code)
            }

            // 2. SHA-256 mismatch -> 400
            val badShaReq = Request.Builder()
                .url(url)
                .header("X-Atris-Token", "secret-token-123")
                .header("X-Atris-Version", "0.2.5")
                .header("X-Atris-Sha256", "deadbeef")
                .post(apkBytes.toRequestBody(mediaType))
                .build()
            client.newCall(badShaReq).execute().use { resp ->
                assertEquals(400, resp.code)
                assertTrue(resp.body?.string().orEmpty().contains("SHA-256"))
            }

            // 3. Valid token + valid SHA-256 -> 200 OK
            val okReq = Request.Builder()
                .url(url)
                .header("X-Atris-Token", "secret-token-123")
                .header("X-Atris-Version", "0.2.5")
                .header("X-Atris-Sha256", apkSha)
                .post(apkBytes.toRequestBody(mediaType))
                .build()
            client.newCall(okReq).execute().use { resp ->
                assertEquals(200, resp.code)
                val body = resp.body?.string().orEmpty()
                assertTrue(body.contains("\"status\":\"ready\""))
                assertTrue(body.contains("\"version\":\"0.2.5\""))
                assertTrue(body.contains("\"bytes\":${apkBytes.size}"))
            }
        } finally {
            server.stop()
        }
    }

    @Test
    fun validateDownloadUrl_enforcesHttpsAndTrustedHosts() {
        assertTrue(
            AppUpdateManager.validateDownloadUrl(
                "https://github.com/merteren97/AtrisStream/releases/download/v0.1.7/AtrisStream-AndroidTV-v0.1.7.apk"
            )
        )
        assertTrue(
            AppUpdateManager.validateDownloadUrl(
                "https://objects.githubusercontent.com/github-production-release-asset/12345/app.apk"
            )
        )
        assertTrue(
            AppUpdateManager.validateDownloadUrl(
                "https://release-assets.githubusercontent.com/some/path/app.apk"
            )
        )

        assertFalse(
            AppUpdateManager.validateDownloadUrl(
                "http://github.com/merteren97/AtrisStream/releases/download/v0.1.7/app.apk"
            )
        )
        assertFalse(
            AppUpdateManager.validateDownloadUrl("https://evil.example.com/app.apk")
        )
        assertFalse(
            AppUpdateManager.validateDownloadUrl("file:///sdcard/Download/app.apk")
        )
        assertFalse(AppUpdateManager.validateDownloadUrl(""))
    }

    @Test
    fun isRequiredSha256Match_rejectsNullOrBlankExpected() {
        val sampleSha = AppUpdateManager.sha256Hex("sample".toByteArray())
        assertTrue(AppUpdateManager.isRequiredSha256Match(sampleSha.uppercase(), sampleSha))
        assertFalse(AppUpdateManager.isRequiredSha256Match(null, sampleSha))
        assertFalse(AppUpdateManager.isRequiredSha256Match("", sampleSha))
        assertFalse(AppUpdateManager.isRequiredSha256Match("   ", sampleSha))
        assertFalse(AppUpdateManager.isRequiredSha256Match("deadbeef", sampleSha))
    }

    @Test
    fun validateRemoteReleaseForDownload_rejectsMissingSha256BeforeNetwork() {
        val missingShaRelease = UpdateReleaseInfo(
            version = "0.1.7",
            tag = "v0.1.7",
            releaseNotes = "",
            releaseUrl = null,
            publishedAt = null,
            downloadUrl = "https://github.com/merteren97/AtrisStream/releases/download/v0.1.7/AtrisStream-AndroidTV-v0.1.7.apk",
            fileName = "AtrisStream-AndroidTV-v0.1.7.apk",
            sha256 = null,
            sizeBytes = 1024L,
            versionCode = 107900
        )
        assertEquals(
            "Missing expected SHA-256 checksum",
            AppUpdateManager.validateRemoteReleaseForDownload(missingShaRelease)
        )
        assertNull(
            AppUpdateManager.validateRemoteReleaseForDownload(
                missingShaRelease.copy(sha256 = "abcdef1234567890")
            )
        )
    }

    @Test
    fun parseGitHubRelease_parsesDigestWhenPresent() {
        val withDigestJson = """
            {
              "tag_name": "v0.1.7",
              "body": "Release notes",
              "draft": false,
              "assets": [
                {
                  "name": "AtrisStream-AndroidTV-v0.1.7.apk",
                  "browser_download_url": "https://github.com/merteren97/AtrisStream/releases/download/v0.1.7/AtrisStream-AndroidTV-v0.1.7.apk",
                  "size": 1024,
                  "digest": "sha256:ABCDEF1234567890"
                }
              ]
            }
        """.trimIndent()

        val parsed = AppUpdateManager.parseGitHubRelease(withDigestJson, currentVersion = "0.1.6")
        assertNotNull(parsed)
        assertEquals("abcdef1234567890", parsed!!.sha256)
    }

    @Test
    fun parseManifest_extractsSigningCertAndRejectsLowerVersionCode() {
        val manifestJson = """
            {
              "schemaVersion": 1,
              "version": "0.2.0",
              "tag": "v0.2.0",
              "assets": {
                "androidTv": {
                  "fileName": "AtrisStream-AndroidTV-v0.2.0.apk",
                  "url": "https://github.com/merteren97/AtrisStream/releases/download/v0.2.0/AtrisStream-AndroidTV-v0.2.0.apk",
                  "sha256": "abc123",
                  "size": 1000,
                  "versionCode": 50,
                  "signingCertSha256": "DAA29C07470F2F45DD343C648604376301FAF0F01D2265D9FC8D1B1C7B7DE5D6"
                }
              }
            }
        """.trimIndent()

        val valid = AppUpdateManager.parseManifestResult(
            manifestJson,
            currentVersion = "0.1.7",
            currentVersionCode = 10
        )
        assertTrue(valid.validManifest)
        assertNotNull(valid.release)
        assertEquals(
            "daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6",
            valid.release!!.signingCertSha256
        )

        // Higher SemVer (0.2.0 > 0.1.7) but lower versionCode (50 < 100) must be rejected.
        val downgrade = AppUpdateManager.parseManifestResult(
            manifestJson,
            currentVersion = "0.1.7",
            currentVersionCode = 100
        )
        assertTrue(downgrade.validManifest)
        assertNull(downgrade.release)
    }

    @Test
    fun apkPackageInspector_evaluatesCompatibilityStates() {
        val certA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        val certB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        val installed = InstalledPackageMetadata(
            packageName = "com.atrishub.atrisstream",
            versionCode = 100L,
            signingCertSha256s = listOf(certA)
        )

        assertEquals(
            ApkCompatibilityResult.Compatible,
            ApkPackageInspector.evaluateCompatibility(
                installed = installed,
                incoming = ApkMetadata("com.atrishub.atrisstream", 101L, "0.1.7", listOf(certA)),
                expectedCertSha256 = certA
            )
        )

        val pkgMismatch = ApkPackageInspector.evaluateCompatibility(
            installed = installed,
            incoming = ApkMetadata("com.atrishub.atrisstream.debug", 101L, "0.1.7", listOf(certA)),
            expectedCertSha256 = null
        )
        assertTrue(pkgMismatch is ApkCompatibilityResult.PackageMismatch)

        val downgrade = ApkPackageInspector.evaluateCompatibility(
            installed = installed,
            incoming = ApkMetadata("com.atrishub.atrisstream", 99L, "0.1.6", listOf(certA)),
            expectedCertSha256 = null
        )
        assertTrue(downgrade is ApkCompatibilityResult.DowngradeBlocked)

        val expectedMismatch = ApkPackageInspector.evaluateCompatibility(
            installed = installed,
            incoming = ApkMetadata("com.atrishub.atrisstream", 101L, "0.1.7", listOf(certB)),
            expectedCertSha256 = certA
        )
        assertTrue(expectedMismatch is ApkCompatibilityResult.ExpectedCertMismatch)

        val signingConflict = ApkPackageInspector.evaluateCompatibility(
            installed = installed,
            incoming = ApkMetadata("com.atrishub.atrisstream", 101L, "0.1.7", listOf(certB)),
            expectedCertSha256 = null
        )
        assertTrue(signingConflict is ApkCompatibilityResult.SigningConflict)
    }

    @Test
    fun lanServer_infoVersionDowngradeAndBackupRestoreAuth() = runBlocking {
        val server = LanPasteServer(port = 0)
        server.addAuthorizedTokenForTest("secret-token-123")
        server.start()

        var boundPort = 0
        repeat(30) {
            if (server.isRunning.value) {
                boundPort = server.boundPortForTest()
                if (boundPort > 0) return@repeat
            }
            delay(50)
        }
        assertTrue("Server failed to bind", boundPort > 0)

        val client = OkHttpClient()
        val baseUrl = "http://127.0.0.1:$boundPort"
        val jsonMediaType = "application/json; charset=utf-8".toMediaType()
        val apkMediaType = "application/vnd.android.package-archive".toMediaType()

        try {
            // 1. /api/v1/info includes packageId
            val infoReq = Request.Builder().url("$baseUrl/api/v1/info").get().build()
            client.newCall(infoReq).execute().use { resp ->
                assertEquals(200, resp.code)
                val body = resp.body?.string().orEmpty()
                assertTrue(body.contains("\"packageId\""))
            }

            // 2. /api/v1/update/apk rejects X-Atris-Version-Code: 0 with 409 VERSION_DOWNGRADE
            val downgradeReq = Request.Builder()
                .url("$baseUrl/api/v1/update/apk")
                .header("X-Atris-Token", "secret-token-123")
                .header("X-Atris-Version", "0.1.5")
                .header("X-Atris-Version-Code", "0")
                .post("FAKE".toByteArray().toRequestBody(apkMediaType))
                .build()
            client.newCall(downgradeReq).execute().use { resp ->
                assertEquals(409, resp.code)
                val body = resp.body?.string().orEmpty()
                assertTrue(body.contains("VERSION_DOWNGRADE"))
            }

            // 2.5 Missing X-Atris-Sha256 -> 400
            val missingShaReq = Request.Builder()
                .url("$baseUrl/api/v1/update/apk")
                .header("X-Atris-Token", "secret-token-123")
                .header("X-Atris-Version", "0.2.5")
                .post("FAKE_APK_BINARY_CONTENT".toByteArray().toRequestBody(apkMediaType))
                .build()
            client.newCall(missingShaReq).execute().use { resp ->
                assertEquals(400, resp.code)
            }

            // 3. GET /api/v1/backup enforces X-Atris-Token
            val unauthBackup = Request.Builder().url("$baseUrl/api/v1/backup").get().build()
            client.newCall(unauthBackup).execute().use { resp ->
                assertEquals(401, resp.code)
            }

            val authBackup = Request.Builder()
                .url("$baseUrl/api/v1/backup")
                .header("X-Atris-Token", "secret-token-123")
                .get()
                .build()
            client.newCall(authBackup).execute().use { resp ->
                assertEquals(200, resp.code)
                assertTrue(resp.header("Content-Disposition").orEmpty().contains("atrisstream-backup.json"))
                assertTrue(resp.body?.string().orEmpty().contains("\"packageId\""))
            }

            // 4. POST /api/v1/restore enforces X-Atris-Token and filters isBuiltIn sources
            val restorePayload = """
                {
                  "version": 1,
                  "sources": [
                    {
                      "id": "builtin_fake",
                      "name": "Fake Builtin",
                      "version": "1.0.0",
                      "baseUrl": "https://example.com",
                      "driverType": "JS_PLUGIN",
                      "isBuiltIn": true
                    }
                  ]
                }
            """.trimIndent()

            val unauthRestore = Request.Builder()
                .url("$baseUrl/api/v1/restore")
                .post(restorePayload.toRequestBody(jsonMediaType))
                .build()
            client.newCall(unauthRestore).execute().use { resp ->
                assertEquals(401, resp.code)
            }

            val authRestore = Request.Builder()
                .url("$baseUrl/api/v1/restore")
                .header("X-Atris-Token", "secret-token-123")
                .post(restorePayload.toRequestBody(jsonMediaType))
                .build()
            client.newCall(authRestore).execute().use { resp ->
                assertEquals(200, resp.code)
                val body = resp.body?.string().orEmpty()
                assertTrue(body.contains("\"status\":\"ok\""))
                assertTrue(body.contains("\"sourcesRestored\":0"))
            }
        } finally {
            server.stop()
        }
    }
}
