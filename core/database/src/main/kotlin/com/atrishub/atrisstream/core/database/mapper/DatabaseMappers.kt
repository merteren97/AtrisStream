package com.atrishub.atrisstream.core.database.mapper

import com.atrishub.atrisstream.core.database.dao.InstalledSourceMetadata
import com.atrishub.atrisstream.core.database.dao.SourceRepositoryMetadata
import com.atrishub.atrisstream.core.database.entity.CanonicalMediaEntity
import com.atrishub.atrisstream.core.database.entity.InstalledSourceEntity
import com.atrishub.atrisstream.core.database.entity.MediaSourceLinkEntity
import com.atrishub.atrisstream.core.database.entity.SourceRepositoryEntity
import com.atrishub.atrisstream.core.database.entity.WatchProgressEntity
import com.atrishub.atrisstream.core.database.entity.WatchlistEntity
import com.atrishub.atrisstream.core.model.CanonicalMedia
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaSourceLink
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceDriverType
import com.atrishub.atrisstream.core.model.SourceRepository
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchlistItem
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private val mapperJson = Json { ignoreUnknownKeys = true }

fun InstalledSourceEntity.toModel(): InstalledSource = InstalledSource(
    id = id,
    name = name,
    version = version,
    baseUrl = baseUrl,
    manifestUrl = manifestUrl,
    driverType = runCatching { SourceDriverType.valueOf(driverType) }
        .getOrDefault(SourceDriverType.JSON_MANIFEST),
    enabled = enabled,
    isBuiltIn = isBuiltIn,
    supportedTypes = runCatching { mapperJson.decodeFromString<List<MediaType>>(supportedTypesJson) }
        .getOrDefault(listOf(MediaType.MOVIE, MediaType.TV)),
    languages = runCatching { mapperJson.decodeFromString<List<String>>(languagesJson) }
        .getOrDefault(listOf("en")),
    rawConfig = rawConfig,
    addedAt = addedAt,
    repoUrl = repoUrl,
    sha256 = sha256,
    status = status,
    playbackMode = playbackMode
)

fun InstalledSourceMetadata.toModel(): InstalledSource = InstalledSource(
    id = id,
    name = name,
    version = version,
    baseUrl = baseUrl,
    manifestUrl = manifestUrl,
    driverType = runCatching { SourceDriverType.valueOf(driverType) }
        .getOrDefault(SourceDriverType.JSON_MANIFEST),
    enabled = enabled,
    isBuiltIn = isBuiltIn,
    supportedTypes = runCatching { mapperJson.decodeFromString<List<MediaType>>(supportedTypesJson) }
        .getOrDefault(listOf(MediaType.MOVIE, MediaType.TV)),
    languages = runCatching { mapperJson.decodeFromString<List<String>>(languagesJson) }
        .getOrDefault(listOf("en")),
    rawConfig = null,
    addedAt = addedAt,
    repoUrl = repoUrl,
    sha256 = sha256,
    status = status,
    playbackMode = playbackMode
)

fun SourceRepositoryMetadata.toModel(): SourceRepository = SourceRepository(
    url = url,
    name = name,
    description = description,
    homepage = homepage,
    version = version,
    addedAt = addedAt,
    lastSyncedAt = lastSyncedAt,
    lastError = lastError
)

fun InstalledSource.toEntity(): InstalledSourceEntity = InstalledSourceEntity(
    id = id,
    name = name,
    version = version,
    baseUrl = baseUrl,
    manifestUrl = manifestUrl,
    driverType = driverType.name,
    enabled = enabled,
    isBuiltIn = isBuiltIn,
    supportedTypesJson = mapperJson.encodeToString(supportedTypes),
    languagesJson = mapperJson.encodeToString(languages),
    rawConfig = rawConfig,
    addedAt = addedAt,
    repoUrl = repoUrl,
    sha256 = sha256,
    status = status,
    playbackMode = playbackMode
)

fun SourceRepositoryEntity.toModel(): SourceRepository = SourceRepository(
    url = url,
    name = name,
    description = description,
    homepage = homepage,
    version = version,
    addedAt = addedAt,
    lastSyncedAt = lastSyncedAt,
    lastError = lastError
)

fun SourceRepository.toEntity(cachedIndexJson: String? = null): SourceRepositoryEntity = SourceRepositoryEntity(
    url = url,
    name = name,
    description = description,
    homepage = homepage,
    version = version,
    cachedIndexJson = cachedIndexJson,
    addedAt = addedAt,
    lastSyncedAt = lastSyncedAt,
    lastError = lastError
)

fun WatchProgressEntity.toModel(): WatchProgress = WatchProgress(
    mediaId = mediaId,
    sourceId = sourceId,
    type = runCatching { MediaType.valueOf(type) }.getOrDefault(MediaType.MOVIE),
    title = title,
    posterUrl = posterUrl,
    seasonNumber = seasonNumber,
    episodeNumber = episodeNumber,
    positionMs = positionMs,
    durationMs = durationMs,
    updatedAt = updatedAt,
    isCompleted = isCompleted,
    canonicalId = canonicalId
)

fun WatchProgress.toEntity(): WatchProgressEntity = WatchProgressEntity(
    keyId = WatchProgressEntity.buildKeyId(
        sourceId = sourceId,
        mediaId = mediaId,
        seasonNumber = seasonNumber,
        episodeNumber = episodeNumber
    ),
    sourceId = sourceId,
    mediaId = mediaId,
    type = type.name,
    title = title,
    posterUrl = posterUrl,
    seasonNumber = seasonNumber,
    episodeNumber = episodeNumber,
    positionMs = positionMs,
    durationMs = durationMs,
    updatedAt = updatedAt,
    isCompleted = isCompleted,
    canonicalId = canonicalId
)

fun WatchlistEntity.toModel(): WatchlistItem = WatchlistItem(
    mediaId = mediaId,
    sourceId = sourceId,
    type = runCatching { MediaType.valueOf(type) }.getOrDefault(MediaType.MOVIE),
    title = title,
    posterUrl = posterUrl,
    year = year,
    rating = rating,
    addedAt = addedAt,
    lastWatchedSeason = lastWatchedSeason,
    lastWatchedEpisode = lastWatchedEpisode,
    knownEpisodeCount = knownEpisodeCount,
    latestAvailableSeason = latestAvailableSeason,
    latestAvailableEpisode = latestAvailableEpisode,
    latestEpisodeCount = latestEpisodeCount,
    hasNewEpisode = hasNewEpisode,
    unwatchedAheadCount = unwatchedAheadCount,
    lastCheckedAt = lastCheckedAt,
    canonicalId = canonicalId,
    externalIds = decodeExternalIds(externalIdsJson),
    nextAiringAt = nextAiringAt,
    nextAiringEpisode = nextAiringEpisode
)

fun WatchlistItem.toEntity(cachedReleasedEpisodesJson: String? = null): WatchlistEntity = WatchlistEntity(
    keyId = WatchlistEntity.buildKeyId(sourceId = sourceId, mediaId = mediaId),
    sourceId = sourceId,
    mediaId = mediaId,
    type = type.name,
    title = title,
    posterUrl = posterUrl,
    year = year,
    rating = rating,
    addedAt = addedAt,
    lastWatchedSeason = lastWatchedSeason,
    lastWatchedEpisode = lastWatchedEpisode,
    knownEpisodeCount = knownEpisodeCount,
    latestAvailableSeason = latestAvailableSeason,
    latestAvailableEpisode = latestAvailableEpisode,
    latestEpisodeCount = latestEpisodeCount,
    hasNewEpisode = hasNewEpisode,
    unwatchedAheadCount = unwatchedAheadCount,
    lastCheckedAt = lastCheckedAt,
    cachedReleasedEpisodesJson = cachedReleasedEpisodesJson,
    canonicalId = canonicalId,
    externalIdsJson = encodeExternalIds(externalIds),
    nextAiringAt = nextAiringAt,
    nextAiringEpisode = nextAiringEpisode
)

fun CanonicalMediaEntity.toModel(): CanonicalMedia = CanonicalMedia(
    canonicalId = canonicalId,
    type = runCatching { MediaType.valueOf(type) }.getOrDefault(MediaType.ANIME),
    title = title,
    altTitles = runCatching { mapperJson.decodeFromString<List<String>>(altTitlesJson) }.getOrDefault(emptyList()),
    posterUrl = posterUrl,
    year = year,
    externalIds = decodeExternalIds(externalIdsJson),
    createdAt = createdAt,
    updatedAt = updatedAt
)

fun CanonicalMedia.toEntity(): CanonicalMediaEntity = CanonicalMediaEntity(
    canonicalId = canonicalId,
    type = type.name,
    title = title,
    altTitlesJson = mapperJson.encodeToString(altTitles),
    posterUrl = posterUrl,
    year = year,
    externalIdsJson = encodeExternalIds(externalIds),
    createdAt = createdAt,
    updatedAt = updatedAt
)

fun MediaSourceLinkEntity.toModel(): MediaSourceLink = MediaSourceLink(
    sourceId = sourceId,
    mediaId = mediaId,
    canonicalId = canonicalId,
    type = runCatching { MediaType.valueOf(type) }.getOrDefault(MediaType.ANIME),
    title = title,
    linkedAt = linkedAt
)

fun MediaSourceLink.toEntity(): MediaSourceLinkEntity = MediaSourceLinkEntity(
    sourceId = sourceId,
    mediaId = mediaId,
    canonicalId = canonicalId,
    type = type.name,
    title = title,
    linkedAt = linkedAt
)

fun encodeExternalIds(externalIds: ExternalIds?): String? =
    externalIds?.let { mapperJson.encodeToString(it) }

fun decodeExternalIds(jsonStr: String?): ExternalIds? {
    if (jsonStr.isNullOrBlank()) return null
    return runCatching { mapperJson.decodeFromString<ExternalIds>(jsonStr) }.getOrNull()
}

fun encodeCachedReleasedPairs(pairs: List<Pair<Int, Int>>): String =
    mapperJson.encodeToString(pairs.map { listOf(it.first, it.second) })

fun decodeCachedReleasedPairs(jsonStr: String?): List<Pair<Int, Int>>? {
    if (jsonStr.isNullOrBlank()) return null
    return runCatching {
        mapperJson.decodeFromString<List<List<Int>>>(jsonStr)
            .mapNotNull { entry ->
                if (entry.size >= 2) entry[0] to entry[1] else null
            }
    }.getOrNull()
}
