package com.atrishub.atrisstream.ui.screens.watchlist

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.atrishub.atrisstream.R
import com.atrishub.atrisstream.core.model.MediaCard
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.ui.theme.AtrisColors
import com.atrishub.atrisstream.ui.theme.TvFilterChip
import com.atrishub.atrisstream.ui.theme.TvFocusButton
import com.atrishub.atrisstream.ui.theme.TvPosterCard
import com.atrishub.atrisstream.util.formatAiringCountdown
import com.atrishub.atrisstream.util.formatNewEpisodeBadge
import com.atrishub.atrisstream.util.formatWatchedSubtitle

private enum class WatchlistFilter {
    ALL,
    NEW_EPISODE,
    ANIME,
    SERIES,
    MOVIES
}

@Composable
fun WatchlistScreen(
    viewModel: WatchlistViewModel,
    onOpenDetails: (sourceId: String, mediaId: String, type: MediaType) -> Unit
) {
    val items by viewModel.items.collectAsState()
    val refreshState by viewModel.refreshState.collectAsState()
    var selectedFilter by remember { mutableStateOf(WatchlistFilter.ALL) }

    val filteredItems = remember(items, selectedFilter) {
        when (selectedFilter) {
            WatchlistFilter.ALL -> items
            WatchlistFilter.NEW_EPISODE -> items.filter { it.hasNewEpisode }
            WatchlistFilter.ANIME -> items.filter { it.type == MediaType.ANIME }
            WatchlistFilter.SERIES -> items.filter { it.type == MediaType.TV }
            WatchlistFilter.MOVIES -> items.filter { it.type == MediaType.MOVIE }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(AtrisColors.Background)
            .padding(horizontal = 40.dp, vertical = 26.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = stringResource(R.string.watchlist_title),
                    style = MaterialTheme.typography.headlineMedium
                )
                refreshState.lastNewEpisodesFound?.let { found ->
                    val statusText = if (found > 0) {
                        stringResource(R.string.watchlist_refresh_found, found)
                    } else {
                        stringResource(R.string.watchlist_refresh_up_to_date)
                    }
                    Text(
                        text = statusText,
                        style = MaterialTheme.typography.labelLarge,
                        color = if (found > 0) AtrisColors.SavedEmerald else AtrisColors.TextSecondary
                    )
                }
            }

            TvFocusButton(
                text = stringResource(
                    if (refreshState.isRefreshing) R.string.watchlist_refreshing else R.string.watchlist_refresh
                ),
                icon = Icons.Default.Refresh,
                isPrimary = false,
                enabled = !refreshState.isRefreshing,
                onClick = { viewModel.refreshNewEpisodes() }
            )
        }

        if (items.isNotEmpty()) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                item(key = "wl_filter_all") {
                    TvFilterChip(
                        label = stringResource(R.string.watchlist_filter_all),
                        selected = selectedFilter == WatchlistFilter.ALL,
                        onClick = { selectedFilter = WatchlistFilter.ALL }
                    )
                }
                item(key = "wl_filter_new") {
                    TvFilterChip(
                        label = stringResource(R.string.watchlist_filter_new),
                        selected = selectedFilter == WatchlistFilter.NEW_EPISODE,
                        onClick = { selectedFilter = WatchlistFilter.NEW_EPISODE }
                    )
                }
                item(key = "wl_filter_anime") {
                    TvFilterChip(
                        label = stringResource(R.string.watchlist_filter_anime),
                        selected = selectedFilter == WatchlistFilter.ANIME,
                        onClick = { selectedFilter = WatchlistFilter.ANIME }
                    )
                }
                item(key = "wl_filter_series") {
                    TvFilterChip(
                        label = stringResource(R.string.watchlist_filter_series),
                        selected = selectedFilter == WatchlistFilter.SERIES,
                        onClick = { selectedFilter = WatchlistFilter.SERIES }
                    )
                }
                item(key = "wl_filter_movies") {
                    TvFilterChip(
                        label = stringResource(R.string.watchlist_filter_movies),
                        selected = selectedFilter == WatchlistFilter.MOVIES,
                        onClick = { selectedFilter = WatchlistFilter.MOVIES }
                    )
                }
            }
        }

        if (items.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = stringResource(R.string.watchlist_empty),
                    style = MaterialTheme.typography.bodyLarge,
                    color = AtrisColors.TextSecondary
                )
            }
        } else if (filteredItems.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = stringResource(R.string.watchlist_empty_filter),
                    style = MaterialTheme.typography.bodyLarge,
                    color = AtrisColors.TextSecondary
                )
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 148.dp),
                contentPadding = PaddingValues(bottom = 32.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                items(
                    items = filteredItems,
                    key = { "${it.sourceId}_${it.type.name}_${it.mediaId}" },
                    contentType = { "watchlist_card" }
                ) { item ->
                    val isEnglish = LocalConfiguration.current.locales[0]?.language == "en"
                    val isPending = item.sourceId == SourceManager.PENDING_SCHEDULE_SOURCE_ID
                    val newLabel = stringResource(R.string.watchlist_filter_new)
                    val pendingLabel = stringResource(R.string.watchlist_pending_source)
                    val newBadge = formatNewEpisodeBadge(item, newLabel, isEnglish)
                    val airingBadge = remember(item.nextAiringEpisode, item.nextAiringAt, isEnglish) {
                        formatAiringCountdown(item.nextAiringEpisode, item.nextAiringAt, isEnglish)
                    }
                    val displayBadge = newBadge ?: airingBadge ?: if (isPending) pendingLabel else null
                    val badgeColor = when {
                        item.hasNewEpisode -> AtrisColors.SavedEmerald
                        airingBadge != null -> AtrisColors.AccentCyan
                        isPending -> AtrisColors.Warning
                        else -> AtrisColors.AccentCyan
                    }
                    val watchedSubtitle = formatWatchedSubtitle(item, isEnglish)
                        ?: if (isPending) pendingLabel else item.type.name

                    val card = remember(item, watchedSubtitle) {
                        MediaCard(
                            id = item.mediaId,
                            sourceId = item.sourceId,
                            title = item.title,
                            posterUrl = item.posterUrl,
                            type = item.type,
                            year = item.year,
                            rating = item.rating,
                            subtitle = watchedSubtitle
                        )
                    }
                    TvPosterCard(
                        item = card,
                        onClick = { onOpenDetails(item.sourceId, item.mediaId, item.type) },
                        badgeText = displayBadge,
                        badgeColor = badgeColor,
                        highlightBorder = item.hasNewEpisode
                    )
                }
            }
        }
    }
}
