package com.atrishub.atrisstream.update

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
import java.io.File
import java.security.MessageDigest

data class ApkMetadata(
    val packageName: String,
    val versionCode: Long,
    val versionName: String?,
    val signingCertSha256s: List<String>
)

data class InstalledPackageMetadata(
    val packageName: String,
    val versionCode: Long,
    val signingCertSha256s: List<String>
)

sealed interface ApkCompatibilityResult {
    data object Compatible : ApkCompatibilityResult
    data class InvalidApk(val reason: String) : ApkCompatibilityResult
    data class PackageMismatch(val expectedPackage: String, val actualPackage: String) : ApkCompatibilityResult
    data class DowngradeBlocked(val installedVersionCode: Long, val incomingVersionCode: Long) : ApkCompatibilityResult
    data class ExpectedCertMismatch(val expectedCertSha256: String, val incomingCertSha256s: List<String>) : ApkCompatibilityResult
    data class SigningConflict(
        val installedCertSha256s: List<String>,
        val incomingCertSha256s: List<String>
    ) : ApkCompatibilityResult
}

/**
 * Inspects downloaded or LAN-pushed APKs against the installed package metadata
 * (package ID, monotonic versionCode, and signing certificate SHA-256).
 */
object ApkPackageInspector {

    fun evaluateCompatibility(
        installed: InstalledPackageMetadata,
        incoming: ApkMetadata,
        expectedCertSha256: String?
    ): ApkCompatibilityResult {
        if (incoming.packageName != installed.packageName) {
            return ApkCompatibilityResult.PackageMismatch(
                expectedPackage = installed.packageName,
                actualPackage = incoming.packageName
            )
        }

        if (incoming.versionCode < installed.versionCode) {
            return ApkCompatibilityResult.DowngradeBlocked(
                installedVersionCode = installed.versionCode,
                incomingVersionCode = incoming.versionCode
            )
        }

        val incomingCerts = incoming.signingCertSha256s
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
            .distinct()
        if (incomingCerts.isEmpty()) {
            return ApkCompatibilityResult.InvalidApk("APK has no signing certificate")
        }

        val cleanExpected = expectedCertSha256?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        if (cleanExpected != null && cleanExpected !in incomingCerts) {
            return ApkCompatibilityResult.ExpectedCertMismatch(
                expectedCertSha256 = cleanExpected,
                incomingCertSha256s = incomingCerts
            )
        }

        val installedCerts = installed.signingCertSha256s
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
            .distinct()
        if (installedCerts.isNotEmpty() && installedCerts.none { it in incomingCerts }) {
            return ApkCompatibilityResult.SigningConflict(
                installedCertSha256s = installedCerts,
                incomingCertSha256s = incomingCerts
            )
        }

        return ApkCompatibilityResult.Compatible
    }

    fun inspectAndCompare(
        context: Context,
        apkFile: File,
        expectedCertSha256: String?
    ): ApkCompatibilityResult {
        val incoming = inspectApk(context, apkFile)
            ?: return ApkCompatibilityResult.InvalidApk("Unable to parse APK package archive")
        val installed = getInstalledPackageMetadata(context)
            ?: return ApkCompatibilityResult.InvalidApk("Unable to inspect installed package")
        return evaluateCompatibility(installed, incoming, expectedCertSha256)
    }

    fun inspectApk(context: Context, apkFile: File): ApkMetadata? {
        if (!apkFile.exists() || !apkFile.isFile) return null
        val pm = context.packageManager
        val info = runCatching {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(apkFile.absolutePath, signingPackageInfoFlags())
        }.getOrNull() ?: return null

        val packageName = info.packageName?.takeIf { it.isNotBlank() } ?: return null
        val certs = extractCertSha256s(info)
        return ApkMetadata(
            packageName = packageName,
            versionCode = PackageInfoCompat.getLongVersionCode(info),
            versionName = info.versionName,
            signingCertSha256s = certs
        )
    }

    fun getInstalledPackageMetadata(context: Context): InstalledPackageMetadata? {
        val pm = context.packageManager
        val info = runCatching {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(context.packageName, signingPackageInfoFlags())
        }.getOrNull() ?: return null

        return InstalledPackageMetadata(
            packageName = info.packageName,
            versionCode = PackageInfoCompat.getLongVersionCode(info),
            signingCertSha256s = extractCertSha256s(info)
        )
    }

    fun getInstalledSigningCertSha256(context: Context): String? =
        getInstalledPackageMetadata(context)?.signingCertSha256s?.firstOrNull()

    @Suppress("DEPRECATION")
    private fun signingPackageInfoFlags(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // Include GET_SIGNATURES alongside GET_SIGNING_CERTIFICATES for API 28-32 archive quirks.
            PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
        } else {
            PackageManager.GET_SIGNATURES
        }

    @Suppress("DEPRECATION")
    private fun extractCertSha256s(packageInfo: PackageInfo): List<String> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = packageInfo.signingInfo
            val modern = buildList {
                signingInfo?.apkContentsSigners?.let { addAll(it) }
                signingInfo?.signingCertificateHistory?.let { addAll(it) }
            }
            modern.ifEmpty { packageInfo.signatures?.toList().orEmpty() }
        } else {
            packageInfo.signatures?.toList().orEmpty()
        }

        return signatures.mapNotNull { sig ->
            runCatching {
                MessageDigest.getInstance("SHA-256")
                    .digest(sig.toByteArray())
                    .joinToString(separator = "") { "%02x".format(it) }
            }.getOrNull()
        }.distinct()
    }
}
