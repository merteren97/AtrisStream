package com.atrishub.atrisstream.core.database.repository

import androidx.room.withTransaction
import com.atrishub.atrisstream.core.database.AtrisDatabase
import com.atrishub.atrisstream.core.database.entity.AnimeScheduleCacheEntity
import com.atrishub.atrisstream.core.database.entity.CanonicalMediaEntity
import com.atrishub.atrisstream.core.database.entity.MediaSourceLinkEntity
import com.atrishub.atrisstream.core.database.entity.WatchProgressEntity
import com.atrishub.atrisstream.core.database.entity.WatchlistEntity
import com.atrishub.atrisstream.core.database.mapper.decodeCachedReleasedPairs
import com.atrishub.atrisstream.core.database.mapper.decodeExternalIds
import com.atrishub.atrisstream.core.database.mapper.encodeCachedReleasedPairs
import com.atrishub.atrisstream.core.database.mapper.encodeExternalIds
import com.atrishub.atrisstream.core.database.mapper.toEntity
import com.atrishub.atrisstream.core.database.mapper.toModel
import com.atrishub.atrisstream.core.model.CanonicalMedia
import com.atrishub.atrisstream.core.model.ExternalIds
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaSourceLink
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceRepository
import com.atrishub.atrisstream.core.model.SourceSwitchResult
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchProgressPolicy
import com.atrishub.atrisstream.core.model.WatchlistItem
import com.atrishub.atrisstream.core.model.WatchlistTrackingPolicy
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.util.UUID

/**
 * Facade repository exposing installed sources, watch history, and watchlist persistence
 * mapped cleanly to `:core:model` types.
 */
class AtrisRepository(
    private val database: AtrisDatabase
) {
    private val sourceDao = database.sourceDao()
    private val sourceRepositoryDao = database.sourceRepositoryDao()
    private val watchProgressDao = database.watchProgressDao()
    private val watchlistDao = database.watchlistDao()
    private val canonicalMediaDao = database.canonicalMediaDao()
    private val scheduleCacheDao = database.animeScheduleCacheDao()

    // --- Sources ---

    fun observeAllSources(): Flow<List<InstalledSource>> =
        sourceDao.observeAll().map { entities -> entities.map { it.toModel() } }

    fun observeAllSourcesMetadata(): Flow<List<InstalledSource>> =
        sourceDao.observeAllMetadata().map { entities -> entities.map { it.toModel() } }

    fun observeEnabledSources(): Flow<List<InstalledSource>> =
        sourceDao.observeEnabled().map { entities -> entities.map { it.toModel() } }

    suspend fun getSourceById(id: String): InstalledSource? =
        sourceDao.getById(id)?.toModel()

    suspend fun upsertSource(source: InstalledSource) {
        val effective = if (
            source.rawConfig.isNullOrBlank() &&
            !source.isBuiltIn &&
            source.driverType != com.atrishub.atrisstream.core.model.SourceDriverType.BUILTIN
        ) {
            val existing = sourceDao.getById(source.id)
            val existingRaw = existing?.rawConfig?.takeIf { it.isNotBlank() }
            if (existingRaw != null) {
                source.copy(
                    rawConfig = existingRaw,
                    sha256 = source.sha256?.takeIf { it.isNotBlank() } ?: existing.sha256
                )
            } else {
                source
            }
        } else {
            source
        }
        sourceDao.upsert(effective.toEntity())
    }

    suspend fun setSourceEnabled(id: String, enabled: Boolean) {
        sourceDao.setEnabled(id, enabled)
    }

    suspend fun deleteSource(id: String) {
        sourceDao.deleteById(id)
    }

    suspend fun deleteSourcesByRepoUrl(repoUrl: String) {
        sourceDao.deleteByRepoUrl(repoUrl)
    }

    suspend fun getAllSources(): List<InstalledSource> =
        sourceDao.getAll().map { it.toModel() }

    /**
     * Removes dead built-in source rows and idempotently remaps legacy built-in source IDs
     * in watchlist, watch_progress, and media_source_links to their new JS plugin IDs.
     */
    suspend fun migrateLegacyBuiltInSources(idMapping: Map<String, String>) {
        database.withTransaction {
            sourceDao.deleteAllBuiltIns()
            if (idMapping.isEmpty()) return@withTransaction

            for (row in watchlistDao.getAll()) {
                val newSourceId = idMapping[row.sourceId] ?: continue
                val newKeyId = WatchlistEntity.buildKeyId(newSourceId, row.mediaId)
                if (watchlistDao.getByKey(newKeyId) == null) {
                    watchlistDao.upsert(row.copy(keyId = newKeyId, sourceId = newSourceId))
                }
                watchlistDao.deleteByKey(row.keyId)
            }

            for (row in watchProgressDao.getAll()) {
                val newSourceId = idMapping[row.sourceId] ?: continue
                val newKeyId = WatchProgressEntity.buildKeyId(
                    newSourceId,
                    row.mediaId,
                    row.seasonNumber,
                    row.episodeNumber
                )
                val existingTarget = watchProgressDao.getByKeyId(newKeyId)
                if (existingTarget == null || row.updatedAt > existingTarget.updatedAt) {
                    watchProgressDao.upsert(
                        row.copy(
                            keyId = newKeyId,
                            sourceId = newSourceId,
                            isCompleted = row.isCompleted || (existingTarget?.isCompleted == true)
                        )
                    )
                }
                watchProgressDao.delete(row.keyId)
            }

            for (link in canonicalMediaDao.getAllLinks()) {
                val newSourceId = idMapping[link.sourceId] ?: continue
                if (canonicalMediaDao.getLink(newSourceId, link.mediaId) == null) {
                    canonicalMediaDao.upsertLink(link.copy(sourceId = newSourceId))
                }
                canonicalMediaDao.deleteLink(link.sourceId, link.mediaId)
            }
        }
    }

    // --- Source Repositories ---

    fun observeSourceRepositories(): Flow<List<SourceRepository>> =
        sourceRepositoryDao.observeAllMetadata().map { entities -> entities.map { it.toModel() } }

    fun observeSourceRepositoriesWithCache(): Flow<List<Pair<SourceRepository, String?>>> =
        sourceRepositoryDao.observeAll().map { entities ->
            entities.map { it.toModel() to it.cachedIndexJson }
        }

    suspend fun getSourceRepositories(): List<SourceRepository> =
        sourceRepositoryDao.getAll().map { it.toModel() }

    suspend fun getSourceRepositoriesWithCache(): List<Pair<SourceRepository, String?>> =
        sourceRepositoryDao.getAll().map { it.toModel() to it.cachedIndexJson }

    suspend fun getSourceRepositoryByUrl(url: String): Pair<SourceRepository, String?>? =
        sourceRepositoryDao.getByUrl(url)?.let { it.toModel() to it.cachedIndexJson }

    suspend fun upsertSourceRepository(repo: SourceRepository, cachedIndexJson: String? = null) {
        val existingCache = cachedIndexJson ?: sourceRepositoryDao.getByUrl(repo.url)?.cachedIndexJson
        sourceRepositoryDao.upsert(repo.toEntity(cachedIndexJson = existingCache))
    }

    suspend fun deleteSourceRepository(url: String): Boolean =
        sourceRepositoryDao.deleteByUrl(url) > 0

    // --- Watch Progress ---

    fun observeContinueWatching(limit: Int = 20): Flow<List<WatchProgress>> =
        watchProgressDao.observeContinueWatching(
            limit = limit * 2,
            minPositionMs = WatchProgressPolicy.MIN_RESUME_POSITION_MS
        ).map { entities ->
            entities.map { it.toModel() }
                .distinctBy { progress ->
                    progress.canonicalId?.takeIf { it.isNotBlank() }
                        ?: "${progress.sourceId}:${progress.mediaId}"
                }
                .take(limit)
        }

    suspend fun getAllWatchProgress(): List<WatchProgress> =
        watchProgressDao.getAll().map { it.toModel() }

    suspend fun getLatestProgressForMedia(sourceId: String, mediaId: String): WatchProgress? {
        val all = getAllProgressForMedia(sourceId, mediaId)
        return WatchProgressPolicy.resolveResumeOrHighestCompleted(all)
    }

    suspend fun getAllProgressForMedia(sourceId: String, mediaId: String): List<WatchProgress> {
        val direct = watchProgressDao.getAllProgressForMedia(sourceId, mediaId).map { it.toModel() }
        val canonicalId = canonicalMediaDao.getLink(sourceId, mediaId)?.canonicalId
            ?: direct.firstOrNull { !it.canonicalId.isNullOrBlank() }?.canonicalId
        if (canonicalId.isNullOrBlank()) {
            return direct
        }
        val byCanonical = watchProgressDao.getAllProgressForCanonical(canonicalId).map { it.toModel() }
        val linkedPairs = canonicalMediaDao.getLinksForCanonical(canonicalId)
            .filter { !(it.sourceId == sourceId && it.mediaId == mediaId) }
        val fromLinks = if (linkedPairs.isEmpty()) {
            emptyList()
        } else {
            val allowedPairs = linkedPairs.map { it.sourceId to it.mediaId }.toSet()
            val mediaIds = linkedPairs.map { it.mediaId }.distinct()
            watchProgressDao.getAllProgressForMediaIds(mediaIds)
                .asSequence()
                .filter { (it.sourceId to it.mediaId) in allowedPairs }
                .map { it.toModel() }
                .toList()
        }
        return mergeCanonicalProgress(direct + byCanonical + fromLinks, canonicalId)
    }

    private fun mergeCanonicalProgress(
        entries: List<WatchProgress>,
        canonicalId: String
    ): List<WatchProgress> {
        if (entries.isEmpty()) return emptyList()
        return entries
            .groupBy { (it.seasonNumber ?: -1) to (it.episodeNumber ?: -1) }
            .values
            .map { group ->
                val newest = group.maxByOrNull { it.updatedAt } ?: group.first()
                val anyCompleted = group.any { it.isCompleted }
                newest.copy(
                    isCompleted = anyCompleted,
                    canonicalId = canonicalId
                )
            }
            .sortedByDescending { it.updatedAt }
    }

    suspend fun markWatchProgressCompleted(
        sourceId: String,
        mediaId: String,
        seasonNumber: Int? = null,
        episodeNumber: Int? = null
    ) {
        val nowMs = System.currentTimeMillis()
        val keyId = WatchProgressEntity.buildKeyId(sourceId, mediaId, seasonNumber, episodeNumber)
        watchProgressDao.markCompleted(keyId, nowMs)
        val saved = watchlistDao.getByKey(sourceId, mediaId)
        if (saved != null) {
            val allProgress = watchProgressDao.getAllProgressForMedia(sourceId, mediaId).map { it.toModel() }
            val cachedPairs = decodeCachedReleasedPairs(saved.cachedReleasedEpisodesJson)
            val updated = WatchlistTrackingPolicy.onEpisodeMarkedCompletedWithEpisodes(
                item = saved.toModel(),
                season = seasonNumber,
                episode = episodeNumber,
                releasedCount = null,
                cachedReleased = cachedPairs,
                progressList = allProgress,
                nowMs = nowMs
            )
            watchlistDao.upsert(updated.toEntity(saved.cachedReleasedEpisodesJson))
        }
    }

    suspend fun setEpisodeCompleted(
        sourceId: String,
        mediaId: String,
        type: MediaType,
        title: String,
        posterUrl: String? = null,
        seasonNumber: Int? = null,
        episodeNumber: Int? = null,
        completed: Boolean,
        releasedCount: Int? = null
    ) {
        val nowMs = System.currentTimeMillis()
        val existing = watchProgressDao.getProgress(sourceId, mediaId, seasonNumber, episodeNumber)
        val resolvedCanonicalId = existing?.canonicalId
            ?: canonicalMediaDao.getLink(sourceId, mediaId)?.canonicalId
        val progress = if (existing != null) {
            existing.toModel().copy(
                title = title,
                posterUrl = posterUrl ?: existing.posterUrl,
                isCompleted = completed,
                updatedAt = nowMs,
                canonicalId = resolvedCanonicalId
            )
        } else {
            WatchProgress(
                mediaId = mediaId,
                sourceId = sourceId,
                type = type,
                title = title,
                posterUrl = posterUrl,
                seasonNumber = seasonNumber,
                episodeNumber = episodeNumber,
                positionMs = 0L,
                durationMs = 0L,
                updatedAt = nowMs,
                isCompleted = completed,
                canonicalId = resolvedCanonicalId
            )
        }
        watchProgressDao.upsert(progress.toEntity())

        val saved = watchlistDao.getByKey(sourceId, mediaId)
            ?: resolvedCanonicalId?.let { watchlistDao.getByCanonicalId(it) }
        if (saved != null) {
            val allProgress = getAllProgressForMedia(sourceId, mediaId)
            val cachedPairs = decodeCachedReleasedPairs(saved.cachedReleasedEpisodesJson)
            val updated = if (completed) {
                WatchlistTrackingPolicy.onEpisodeMarkedCompletedWithEpisodes(
                    item = saved.toModel(),
                    season = seasonNumber,
                    episode = episodeNumber,
                    releasedCount = releasedCount,
                    cachedReleased = cachedPairs,
                    progressList = allProgress,
                    nowMs = nowMs
                )
            } else {
                WatchlistTrackingPolicy.onEpisodeUnmarkedWithEpisodes(
                    item = saved.toModel(),
                    remainingProgress = allProgress,
                    cachedReleased = cachedPairs,
                    nowMs = nowMs
                )
            }
            watchlistDao.upsert(updated.toEntity(saved.cachedReleasedEpisodesJson))
        }
    }

    suspend fun getWatchProgress(
        sourceId: String,
        mediaId: String,
        seasonNumber: Int? = null,
        episodeNumber: Int? = null
    ): WatchProgress? =
        watchProgressDao.getProgress(sourceId, mediaId, seasonNumber, episodeNumber)?.toModel()

    suspend fun upsertWatchProgress(progress: WatchProgress) {
        val resolvedCanonicalId = progress.canonicalId
            ?: canonicalMediaDao.getLink(progress.sourceId, progress.mediaId)?.canonicalId
        val enriched = if (resolvedCanonicalId != null && progress.canonicalId == null) {
            progress.copy(canonicalId = resolvedCanonicalId)
        } else {
            progress
        }
        watchProgressDao.upsert(enriched.toEntity())
        if (enriched.isCompleted) {
            val saved = watchlistDao.getByKey(enriched.sourceId, enriched.mediaId)
                ?: resolvedCanonicalId?.let { watchlistDao.getByCanonicalId(it) }
            if (saved != null) {
                val allProgress = getAllProgressForMedia(enriched.sourceId, enriched.mediaId)
                val cachedPairs = decodeCachedReleasedPairs(saved.cachedReleasedEpisodesJson)
                val updated = WatchlistTrackingPolicy.onEpisodeMarkedCompletedWithEpisodes(
                    item = saved.toModel(),
                    season = enriched.seasonNumber,
                    episode = enriched.episodeNumber,
                    releasedCount = null,
                    cachedReleased = cachedPairs,
                    progressList = allProgress,
                    nowMs = maxOf(enriched.updatedAt, System.currentTimeMillis())
                )
                watchlistDao.upsert(updated.toEntity(saved.cachedReleasedEpisodesJson))
            }
        }
    }

    suspend fun deleteWatchProgress(
        sourceId: String,
        mediaId: String,
        seasonNumber: Int? = null,
        episodeNumber: Int? = null
    ) {
        val keyId = WatchProgressEntity.buildKeyId(sourceId, mediaId, seasonNumber, episodeNumber)
        watchProgressDao.delete(keyId)
    }

    suspend fun removeFromContinueWatching(sourceId: String, mediaId: String) {
        val canonicalId = canonicalMediaDao.getLink(sourceId, mediaId)?.canonicalId?.takeIf { it.isNotBlank() }
            ?: watchProgressDao.getAllProgressForMedia(sourceId, mediaId)
                .firstOrNull { !it.canonicalId.isNullOrBlank() }
                ?.canonicalId
        watchProgressDao.deleteInProgressForMedia(sourceId, mediaId, canonicalId)
    }

    // --- Watchlist ---

    fun observeWatchlist(): Flow<List<WatchlistItem>> =
        watchlistDao.observeAll().map { entities -> entities.map { it.toModel() } }

    fun observeIsSaved(sourceId: String, mediaId: String): Flow<Boolean> =
        watchlistDao.observeIsSaved(sourceId, mediaId)

    suspend fun getWatchlistItem(sourceId: String, mediaId: String): WatchlistItem? =
        watchlistDao.getByKey(sourceId, mediaId)?.toModel()

    suspend fun getAllWatchlistItems(): List<WatchlistItem> =
        watchlistDao.getAll().map { it.toModel() }

    suspend fun upsertWatchlistItem(item: WatchlistItem) {
        database.withTransaction {
            val targetKey = WatchlistEntity.buildKeyId(item.sourceId, item.mediaId)
            val existingDirect = watchlistDao.getByKey(targetKey)
            val resolvedCanonicalId = item.canonicalId?.trim()?.takeIf { it.isNotEmpty() }
                ?: existingDirect?.canonicalId?.trim()?.takeIf { it.isNotEmpty() }
                ?: canonicalMediaDao.getLink(item.sourceId, item.mediaId)?.canonicalId?.trim()?.takeIf { it.isNotEmpty() }

            val otherCanonicalRows = if (resolvedCanonicalId != null) {
                watchlistDao.getAllByCanonicalId(resolvedCanonicalId).filter { it.keyId != targetKey }
            } else {
                emptyList()
            }

            if (item.sourceId == PENDING_SCHEDULE_SOURCE_ID) {
                val existingReal = otherCanonicalRows.firstOrNull { it.sourceId != PENDING_SCHEDULE_SOURCE_ID }
                if (existingReal != null) {
                    val realModel = existingReal.toModel()
                    val enriched = realModel.copy(
                        canonicalId = resolvedCanonicalId ?: realModel.canonicalId,
                        externalIds = mergeExternalIds(realModel.externalIds, item.externalIds),
                        nextAiringAt = item.nextAiringAt ?: realModel.nextAiringAt,
                        nextAiringEpisode = item.nextAiringEpisode ?: realModel.nextAiringEpisode
                    )
                    for (dup in otherCanonicalRows) {
                        if (dup.keyId != existingReal.keyId) {
                            watchlistDao.deleteByKey(dup.keyId)
                        }
                    }
                    if (existingDirect != null) {
                        watchlistDao.deleteByKey(existingDirect.keyId)
                    }
                    watchlistDao.upsert(enriched.toEntity(existingReal.cachedReleasedEpisodesJson))
                    return@withTransaction
                }
            }

            val donorEntity = existingDirect
                ?: otherCanonicalRows.firstOrNull { it.sourceId != PENDING_SCHEDULE_SOURCE_ID }
                ?: otherCanonicalRows.firstOrNull()
            val donor = donorEntity?.toModel()

            val allPositiveAddedAt = buildList {
                if (item.addedAt > 0L) add(item.addedAt)
                existingDirect?.addedAt?.takeIf { it > 0L }?.let { add(it) }
                otherCanonicalRows.forEach { row ->
                    if (row.addedAt > 0L) add(row.addedAt)
                }
            }
            val mergedAddedAt = allPositiveAddedAt.minOrNull() ?: item.addedAt

            val mergedItem = if (donor != null && otherCanonicalRows.isNotEmpty()) {
                val preserveTrackingFromDonor = item.lastWatchedEpisode == null && donor.lastWatchedEpisode != null
                item.copy(
                    addedAt = mergedAddedAt,
                    canonicalId = resolvedCanonicalId ?: donor.canonicalId,
                    externalIds = mergeExternalIds(donor.externalIds, item.externalIds),
                    posterUrl = item.posterUrl ?: donor.posterUrl,
                    year = item.year ?: donor.year,
                    rating = item.rating ?: donor.rating,
                    lastWatchedSeason = if (preserveTrackingFromDonor) donor.lastWatchedSeason else (item.lastWatchedSeason ?: donor.lastWatchedSeason),
                    lastWatchedEpisode = if (preserveTrackingFromDonor) donor.lastWatchedEpisode else (item.lastWatchedEpisode ?: donor.lastWatchedEpisode),
                    knownEpisodeCount = maxOf(item.knownEpisodeCount, donor.knownEpisodeCount),
                    latestAvailableSeason = item.latestAvailableSeason ?: donor.latestAvailableSeason,
                    latestAvailableEpisode = item.latestAvailableEpisode ?: donor.latestAvailableEpisode,
                    latestEpisodeCount = maxOf(item.latestEpisodeCount, donor.latestEpisodeCount),
                    hasNewEpisode = item.hasNewEpisode || (preserveTrackingFromDonor && donor.hasNewEpisode),
                    unwatchedAheadCount = if (preserveTrackingFromDonor) maxOf(item.unwatchedAheadCount, donor.unwatchedAheadCount) else item.unwatchedAheadCount,
                    lastCheckedAt = maxOf(item.lastCheckedAt, donor.lastCheckedAt),
                    nextAiringAt = item.nextAiringAt ?: donor.nextAiringAt,
                    nextAiringEpisode = item.nextAiringEpisode ?: donor.nextAiringEpisode
                )
            } else if (resolvedCanonicalId != null && item.canonicalId != resolvedCanonicalId) {
                item.copy(canonicalId = resolvedCanonicalId)
            } else {
                item
            }

            for (dup in otherCanonicalRows) {
                watchlistDao.deleteByKey(dup.keyId)
            }
            watchlistDao.upsert(mergedItem.toEntity(existingDirect?.cachedReleasedEpisodesJson))
        }
    }

    suspend fun saveWatchlistCachedEpisodes(sourceId: String, mediaId: String, pairs: List<Pair<Int, Int>>) {
        val keyId = WatchlistEntity.buildKeyId(sourceId, mediaId)
        watchlistDao.updateCachedReleasedEpisodes(keyId, encodeCachedReleasedPairs(pairs))
    }

    suspend fun getWatchlistCachedEpisodes(sourceId: String, mediaId: String): List<Pair<Int, Int>>? {
        val existing = watchlistDao.getByKey(sourceId, mediaId) ?: return null
        return decodeCachedReleasedPairs(existing.cachedReleasedEpisodesJson)
    }

    suspend fun removeFromWatchlist(sourceId: String, mediaId: String) {
        watchlistDao.delete(sourceId, mediaId)
    }

    /**
     * Non-destructively updates airing schedule fields (`nextAiringAt`, `nextAiringEpisode`)
     * and backfills missing `externalIds` without overwriting existing tracking or metadata.
     */
    suspend fun updateWatchlistNextAiring(
        sourceId: String,
        mediaId: String,
        nextAiringAt: Long?,
        nextAiringEpisode: Int?,
        externalIds: ExternalIds? = null,
        nowMs: Long = System.currentTimeMillis(),
        clearPastAiring: Boolean = false
    ): Boolean {
        val keyId = WatchlistEntity.buildKeyId(sourceId, mediaId)
        val existing = watchlistDao.getByKey(keyId) ?: return false

        val existingExt = decodeExternalIds(existing.externalIdsJson)
        val mergedExt = fillMissingExternalIds(existingExt, externalIds)
        val mergedExtJson = mergedExt?.let(::encodeExternalIds)

        val resolvedAiringAt: Long?
        val resolvedAiringEp: Int?
        if (nextAiringAt != null) {
            resolvedAiringAt = nextAiringAt
            resolvedAiringEp = nextAiringEpisode ?: existing.nextAiringEpisode
        } else if (clearPastAiring && existing.nextAiringAt != null && existing.nextAiringAt <= nowMs) {
            resolvedAiringAt = null
            resolvedAiringEp = null
        } else {
            resolvedAiringAt = existing.nextAiringAt
            resolvedAiringEp = existing.nextAiringEpisode
        }

        val changed = resolvedAiringAt != existing.nextAiringAt ||
            resolvedAiringEp != existing.nextAiringEpisode ||
            mergedExtJson != existing.externalIdsJson
        if (!changed) return false

        watchlistDao.updateNextAiringAndExternalIds(
            keyId = keyId,
            nextAiringAt = resolvedAiringAt,
            nextAiringEpisode = resolvedAiringEp,
            externalIdsJson = mergedExtJson
        )
        return true
    }

    // --- Canonical Media & Source Switching ---

    suspend fun getAllCanonicalMedia(): List<CanonicalMedia> =
        canonicalMediaDao.getAllCanonicalMedia().map { it.toModel() }

    suspend fun upsertCanonicalMedia(media: CanonicalMedia) {
        canonicalMediaDao.upsertCanonicalMedia(media.toEntity())
    }

    suspend fun getAllMediaSourceLinks(): List<MediaSourceLink> =
        canonicalMediaDao.getAllLinks().map { it.toModel() }

    suspend fun upsertMediaSourceLink(link: MediaSourceLink) {
        canonicalMediaDao.upsertLink(link.toEntity())
    }

    suspend fun findCanonicalId(sourceId: String, mediaId: String): String? =
        canonicalMediaDao.getLink(sourceId, mediaId)?.canonicalId

    suspend fun switchMediaSource(
        oldSourceId: String,
        oldMediaId: String,
        newSourceId: String,
        newMediaId: String,
        mediaType: MediaType,
        title: String,
        altTitles: List<String> = emptyList(),
        posterUrl: String? = null,
        year: Int? = null,
        externalIds: ExternalIds? = null
    ): SourceSwitchResult = database.withTransaction {
        val nowMs = System.currentTimeMillis()
        val oldLink = canonicalMediaDao.getLink(oldSourceId, oldMediaId)
        val newLink = canonicalMediaDao.getLink(newSourceId, newMediaId)

        val canonicalId = when {
            oldLink != null && newLink != null && oldLink.canonicalId != newLink.canonicalId -> {
                val keepId = oldLink.canonicalId
                val dropId = newLink.canonicalId
                canonicalMediaDao.reassignLinks(dropId, keepId)
                watchProgressDao.reassignCanonicalId(dropId, keepId)
                watchlistDao.reassignCanonicalId(dropId, keepId)
                canonicalMediaDao.deleteCanonicalById(dropId)
                keepId
            }
            oldLink != null -> oldLink.canonicalId
            newLink != null -> newLink.canonicalId
            else -> "canon_${UUID.randomUUID()}"
        }

        val existingCanonical = canonicalMediaDao.getCanonicalById(canonicalId)?.toModel()
        val mergedAltTitles = ((existingCanonical?.altTitles.orEmpty()) + altTitles + title)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()
        val mergedExternalIds = mergeExternalIds(existingCanonical?.externalIds, externalIds)

        canonicalMediaDao.upsertCanonicalMedia(
            CanonicalMedia(
                canonicalId = canonicalId,
                type = mediaType,
                title = title.ifBlank { existingCanonical?.title ?: newMediaId },
                altTitles = mergedAltTitles,
                posterUrl = posterUrl ?: existingCanonical?.posterUrl,
                year = year ?: existingCanonical?.year,
                externalIds = mergedExternalIds,
                createdAt = existingCanonical?.createdAt?.takeIf { it > 0L } ?: nowMs,
                updatedAt = nowMs
            ).toEntity()
        )

        canonicalMediaDao.upsertLink(
            MediaSourceLinkEntity(
                sourceId = oldSourceId,
                mediaId = oldMediaId,
                canonicalId = canonicalId,
                type = mediaType.name,
                title = title,
                linkedAt = oldLink?.linkedAt?.takeIf { it > 0L } ?: nowMs
            )
        )
        canonicalMediaDao.upsertLink(
            MediaSourceLinkEntity(
                sourceId = newSourceId,
                mediaId = newMediaId,
                canonicalId = canonicalId,
                type = mediaType.name,
                title = title,
                linkedAt = nowMs
            )
        )

        watchProgressDao.backfillCanonicalId(oldSourceId, oldMediaId, canonicalId)
        watchProgressDao.backfillCanonicalId(newSourceId, newMediaId, canonicalId)

        val oldWatchlist = watchlistDao.getByKey(oldSourceId, oldMediaId)
        val newWatchlist = watchlistDao.getByKey(newSourceId, newMediaId)
        val canonicalWatchlist = watchlistDao.getAllByCanonicalId(canonicalId)
        val existingWatchlist = oldWatchlist ?: newWatchlist ?: canonicalWatchlist.firstOrNull()
        var watchlistUpdated = false
        if (existingWatchlist != null) {
            val baseModel = existingWatchlist.toModel()
            val updatedItem = baseModel.copy(
                sourceId = newSourceId,
                mediaId = newMediaId,
                title = title.ifBlank { baseModel.title },
                posterUrl = posterUrl ?: baseModel.posterUrl,
                year = year ?: baseModel.year,
                canonicalId = canonicalId,
                externalIds = mergeExternalIds(baseModel.externalIds, mergedExternalIds),
                lastCheckedAt = 0L
            )
            // Remove duplicates under old key or same canonicalId
            for (dup in canonicalWatchlist) {
                if (dup.keyId != WatchlistEntity.buildKeyId(newSourceId, newMediaId)) {
                    watchlistDao.deleteByKey(dup.keyId)
                }
            }
            if (oldWatchlist != null && oldWatchlist.keyId != WatchlistEntity.buildKeyId(newSourceId, newMediaId)) {
                watchlistDao.deleteByKey(oldWatchlist.keyId)
            }
            watchlistDao.upsert(updatedItem.toEntity(cachedReleasedEpisodesJson = null))
            watchlistUpdated = true
        }

        val mergedProgress = mergeCanonicalProgress(
            watchProgressDao.getAllProgressForCanonical(canonicalId).map { it.toModel() },
            canonicalId
        )

        SourceSwitchResult(
            canonicalId = canonicalId,
            oldSourceId = oldSourceId,
            oldMediaId = oldMediaId,
            newSourceId = newSourceId,
            newMediaId = newMediaId,
            preservedEpisodeCount = mergedProgress.size,
            watchlistUpdated = watchlistUpdated
        )
    }

    private fun fillMissingExternalIds(existing: ExternalIds?, incoming: ExternalIds?): ExternalIds? {
        if (existing == null) return incoming
        if (incoming == null) return existing
        return ExternalIds(
            anilistId = existing.anilistId ?: incoming.anilistId,
            malId = existing.malId ?: incoming.malId,
            tmdbId = existing.tmdbId ?: incoming.tmdbId,
            imdbId = existing.imdbId ?: incoming.imdbId,
            livechartId = existing.livechartId ?: incoming.livechartId
        )
    }

    private fun mergeExternalIds(a: ExternalIds?, b: ExternalIds?): ExternalIds? {
        if (a == null) return b
        if (b == null) return a
        return ExternalIds(
            anilistId = b.anilistId ?: a.anilistId,
            malId = b.malId ?: a.malId,
            tmdbId = b.tmdbId ?: a.tmdbId,
            imdbId = b.imdbId ?: a.imdbId,
            livechartId = b.livechartId ?: a.livechartId
        )
    }

    // --- Anime Schedule Cache ---

    suspend fun getScheduleCache(cacheKey: String): AnimeScheduleCacheEntity? =
        scheduleCacheDao.getByKey(cacheKey)

    suspend fun saveScheduleCache(
        cacheKey: String,
        payloadJson: String,
        provider: String,
        fetchedAt: Long,
        expiresAt: Long
    ) {
        scheduleCacheDao.upsert(
            AnimeScheduleCacheEntity(
                cacheKey = cacheKey,
                payloadJson = payloadJson,
                provider = provider,
                fetchedAt = fetchedAt,
                expiresAt = expiresAt
            )
        )
    }

    suspend fun <R> runInTransaction(block: suspend () -> R): R =
        database.withTransaction(block)

    companion object {
        private const val PENDING_SCHEDULE_SOURCE_ID = "schedule_pending"
    }
}
