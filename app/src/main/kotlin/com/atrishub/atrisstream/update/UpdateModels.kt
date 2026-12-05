package com.atrishub.atrisstream.update

import android.content.Intent
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.io.File

@Serializable
data class UpdateAsset(
    val fileName: String = "",
    val url: String = "",
    val sha256: String? = null,
    val size: Long? = null,
    val versionCode: Int? = null,
    val signingCertSha256: String? = null
)

@Serializable
data class UpdateAssets(
    val androidTv: UpdateAsset? = null
)

@Serializable
data class UpdateManifest(
    val schemaVersion: Int = 1,
    val version: String,
    val tag: String = "",
    val publishedAt: String? = null,
    val releaseNotes: String? = null,
    val releaseUrl: String? = null,
    val assets: UpdateAssets = UpdateAssets()
)

@Serializable
data class GitHubAssetDto(
    val name: String = "",
    @SerialName("browser_download_url")
    val browserDownloadUrl: String = "",
    val size: Long = 0L,
    @SerialName("content_type")
    val contentType: String? = null,
    val digest: String? = null
)

@Serializable
data class GitHubReleaseDto(
    @SerialName("tag_name")
    val tagName: String = "",
    val name: String? = null,
    val body: String? = null,
    @SerialName("html_url")
    val htmlUrl: String? = null,
    @SerialName("published_at")
    val publishedAt: String? = null,
    val prerelease: Boolean = false,
    val draft: Boolean = false,
    val assets: List<GitHubAssetDto> = emptyList()
)

data class UpdateReleaseInfo(
    val version: String,
    val tag: String,
    val releaseNotes: String,
    val releaseUrl: String?,
    val publishedAt: String?,
    val downloadUrl: String,
    val fileName: String,
    val sha256: String?,
    val sizeBytes: Long?,
    val versionCode: Int?,
    val signingCertSha256: String? = null,
    val fromLan: Boolean = false
)

sealed interface UpdateUiState {
    data object Idle : UpdateUiState
    data object Checking : UpdateUiState
    data class UpToDate(val currentVersion: String) : UpdateUiState
    data class Available(val release: UpdateReleaseInfo) : UpdateUiState
    data class Downloading(
        val release: UpdateReleaseInfo,
        val progress: Float,
        val downloadedBytes: Long,
        val totalBytes: Long
    ) : UpdateUiState
    data class Verifying(val release: UpdateReleaseInfo) : UpdateUiState
    data class ReadyToInstall(
        val apkFile: File,
        val release: UpdateReleaseInfo,
        val fromLan: Boolean = false
    ) : UpdateUiState
    data class PermissionRequired(
        val apkFile: File,
        val release: UpdateReleaseInfo
    ) : UpdateUiState
    data class Installing(val release: UpdateReleaseInfo) : UpdateUiState
    data class AwaitingUserConfirmation(
        val confirmIntent: Intent,
        val apkFile: File,
        val release: UpdateReleaseInfo
    ) : UpdateUiState
    data class SigningConflict(
        val apkFile: File,
        val release: UpdateReleaseInfo,
        val installedCertSha256: String?,
        val incomingCertSha256: String?,
        val reason: String? = null
    ) : UpdateUiState
    data object Installed : UpdateUiState
    data class Error(val message: String) : UpdateUiState
}
