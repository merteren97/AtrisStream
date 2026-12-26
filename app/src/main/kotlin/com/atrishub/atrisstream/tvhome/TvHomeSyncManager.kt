package com.atrishub.atrisstream.tvhome

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import androidx.tvprovider.media.tv.Channel
import androidx.tvprovider.media.tv.ChannelLogoUtils
import androidx.tvprovider.media.tv.PreviewProgram
import androidx.tvprovider.media.tv.TvContractCompat
import androidx.tvprovider.media.tv.WatchNextProgram
import com.atrishub.atrisstream.R
import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.WatchProgress
import com.atrishub.atrisstream.core.model.WatchlistItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Synchronizes AtrisStream's Continue Watching & Watchlist to:
 * 1. Android TV / Google TV "Watch Next" ("İzlemeye devam edin") via [TvContractCompat.WatchNextPrograms].
 * 2. Classic Android TV / custom launcher Home Screen Channel ("AtrisStream — Watchlist") via [TvContractCompat.Channels] & [TvContractCompat.PreviewPrograms].
 */
class TvHomeSyncManager(
    private val context: Context,
    private val repository: AtrisRepository,
    private val preferencesRepository: UserPreferencesRepository,
    private val appScope: CoroutineScope
) {
    private val started = AtomicBoolean(false)
    private var observerJob: Job? = null
    private var lastSyncedSignature: SyncSignature? = null

    fun startObserving() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        if (!started.compareAndSet(false, true)) return

        observerJob = appScope.launch {
            combine(
                repository.observeContinueWatching(20),
                repository.observeWatchlist(),
                preferencesRepository.tvHomeWatchNextEnabled,
                preferencesRepository.tvHomeIncludeWatchlist
            ) { continueWatching, watchlist, watchNextEnabled, includeWatchlist ->
                SyncSnapshot(
                    continueWatching = continueWatching,
                    watchlist = watchlist,
                    watchNextEnabled = watchNextEnabled,
                    includeWatchlist = includeWatchlist
                )
            }.collectLatest { snapshot ->
                val signature = snapshot.toSignature()
                val onlyPlaybackPositionChanged = lastSyncedSignature != null && lastSyncedSignature == signature
                // Avoid waking TvProvider Binder IPC on every 5-second active playback tick:
                // sync quickly for structural/watchlist/completion changes, or coalesce position-only updates.
                val debounceMs = if (onlyPlaybackPositionChanged) {
                    POSITION_ONLY_SYNC_DEBOUNCE_MS
                } else {
                    SYNC_DEBOUNCE_MS
                }
                delay(debounceMs)
                syncAll(snapshot)
                lastSyncedSignature = signature
            }
        }
    }

    private fun syncAll(snapshot: SyncSnapshot) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        runCatching {
            if (snapshot.watchNextEnabled) {
                val entries = TvHomeSyncPlanner.buildWatchNextEntries(
                    continueWatching = snapshot.continueWatching,
                    watchlist = snapshot.watchlist,
                    includeWatchlist = snapshot.includeWatchlist
                )
                syncWatchNextPrograms(entries)
            } else {
                clearWatchNextPrograms()
            }
        }

        runCatching {
            if (snapshot.watchNextEnabled && snapshot.includeWatchlist) {
                val channelEntries = TvHomeSyncPlanner.buildWatchlistChannelEntries(snapshot.watchlist)
                syncWatchlistPreviewChannel(channelEntries)
            } else {
                clearWatchlistPreviewChannel()
            }
        }
    }

    @SuppressLint("RestrictedApi")
    private fun syncWatchNextPrograms(entries: List<TvWatchNextEntry>) {
        val resolver = context.contentResolver
        val existingByProviderId = queryExistingIds(
            uri = TvContractCompat.WatchNextPrograms.CONTENT_URI,
            idColumn = TvContractCompat.WatchNextPrograms._ID,
            providerIdColumn = TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID
        )

        val desiredIds = mutableSetOf<String>()
        for (entry in entries) {
            desiredIds += entry.internalProviderId
            val program = buildWatchNextProgram(entry)
            val existingRowId = existingByProviderId[entry.internalProviderId]
            if (existingRowId != null) {
                resolver.update(
                    TvContractCompat.buildWatchNextProgramUri(existingRowId),
                    program.toContentValues(),
                    null,
                    null
                )
            } else {
                resolver.insert(
                    TvContractCompat.WatchNextPrograms.CONTENT_URI,
                    program.toContentValues()
                )
            }
        }

        for ((providerId, rowId) in existingByProviderId) {
            if (providerId !in desiredIds && providerId.startsWith(PROVIDER_ID_PREFIX)) {
                resolver.delete(TvContractCompat.buildWatchNextProgramUri(rowId), null, null)
            }
        }
    }

    private fun clearWatchNextPrograms() {
        val resolver = context.contentResolver
        val existingByProviderId = queryExistingIds(
            uri = TvContractCompat.WatchNextPrograms.CONTENT_URI,
            idColumn = TvContractCompat.WatchNextPrograms._ID,
            providerIdColumn = TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID
        )
        for ((providerId, rowId) in existingByProviderId) {
            if (providerId.startsWith(PROVIDER_ID_PREFIX)) {
                resolver.delete(TvContractCompat.buildWatchNextProgramUri(rowId), null, null)
            }
        }
    }

    @SuppressLint("RestrictedApi")
    private fun syncWatchlistPreviewChannel(entries: List<TvChannelProgramEntry>) {
        val resolver = context.contentResolver
        val channelId = getOrCreateWatchlistChannelId() ?: return

        val existingByProviderId = queryExistingChannelProgramIds(channelId)
        val desiredIds = mutableSetOf<String>()

        for (entry in entries) {
            desiredIds += entry.internalProviderId
            val program = buildPreviewProgram(channelId, entry)
            val existingRowId = existingByProviderId[entry.internalProviderId]
            if (existingRowId != null) {
                resolver.update(
                    TvContractCompat.buildPreviewProgramUri(existingRowId),
                    program.toContentValues(),
                    null,
                    null
                )
            } else {
                resolver.insert(
                    TvContractCompat.PreviewPrograms.CONTENT_URI,
                    program.toContentValues()
                )
            }
        }

        for ((providerId, rowId) in existingByProviderId) {
            if (providerId !in desiredIds && providerId.startsWith(PROVIDER_ID_PREFIX)) {
                resolver.delete(TvContractCompat.buildPreviewProgramUri(rowId), null, null)
            }
        }
    }

    private fun clearWatchlistPreviewChannel() {
        val resolver = context.contentResolver
        val channelId = findExistingWatchlistChannelId() ?: return
        val existingByProviderId = queryExistingChannelProgramIds(channelId)
        for ((providerId, rowId) in existingByProviderId) {
            if (providerId.startsWith(PROVIDER_ID_PREFIX)) {
                resolver.delete(TvContractCompat.buildPreviewProgramUri(rowId), null, null)
            }
        }
    }

    @SuppressLint("RestrictedApi")
    private fun getOrCreateWatchlistChannelId(): Long? {
        findExistingWatchlistChannelId()?.let { return it }

        val channelName = context.getString(R.string.tv_channel_watchlist_title)
        val channel = Channel.Builder()
            .setType(TvContractCompat.Channels.TYPE_PREVIEW)
            .setDisplayName(channelName)
            .setInternalProviderId(WATCHLIST_CHANNEL_PROVIDER_ID)
            .setAppLinkIntentUri(Uri.parse("${TvDeepLink.SCHEME}://${TvDeepLink.HOST}"))
            .build()

        val uri = context.contentResolver.insert(
            TvContractCompat.Channels.CONTENT_URI,
            channel.toContentValues()
        ) ?: return null

        val channelId = runCatching {
            android.content.ContentUris.parseId(uri)
        }.getOrNull()?.takeIf { it > 0L } ?: return null

        runCatching {
            BitmapFactory.decodeResource(context.resources, R.drawable.ic_launcher)?.let { logo ->
                ChannelLogoUtils.storeChannelLogo(context, channelId, logo)
            }
        }
        runCatching {
            TvContractCompat.requestChannelBrowsable(context, channelId)
        }
        return channelId
    }

    private fun findExistingWatchlistChannelId(): Long? {
        val existing = queryExistingIds(
            uri = TvContractCompat.Channels.CONTENT_URI,
            idColumn = TvContractCompat.Channels._ID,
            providerIdColumn = TvContractCompat.Channels.COLUMN_INTERNAL_PROVIDER_ID
        )
        return existing[WATCHLIST_CHANNEL_PROVIDER_ID]
    }

    private fun queryExistingChannelProgramIds(channelId: Long): Map<String, Long> {
        val result = mutableMapOf<String, Long>()
        val projection = arrayOf(
            TvContractCompat.PreviewPrograms._ID,
            TvContractCompat.PreviewPrograms.COLUMN_INTERNAL_PROVIDER_ID,
            TvContractCompat.PreviewPrograms.COLUMN_CHANNEL_ID
        )
        context.contentResolver.query(
            TvContractCompat.PreviewPrograms.CONTENT_URI,
            projection,
            null,
            null,
            null
        )?.use { cursor ->
            val idIdx = cursor.getColumnIndex(TvContractCompat.PreviewPrograms._ID)
            val providerIdx = cursor.getColumnIndex(TvContractCompat.PreviewPrograms.COLUMN_INTERNAL_PROVIDER_ID)
            val channelIdx = cursor.getColumnIndex(TvContractCompat.PreviewPrograms.COLUMN_CHANNEL_ID)
            if (idIdx < 0 || providerIdx < 0 || channelIdx < 0) return result
            while (cursor.moveToNext()) {
                if (cursor.getLong(channelIdx) != channelId) continue
                val pid = cursor.getString(providerIdx) ?: continue
                result[pid] = cursor.getLong(idIdx)
            }
        }
        return result
    }

    private fun queryExistingIds(
        uri: Uri,
        idColumn: String,
        providerIdColumn: String
    ): Map<String, Long> {
        val result = mutableMapOf<String, Long>()
        val projection = arrayOf(idColumn, providerIdColumn)
        context.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
            val idIdx = cursor.getColumnIndex(idColumn)
            val providerIdx = cursor.getColumnIndex(providerIdColumn)
            if (idIdx < 0 || providerIdx < 0) return result
            while (cursor.moveToNext()) {
                val pid = cursor.getString(providerIdx) ?: continue
                result[pid] = cursor.getLong(idIdx)
            }
        }
        return result
    }

    @SuppressLint("RestrictedApi")
    private fun buildWatchNextProgram(entry: TvWatchNextEntry): WatchNextProgram {
        val builder = WatchNextProgram.Builder()
            .setType(toTvProgramType(entry.mediaType))
            .setWatchNextType(entry.watchNextType)
            .setTitle(entry.title)
            .setInternalProviderId(entry.internalProviderId)
            .setIntentUri(Uri.parse(entry.deepLinkUri))
            .setPosterArtAspectRatio(TvContractCompat.PreviewPrograms.ASPECT_RATIO_16_9)
            .setLastEngagementTimeUtcMillis(
                entry.lastEngagementTimeUtcMillis.takeIf { it > 0L } ?: System.currentTimeMillis()
            )

        entry.episodeTitle?.let { builder.setEpisodeTitle(it) }
        entry.description?.let { builder.setDescription(it) }
        entry.posterUrl?.takeIf { it.isNotBlank() }?.let {
            builder.setPosterArtUri(Uri.parse(it))
        }
        entry.seasonNumber?.takeIf { it > 0 }?.let {
            builder.setSeasonNumber(it)
        }
        entry.episodeNumber?.takeIf { it > 0 }?.let {
            builder.setEpisodeNumber(it)
        }
        if (entry.durationMs > 0L) {
            builder.setDurationMillis(entry.durationMs.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
        }
        if (entry.lastPlaybackPositionMs > 0L) {
            builder.setLastPlaybackPositionMillis(
                entry.lastPlaybackPositionMs.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            )
        }

        return builder.build()
    }

    @SuppressLint("RestrictedApi")
    private fun buildPreviewProgram(channelId: Long, entry: TvChannelProgramEntry): PreviewProgram {
        val builder = PreviewProgram.Builder()
            .setChannelId(channelId)
            .setType(toTvProgramType(entry.mediaType))
            .setTitle(entry.title)
            .setInternalProviderId(entry.internalProviderId)
            .setIntentUri(Uri.parse(entry.deepLinkUri))
            .setPosterArtAspectRatio(TvContractCompat.PreviewPrograms.ASPECT_RATIO_16_9)
            .setWeight(entry.weight)

        entry.description?.let { builder.setDescription(it) }
        entry.posterUrl?.takeIf { it.isNotBlank() }?.let {
            builder.setPosterArtUri(Uri.parse(it))
        }
        entry.seasonNumber?.takeIf { it > 0 }?.let {
            builder.setSeasonNumber(it)
        }
        entry.episodeNumber?.takeIf { it > 0 }?.let {
            builder.setEpisodeNumber(it)
        }
        return builder.build()
    }

    private fun toTvProgramType(type: MediaType): Int = when (type) {
        MediaType.MOVIE -> TvContractCompat.PreviewPrograms.TYPE_MOVIE
        MediaType.TV, MediaType.ANIME -> TvContractCompat.PreviewPrograms.TYPE_TV_EPISODE
        MediaType.LIVE -> TvContractCompat.PreviewPrograms.TYPE_CHANNEL
    }

    private data class SyncSignature(
        val continueWatchingKeys: List<String>,
        val watchlistKeys: List<String>,
        val watchNextEnabled: Boolean,
        val includeWatchlist: Boolean
    )

    private data class SyncSnapshot(
        val continueWatching: List<WatchProgress>,
        val watchlist: List<WatchlistItem>,
        val watchNextEnabled: Boolean,
        val includeWatchlist: Boolean
    ) {
        fun toSignature(): SyncSignature = SyncSignature(
            continueWatchingKeys = continueWatching.map {
                "${it.sourceId}:${it.mediaId}:${it.seasonNumber}:${it.episodeNumber}:${it.isCompleted}"
            },
            watchlistKeys = watchlist.map {
                "${it.sourceId}:${it.mediaId}:${it.hasNewEpisode}:${it.nextAiringAt}"
            },
            watchNextEnabled = watchNextEnabled,
            includeWatchlist = includeWatchlist
        )
    }

    companion object {
        private const val SYNC_DEBOUNCE_MS = 1_500L
        private const val POSITION_ONLY_SYNC_DEBOUNCE_MS = 60_000L
        private const val PROVIDER_ID_PREFIX = "atris:"
        private const val WATCHLIST_CHANNEL_PROVIDER_ID = "atris:channel:watchlist"
    }
}
