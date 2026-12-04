package com.atrishub.atrisstream.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * Execution driver backing a [MediaProvider] source.
 */
@Serializable
enum class SourceDriverType {
    BUILTIN,
    JSON_MANIFEST,
    JS_PLUGIN
}

/**
 * Public metadata describing a source provider.
 */
@Serializable
data class ProviderManifest(
    val id: String,
    val name: String,
    val version: String,
    val baseUrl: String,
    val supportedTypes: List<MediaType> = listOf(MediaType.MOVIE, MediaType.TV),
    val languages: List<String> = listOf("en")
)

/**
 * Persisted source configuration managed in the Resources / Kaynaklar screen.
 */
@Serializable
data class InstalledSource(
    val id: String,
    val name: String,
    val version: String,
    val baseUrl: String,
    val manifestUrl: String? = null,
    val driverType: SourceDriverType,
    val enabled: Boolean = true,
    val isBuiltIn: Boolean = false,
    val supportedTypes: List<MediaType> = listOf(MediaType.MOVIE, MediaType.TV),
    val languages: List<String> = listOf("en"),
    val rawConfig: String? = null,
    val addedAt: Long = 0L,
    val repoUrl: String? = null,
    val sha256: String? = null,
    val status: String? = null,
    val playbackMode: String? = null
)

@Serializable
data class SourceRepository(
    val url: String,
    val name: String,
    val description: String? = null,
    val homepage: String? = null,
    val version: String? = null,
    val addedAt: Long = 0L,
    val lastSyncedAt: Long = 0L,
    val lastError: String? = null
)

@Serializable
enum class RepoSourceInstallState {
    @SerialName("notInstalled")
    NOT_INSTALLED,
    @SerialName("installed")
    INSTALLED,
    @SerialName("updateAvailable")
    UPDATE_AVAILABLE
}

@Serializable
data class RepoCatalogSource(
    val id: String,
    val name: String,
    val description: String? = null,
    val version: String,
    val driverType: SourceDriverType,
    val manifestUrl: String,
    val iconUrl: String? = null,
    val supportedTypes: List<MediaType> = emptyList(),
    val languages: List<String> = emptyList(),
    val status: String? = null,
    val playbackMode: String? = null,
    val minAppVersion: String? = null,
    val sha256: String? = null,
    val installState: RepoSourceInstallState,
    val installedVersion: String? = null,
    val enabled: Boolean? = null
)

@Serializable
data class SourceRepositoryView(
    val repository: SourceRepository,
    val sources: List<RepoCatalogSource>,
    val updateCount: Int
)
