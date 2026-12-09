package com.atrishub.atrisstream.core.model

import kotlinx.serialization.Serializable

/**
 * Supported media categories across AtrisStream providers.
 */
@Serializable
enum class MediaType {
    MOVIE,
    TV,
    ANIME,
    LIVE
}

/**
 * Compact media item displayed in home rows, browse grids, and search results.
 */
@Serializable
data class MediaCard(
    val id: String,
    val sourceId: String,
    val title: String,
    val posterUrl: String? = null,
    val backdropUrl: String? = null,
    val type: MediaType,
    val year: Int? = null,
    val rating: Double? = null,
    val subtitle: String? = null
)

/**
 * A titled horizontal row of media cards on the home screen.
 */
@Serializable
data class HomeSection(
    val title: String,
    val items: List<MediaCard> = emptyList()
)

/**
 * Generic paginated response wrapper for browse and search operations.
 */
@Serializable
data class PagedResult<T>(
    val items: List<T> = emptyList(),
    val page: Int,
    val hasNextPage: Boolean = false
)

/**
 * Source-specific browse preset (e.g. Popular, Trending, Latest, Top Rated).
 */
@Serializable
data class BrowsePreset(
    val id: String,
    val label: String,
    val labelKey: String? = null,
    val mediaTypes: List<MediaType> = emptyList(),
    val isDefault: Boolean = false
)

/**
 * Filter criteria passed to [MediaProvider.browseFiltered].
 */
@Serializable
data class BrowseFilter(
    val presetId: String? = null,
    val genre: String? = null,
    val year: Int? = null,
    val status: String? = null
)

/**
 * Cross-platform external catalog identifiers for canonical media matching.
 */
@Serializable
data class ExternalIds(
    val anilistId: Long? = null,
    val malId: Long? = null,
    val tmdbId: Long? = null,
    val imdbId: String? = null,
    val livechartId: Long? = null
)

/**
 * Full metadata for a movie, series, anime, or live channel.
 */
@Serializable
data class MediaDetails(
    val id: String,
    val sourceId: String,
    val title: String,
    val type: MediaType,
    val description: String? = null,
    val posterUrl: String? = null,
    val backdropUrl: String? = null,
    val year: Int? = null,
    val rating: Double? = null,
    val genres: List<String> = emptyList(),
    val cast: List<String> = emptyList(),
    val runtimeMinutes: Int? = null,
    val seasons: List<Season> = emptyList(),
    val browserPlaybackUrl: String? = null,
    val externalIds: ExternalIds? = null,
    val altTitles: List<String> = emptyList()
)

/**
 * Represents a season within a TV series or anime.
 */
@Serializable
data class Season(
    val seasonNumber: Int,
    val name: String,
    val episodeCount: Int? = null,
    val posterUrl: String? = null,
    val episodes: List<Episode> = emptyList()
)

/**
 * Represents a single playable episode in a season.
 */
@Serializable
data class Episode(
    val id: String,
    val seasonNumber: Int,
    val episodeNumber: Int,
    val title: String,
    val overview: String? = null,
    val thumbnailUrl: String? = null,
    val runtimeMinutes: Int? = null,
    val isReleased: Boolean = true
)
