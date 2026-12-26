package com.atrishub.atrisstream.core.database.entity

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(
    tableName = "watchlist",
    indices = [
        Index(value = ["canonicalId"]),
        Index(value = ["addedAt"])
    ]
)
data class WatchlistEntity(
    @PrimaryKey val keyId: String,
    val sourceId: String,
    val mediaId: String,
    val type: String,
    val title: String,
    val posterUrl: String?,
    val year: Int?,
    val rating: Double?,
    val addedAt: Long,
    val lastWatchedSeason: Int? = null,
    val lastWatchedEpisode: Int? = null,
    val knownEpisodeCount: Int = 0,
    val latestAvailableSeason: Int? = null,
    val latestAvailableEpisode: Int? = null,
    val latestEpisodeCount: Int = 0,
    val hasNewEpisode: Boolean = false,
    val unwatchedAheadCount: Int = 0,
    val lastCheckedAt: Long = 0L,
    val cachedReleasedEpisodesJson: String? = null,
    val canonicalId: String? = null,
    val externalIdsJson: String? = null,
    val nextAiringAt: Long? = null,
    val nextAiringEpisode: Int? = null
) {
    companion object {
        fun buildKeyId(sourceId: String, mediaId: String): String = "$sourceId:$mediaId"
    }
}
