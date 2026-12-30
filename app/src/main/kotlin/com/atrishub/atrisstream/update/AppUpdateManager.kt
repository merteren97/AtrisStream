package com.atrishub.atrisstream.update

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.IntentCompat
import com.atrishub.atrisstream.BuildConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest

/**
 * Coordinates Android TV auto-updates from GitHub Releases (`update-manifest.json` with
 * GitHub API fallback) and LAN APK pushes from AtrisStream Desktop.
 */
class AppUpdateManager(
    context: Context,
    private val okHttpClient: OkHttpClient,
    val currentVersion: String = BuildConfig.VERSION_NAME,
    val currentVersionCode: Int = BuildConfig.VERSION_CODE,
    val expectedReleaseCertSha256: String = BuildConfig.EXPECTED_RELEASE_CERT_SHA256
) {
    private val appContext = context.applicationContext
    private val prefs by lazy { appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE) }
    val updatesDir: File by lazy { File(appContext.cacheDir, UPDATES_DIR_NAME) }

    private val initScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var autoCheckOverridden = false

    private var pendingInstallFile: File? = null
    private var pendingInstallRelease: UpdateReleaseInfo? = null
    private var lastReadyState: UpdateUiState.ReadyToInstall? = null
    private var activeSessionId: Int? = null

    private val _state = MutableStateFlow<UpdateUiState>(UpdateUiState.Idle)
    val state: StateFlow<UpdateUiState> = _state.asStateFlow()

    private val _autoCheckUpdates = MutableStateFlow(true)
    val autoCheckUpdates: StateFlow<Boolean> = _autoCheckUpdates.asStateFlow()

    init {
        initScope.launch {
            val saved = prefs.getBoolean(KEY_AUTO_CHECK, true)
            if (!autoCheckOverridden) {
                _autoCheckUpdates.value = saved
            }
        }
    }

    fun setAutoCheckUpdates(enabled: Boolean) {
        autoCheckOverridden = true
        _autoCheckUpdates.value = enabled
        initScope.launch {
            prefs.edit().putBoolean(KEY_AUTO_CHECK, enabled).apply()
        }
    }

    fun getSkippedVersion(): String? = prefs.getString(KEY_SKIPPED_VERSION, null)

    fun skipVersion(version: String) {
        prefs.edit().putString(KEY_SKIPPED_VERSION, version).apply()
        if (_state.value is UpdateUiState.Available) {
            _state.value = UpdateUiState.Idle
        }
    }

    fun dismissPrompt() {
        _state.value = UpdateUiState.Idle
    }

    suspend fun checkForUpdates(manual: Boolean = false) {
        val current = _state.value
        if (current is UpdateUiState.Checking ||
            current is UpdateUiState.Downloading ||
            current is UpdateUiState.Verifying
        ) {
            return
        }

        _state.value = UpdateUiState.Checking
        val result = withContext(Dispatchers.IO) {
            runCatching {
                val manifestResult = fetchManifestUpdate()
                if (manifestResult?.validManifest == true) {
                    manifestResult.release
                } else {
                    fetchGitHubFallbackUpdate()
                }
            }
        }

        result.fold(
            onSuccess = { release ->
                if (release == null) {
                    _state.value = if (manual) {
                        UpdateUiState.UpToDate(currentVersion)
                    } else {
                        UpdateUiState.Idle
                    }
                } else if (!manual && release.version == getSkippedVersion()) {
                    _state.value = UpdateUiState.Idle
                } else {
                    _state.value = UpdateUiState.Available(release)
                }
            },
            onFailure = { err ->
                _state.value = if (manual) {
                    UpdateUiState.Error(err.message ?: "Update check failed")
                } else {
                    UpdateUiState.Idle
                }
            }
        )
    }

    suspend fun downloadAndVerify(release: UpdateReleaseInfo) {
        val current = _state.value
        if (current is UpdateUiState.Downloading || current is UpdateUiState.Verifying) {
            return
        }
        val validationError = validateRemoteReleaseForDownload(release)
        if (validationError != null) {
            _state.value = UpdateUiState.Error(validationError)
            return
        }

        val initialTotal = release.sizeBytes ?: -1L
        _state.value = UpdateUiState.Downloading(
            release = release,
            progress = 0f,
            downloadedBytes = 0L,
            totalBytes = initialTotal
        )

        val result = withContext(Dispatchers.IO) {
            runCatching {
                updatesDir.mkdirs()
                cleanOldApks(keepFile = null)

                val safeName = sanitizeFileName(
                    release.fileName.ifBlank { "AtrisStream-${release.version}.apk" }
                )
                val partFile = File(updatesDir, "$safeName.part")
                val finalFile = File(updatesDir, safeName)
                if (partFile.exists()) partFile.delete()

                val request = Request.Builder()
                    .url(release.downloadUrl)
                    .get()
                    .build()

                val digest = MessageDigest.getInstance("SHA-256")
                var downloaded = 0L

                okHttpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        throw IOException("Download failed (HTTP ${response.code})")
                    }
                    if (!validateDownloadUrl(response.request.url.toString())) {
                        throw IOException("Untrusted APK redirect URL")
                    }
                    val body = response.body ?: throw IOException("Empty APK response body")
                    val totalBytes = body.contentLength().takeIf { it > 0L } ?: initialTotal

                    body.byteStream().use { input ->
                        FileOutputStream(partFile).use { output ->
                            val buffer = ByteArray(16 * 1024)
                            var lastEmitTime = 0L
                            while (true) {
                                val read = input.read(buffer)
                                if (read == -1) break
                                output.write(buffer, 0, read)
                                digest.update(buffer, 0, read)
                                downloaded += read

                                val now = System.currentTimeMillis()
                                if (now - lastEmitTime >= 100L) {
                                    lastEmitTime = now
                                    val progress = if (totalBytes > 0L) {
                                        (downloaded.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f)
                                    } else {
                                        0f
                                    }
                                    _state.value = UpdateUiState.Downloading(
                                        release = release,
                                        progress = progress,
                                        downloadedBytes = downloaded,
                                        totalBytes = totalBytes
                                    )
                                }
                            }
                            output.flush()
                        }
                    }
                }

                _state.value = UpdateUiState.Verifying(release)
                val actualSha = digest.digest().toHexString()
                if (!isRequiredSha256Match(release.sha256, actualSha)) {
                    partFile.delete()
                    throw IOException("SHA-256 verification failed")
                }

                if (finalFile.exists()) finalFile.delete()
                if (!partFile.renameTo(finalFile)) {
                    partFile.copyTo(finalFile, overwrite = true)
                    partFile.delete()
                }
                finalFile
            }
        }

        result.fold(
            onSuccess = { apkFile ->
                val readyState = UpdateUiState.ReadyToInstall(
                    apkFile = apkFile,
                    release = release,
                    fromLan = false
                )
                lastReadyState = readyState
                _state.value = readyState
            },
            onFailure = { err ->
                _state.value = UpdateUiState.Error(err.message ?: "Download failed")
            }
        )
    }

    fun onLanApkReceived(
        apkFile: File,
        version: String?,
        releaseNotes: String? = null,
        sha256: String? = null
    ) {
        cleanOldApks(keepFile = apkFile)
        val cleanVersion = version?.trim()?.takeIf { it.isNotEmpty() } ?: "LAN"
        val release = UpdateReleaseInfo(
            version = cleanVersion,
            tag = if (cleanVersion == "LAN") "LAN" else "v${cleanVersion.removePrefix("v")}",
            releaseNotes = releaseNotes?.trim().orEmpty(),
            releaseUrl = null,
            publishedAt = null,
            downloadUrl = "",
            fileName = apkFile.name,
            sha256 = sha256,
            sizeBytes = apkFile.length(),
            versionCode = null,
            fromLan = true
        )
        val readyState = UpdateUiState.ReadyToInstall(
            apkFile = apkFile,
            release = release,
            fromLan = true
        )
        lastReadyState = readyState
        _state.value = readyState
    }

    fun inspectApkForInstall(
        context: Context,
        apkFile: File,
        release: UpdateReleaseInfo? = null
    ): ApkCompatibilityResult {
        val expectedCert = if (release?.fromLan == true) {
            release.signingCertSha256?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        } else {
            release?.signingCertSha256?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
                ?: expectedReleaseCertSha256.trim().lowercase().takeIf { it.isNotEmpty() }
        }
        return ApkPackageInspector.inspectAndCompare(context, apkFile, expectedCert)
    }

    fun installApk(
        context: Context,
        apkFile: File,
        release: UpdateReleaseInfo? = null
    ): Boolean {
        if (!apkFile.exists()) {
            _state.value = UpdateUiState.Error("APK file not found")
            return false
        }

        val effectiveRelease = release ?: UpdateReleaseInfo(
            version = currentVersion,
            tag = "v$currentVersion",
            releaseNotes = "",
            releaseUrl = null,
            publishedAt = null,
            downloadUrl = "",
            fileName = apkFile.name,
            sha256 = null,
            sizeBytes = apkFile.length(),
            versionCode = null
        )
        lastReadyState = UpdateUiState.ReadyToInstall(
            apkFile = apkFile,
            release = effectiveRelease,
            fromLan = effectiveRelease.fromLan
        )

        when (val compatibility = inspectApkForInstall(context, apkFile, effectiveRelease)) {
            is ApkCompatibilityResult.InvalidApk -> {
                _state.value = UpdateUiState.Error(compatibility.reason)
                return false
            }
            is ApkCompatibilityResult.PackageMismatch -> {
                _state.value = UpdateUiState.Error(
                    "Package ID mismatch (${compatibility.actualPackage})"
                )
                return false
            }
            is ApkCompatibilityResult.DowngradeBlocked -> {
                _state.value = UpdateUiState.Error(
                    "Cannot downgrade from versionCode ${compatibility.installedVersionCode} to ${compatibility.incomingVersionCode}"
                )
                return false
            }
            is ApkCompatibilityResult.ExpectedCertMismatch -> {
                _state.value = UpdateUiState.Error(
                    "APK signing certificate does not match expected release key"
                )
                return false
            }
            is ApkCompatibilityResult.SigningConflict -> {
                _state.value = UpdateUiState.SigningConflict(
                    apkFile = apkFile,
                    release = effectiveRelease,
                    installedCertSha256 = compatibility.installedCertSha256s.firstOrNull(),
                    incomingCertSha256 = compatibility.incomingCertSha256s.firstOrNull()
                )
                return false
            }
            ApkCompatibilityResult.Compatible -> Unit
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            _state.value = UpdateUiState.PermissionRequired(apkFile, effectiveRelease)
            return false
        }

        return runCatching {
            pendingInstallFile = apkFile
            pendingInstallRelease = effectiveRelease
            activeSessionId = AppInstallSessionManager.installApk(context, apkFile)
            _state.value = UpdateUiState.Installing(effectiveRelease)
            true
        }.getOrElse { err ->
            activeSessionId = null
            _state.value = UpdateUiState.Error(err.message ?: "Unable to start installer")
            false
        }
    }

    fun onInstallSessionResult(intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        if (activeSessionId != null && sessionId != -1 && sessionId != activeSessionId) {
            return
        }

        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        val confirmIntent = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)

        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val apkFile = pendingInstallFile
                val release = pendingInstallRelease
                if (confirmIntent != null && apkFile != null && release != null) {
                    _state.value = UpdateUiState.AwaitingUserConfirmation(
                        confirmIntent = confirmIntent,
                        apkFile = apkFile,
                        release = release
                    )
                } else {
                    activeSessionId = null
                    _state.value = UpdateUiState.Error(message ?: "Missing user confirmation intent")
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                activeSessionId = null
                pendingInstallFile = null
                pendingInstallRelease = null
                lastReadyState = null
                cleanOldApks(keepFile = null)
                _state.value = UpdateUiState.Installed
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                activeSessionId = null
                _state.value = lastReadyState ?: UpdateUiState.Idle
            }
            PackageInstaller.STATUS_FAILURE_CONFLICT,
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> {
                activeSessionId = null
                val apkFile = pendingInstallFile
                val release = pendingInstallRelease
                if (apkFile != null && release != null) {
                    _state.value = UpdateUiState.SigningConflict(
                        apkFile = apkFile,
                        release = release,
                        installedCertSha256 = ApkPackageInspector.getInstalledSigningCertSha256(appContext),
                        incomingCertSha256 = ApkPackageInspector.inspectApk(appContext, apkFile)
                            ?.signingCertSha256s
                            ?.firstOrNull(),
                        reason = message
                    )
                } else {
                    _state.value = UpdateUiState.Error(message ?: "Package installation conflict")
                }
            }
            else -> {
                activeSessionId = null
                _state.value = UpdateUiState.Error(message ?: "Installation failed (status $status)")
            }
        }
    }

    fun consumePendingConfirmation(activity: Activity): Boolean {
        val current = _state.value as? UpdateUiState.AwaitingUserConfirmation ?: return false
        _state.value = UpdateUiState.Installing(current.release)
        return runCatching {
            activity.startActivity(current.confirmIntent)
            true
        }.getOrElse { err ->
            activeSessionId = null
            _state.value = UpdateUiState.Error(err.message ?: "Unable to launch installer confirmation")
            false
        }
    }

    fun cancelInstalling() {
        activeSessionId?.let { AppInstallSessionManager.abandonSession(appContext, it) }
        activeSessionId = null
        _state.value = lastReadyState ?: UpdateUiState.Idle
    }

    fun createUninstallIntent(context: Context): Intent =
        Intent(
            Intent.ACTION_DELETE,
            Uri.parse("package:${context.packageName}")
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun createUnknownSourcesIntent(context: Context): Intent =
        Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}")
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun fetchManifestUpdate(): ManifestParseResult? {
        val request = Request.Builder()
            .url(MANIFEST_URL)
            .header("Accept", "application/json")
            .get()
            .build()
        return runCatching {
            okHttpClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                val body = response.body?.string().orEmpty()
                if (body.isBlank()) return@use null
                parseManifestResult(body, currentVersion, currentVersionCode)
            }
        }.getOrNull()
    }

    private fun fetchGitHubFallbackUpdate(): UpdateReleaseInfo? {
        val request = Request.Builder()
            .url(GITHUB_API_URL)
            .header("Accept", "application/vnd.github+json")
            .get()
            .build()
        return okHttpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IOException("GitHub API HTTP ${response.code}")
            }
            val body = response.body?.string().orEmpty()
            if (body.isBlank()) {
                throw IOException("Empty GitHub release response")
            }
            parseGitHubRelease(body, currentVersion)
        }
    }

    private fun cleanOldApks(keepFile: File?) {
        val keepPath = keepFile?.absolutePath
        updatesDir.listFiles()?.forEach { file ->
            if (file.absolutePath != keepPath) {
                runCatching { file.delete() }
            }
        }
    }

    data class ManifestParseResult(
        val validManifest: Boolean,
        val release: UpdateReleaseInfo?
    )

    companion object {
        const val MANIFEST_URL =
            "https://github.com/merteren97/AtrisStream/releases/latest/download/update-manifest.json"
        const val GITHUB_API_URL =
            "https://api.github.com/repos/merteren97/AtrisStream/releases/latest"
        const val APK_MIME_TYPE = "application/vnd.android.package-archive"
        private const val UPDATES_DIR_NAME = "updates"
        private const val PREFS_NAME = "atris_updates"
        private const val KEY_AUTO_CHECK = "auto_check_updates"
        private const val KEY_SKIPPED_VERSION = "skipped_version"

        private val json = Json {
            ignoreUnknownKeys = true
        }

        fun parseManifestResult(
            jsonString: String,
            currentVersion: String,
            currentVersionCode: Int
        ): ManifestParseResult {
            val manifest = runCatching {
                json.decodeFromString<UpdateManifest>(jsonString)
            }.getOrNull() ?: return ManifestParseResult(validManifest = false, release = null)

            val asset = manifest.assets.androidTv
                ?.takeIf { it.url.isNotBlank() }
                ?: return ManifestParseResult(validManifest = false, release = null)

            val candidateVersion = manifest.version.ifBlank {
                manifest.tag.removePrefix("v").removePrefix("V")
            }
            if (asset.versionCode != null && asset.versionCode < currentVersionCode) {
                return ManifestParseResult(validManifest = true, release = null)
            }
            val isNewerBySemVer = SemVer.isNewer(candidateVersion, currentVersion)
            val isNewerByCode = asset.versionCode != null &&
                asset.versionCode > currentVersionCode &&
                SemVer.parse(candidateVersion) == SemVer.parse(currentVersion)

            if (!isNewerBySemVer && !isNewerByCode) {
                return ManifestParseResult(validManifest = true, release = null)
            }

            return ManifestParseResult(
                validManifest = true,
                release = UpdateReleaseInfo(
                    version = candidateVersion,
                    tag = manifest.tag.ifBlank { "v$candidateVersion" },
                    releaseNotes = manifest.releaseNotes.orEmpty(),
                    releaseUrl = manifest.releaseUrl,
                    publishedAt = manifest.publishedAt,
                    downloadUrl = asset.url,
                    fileName = asset.fileName.ifBlank { "AtrisStream-AndroidTV-$candidateVersion.apk" },
                    sha256 = asset.sha256?.trim()?.lowercase()?.takeIf { it.isNotEmpty() },
                    sizeBytes = asset.size,
                    versionCode = asset.versionCode,
                    signingCertSha256 = asset.signingCertSha256?.trim()?.lowercase()?.takeIf { it.isNotEmpty() },
                    fromLan = false
                )
            )
        }

        fun parseManifest(
            jsonString: String,
            currentVersion: String,
            currentVersionCode: Int = 1
        ): UpdateReleaseInfo? =
            parseManifestResult(jsonString, currentVersion, currentVersionCode).release

        fun parseGitHubRelease(
            jsonString: String,
            currentVersion: String
        ): UpdateReleaseInfo? {
            val dto = runCatching {
                json.decodeFromString<GitHubReleaseDto>(jsonString)
            }.getOrNull() ?: return null

            if (dto.draft) return null

            val candidateVersion = dto.tagName.trim().removePrefix("v").removePrefix("V")
            if (!SemVer.isNewer(candidateVersion, currentVersion)) {
                return null
            }

            val apkAssets = dto.assets.filter {
                it.name.endsWith(".apk", ignoreCase = true) &&
                    it.browserDownloadUrl.isNotBlank() &&
                    !it.name.contains("androidmobile", ignoreCase = true) &&
                    !it.name.contains("android-mobile", ignoreCase = true) &&
                    !it.name.contains("android_mobile", ignoreCase = true)
            }
            val preferredAsset = apkAssets.firstOrNull {
                it.name.contains("androidtv", ignoreCase = true) ||
                    it.name.startsWith("AtrisStream-AndroidTV", ignoreCase = true)
            } ?: apkAssets.firstOrNull() ?: return null

            val assetSha256 = preferredAsset.digest
                ?.trim()
                ?.removePrefix("sha256:")
                ?.lowercase()
                ?.takeIf { it.isNotEmpty() }

            return UpdateReleaseInfo(
                version = candidateVersion,
                tag = dto.tagName.ifBlank { "v$candidateVersion" },
                releaseNotes = dto.body.orEmpty(),
                releaseUrl = dto.htmlUrl,
                publishedAt = dto.publishedAt,
                downloadUrl = preferredAsset.browserDownloadUrl,
                fileName = preferredAsset.name,
                sha256 = assetSha256,
                sizeBytes = preferredAsset.size.takeIf { it > 0L },
                versionCode = null,
                fromLan = false
            )
        }

        fun sha256Hex(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            FileInputStream(file).use { input ->
                val buffer = ByteArray(16 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    digest.update(buffer, 0, read)
                }
            }
            return digest.digest().toHexString()
        }

        fun sha256Hex(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).toHexString()

        fun isSha256Match(expected: String?, actual: String): Boolean {
            val cleanExpected = expected?.trim()?.lowercase()
            if (cleanExpected.isNullOrEmpty()) return true
            return cleanExpected == actual.trim().lowercase()
        }

        fun isRequiredSha256Match(expected: String?, actual: String): Boolean {
            val cleanExpected = expected?.trim()?.lowercase()
            if (cleanExpected.isNullOrEmpty()) return false
            return cleanExpected == actual.trim().lowercase()
        }

        fun validateDownloadUrl(rawUrl: String): Boolean {
            val url = rawUrl.trim().toHttpUrlOrNull() ?: return false
            if (!url.isHttps) return false
            val host = url.host.lowercase()
            return host == "github.com" ||
                host == "objects.githubusercontent.com" ||
                host == "release-assets.githubusercontent.com" ||
                host.endsWith(".githubusercontent.com")
        }

        fun validateRemoteReleaseForDownload(release: UpdateReleaseInfo): String? {
            if (release.downloadUrl.isBlank()) return "Missing APK download URL"
            if (!validateDownloadUrl(release.downloadUrl)) return "Untrusted APK download URL"
            if (release.sha256.isNullOrBlank()) return "Missing expected SHA-256 checksum"
            return null
        }

        fun sanitizeFileName(raw: String): String {
            val cleaned = raw.trim()
                .replace(Regex("[^A-Za-z0-9._-]"), "_")
                .take(120)
            return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") {
                "update.apk"
            } else {
                cleaned
            }
        }

        private fun ByteArray.toHexString(): String =
            joinToString(separator = "") { "%02x".format(it) }
    }
}
