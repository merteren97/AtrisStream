package com.atrishub.atrisstream.ui.screens.browse

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import coil.size.Precision
import com.atrishub.atrisstream.R
import com.atrishub.atrisstream.core.model.AnimeScheduleItem
import com.atrishub.atrisstream.core.model.AnimeSeason
import com.atrishub.atrisstream.core.model.BrowsePreset
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.ui.theme.AtrisColors
import com.atrishub.atrisstream.ui.theme.AtrisStreamTheme
import com.atrishub.atrisstream.ui.theme.TvChipStyle
import com.atrishub.atrisstream.ui.theme.TvErrorBanner
import com.atrishub.atrisstream.ui.theme.TvFilterChip
import com.atrishub.atrisstream.ui.theme.TvUnderlineTab
import com.atrishub.atrisstream.util.formatAiringCountdown

@Composable
fun SeasonalAnimeContent(
    selectedSeason: AnimeSeason,
    selectedYear: Int,
    items: List<AnimeScheduleItem>,
    isLoading: Boolean,
    error: String?,
    addingItemId: String?,
    onSelectSeason: (AnimeSeason, Int) -> Unit,
    onAddWatchlist: (AnimeScheduleItem) -> Unit,
    onOpenLinked: (sourceId: String, mediaId: String, type: MediaType) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier
) {
    val years = remember(selectedYear) {
        listOf(selectedYear + 1, selectedYear, selectedYear - 1, selectedYear - 2)
    }

    Column(
        modifier = modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Season + Year selector chips
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            items(AnimeSeason.entries, key = { "season_${it.name}" }) { season ->
                TvFilterChip(
                    label = seasonLabel(season),
                    selected = season == selectedSeason,
                    onClick = { onSelectSeason(season, selectedYear) }
                )
            }
            item(key = "season_divider") {
                Box(
                    modifier = Modifier
                        .padding(horizontal = 4.dp)
                        .width(1.dp)
                        .height(22.dp)
                        .background(AtrisColors.CardBorder)
                )
            }
            items(years, key = { "year_$it" }) { year ->
                TvFilterChip(
                    label = year.toString(),
                    selected = year == selectedYear,
                    onClick = { onSelectSeason(selectedSeason, year) }
                )
            }
        }

        ScheduleGridState(
            items = items,
            isLoading = isLoading,
            error = error,
            addingItemId = addingItemId,
            onAddWatchlist = onAddWatchlist,
            onOpenLinked = onOpenLinked,
            onRetry = onRetry
        )
    }
}

@Composable
fun WeeklyScheduleContent(
    items: List<AnimeScheduleItem>,
    selectedDayOfWeek: Int?,
    onlyWatchlist: Boolean,
    isLoading: Boolean,
    error: String?,
    addingItemId: String?,
    onSelectDay: (Int?) -> Unit,
    onToggleOnlyWatchlist: () -> Unit,
    onAddWatchlist: (AnimeScheduleItem) -> Unit,
    onOpenLinked: (sourceId: String, mediaId: String, type: MediaType) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier
) {
    val dayChips = listOf(
        null to stringResource(R.string.schedule_day_all),
        1 to stringResource(R.string.schedule_day_mon),
        2 to stringResource(R.string.schedule_day_tue),
        3 to stringResource(R.string.schedule_day_wed),
        4 to stringResource(R.string.schedule_day_thu),
        5 to stringResource(R.string.schedule_day_fri),
        6 to stringResource(R.string.schedule_day_sat),
        7 to stringResource(R.string.schedule_day_sun)
    )

    val filteredItems = remember(items, selectedDayOfWeek, onlyWatchlist) {
        items.filter { item ->
            val matchesDay = selectedDayOfWeek == null || item.dayOfWeek == selectedDayOfWeek
            val matchesWl = !onlyWatchlist || item.inWatchlist
            matchesDay && matchesWl
        }
    }

    Column(
        modifier = modifier.fillMaxSize(),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            items(dayChips, key = { "day_${it.first ?: "all"}" }) { (dayVal, label) ->
                TvFilterChip(
                    label = label,
                    selected = selectedDayOfWeek == dayVal,
                    onClick = { onSelectDay(dayVal) }
                )
            }
            item(key = "schedule_wl_divider") {
                Box(
                    modifier = Modifier
                        .padding(horizontal = 4.dp)
                        .width(1.dp)
                        .height(22.dp)
                        .background(AtrisColors.CardBorder)
                )
            }
            item(key = "schedule_only_watchlist") {
                TvFilterChip(
                    label = stringResource(R.string.schedule_only_watchlist),
                    selected = onlyWatchlist,
                    onClick = onToggleOnlyWatchlist
                )
            }
        }

        ScheduleGridState(
            items = filteredItems,
            isLoading = isLoading,
            error = error,
            addingItemId = addingItemId,
            onAddWatchlist = onAddWatchlist,
            onOpenLinked = onOpenLinked,
            onRetry = onRetry
        )
    }
}

@Composable
private fun ScheduleGridState(
    items: List<AnimeScheduleItem>,
    isLoading: Boolean,
    error: String?,
    addingItemId: String?,
    onAddWatchlist: (AnimeScheduleItem) -> Unit,
    onOpenLinked: (sourceId: String, mediaId: String, type: MediaType) -> Unit,
    onRetry: () -> Unit
) {
    when {
        isLoading -> {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = AtrisColors.AccentCyan)
            }
        }
        error != null && items.isEmpty() -> {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                TvErrorBanner(message = error, onRetry = onRetry)
            }
        }
        items.isEmpty() -> {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = stringResource(R.string.schedule_empty),
                    style = MaterialTheme.typography.bodyLarge,
                    color = AtrisColors.TextSecondary
                )
            }
        }
        else -> {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 168.dp),
                contentPadding = PaddingValues(bottom = 32.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                items(
                    items = items,
                    key = { it.id },
                    contentType = { "schedule_card" }
                ) { item ->
                    TvScheduleAnimeCard(
                        item = item,
                        isAdding = addingItemId == item.id,
                        onActionClick = {
                            if (item.inWatchlist && !item.linkedSourceId.isNullOrBlank() && !item.linkedMediaId.isNullOrBlank()) {
                                onOpenLinked(item.linkedSourceId!!, item.linkedMediaId!!, MediaType.ANIME)
                            } else if (!item.inWatchlist) {
                                onAddWatchlist(item)
                            }
                        }
                    )
                }
            }
        }
    }
}

@Composable
fun TvScheduleAnimeCard(
    item: AnimeScheduleItem,
    isAdding: Boolean,
    onActionClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val isEnglish = LocalConfiguration.current.locales[0]?.language == "en"
    val countdown = remember(item.nextEpisode, item.nextAiringAt, isEnglish) {
        formatAiringCountdown(item.nextEpisode, item.nextAiringAt, isEnglish)
    }

    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (isFocused) 1.04f else 1.0f,
        animationSpec = tween(140),
        label = "scheduleCardScale"
    )
    val borderColor by animateColorAsState(
        targetValue = when {
            isFocused -> AtrisColors.AccentCyan
            item.inWatchlist -> AtrisColors.SavedEmeraldBorder
            else -> AtrisColors.CardBorder
        },
        animationSpec = tween(140),
        label = "scheduleCardBorder"
    )

    Column(
        modifier = modifier
            .scale(scale)
            .clip(RoundedCornerShape(12.dp))
            .background(AtrisColors.Surface)
            .border(
                width = if (isFocused) 2.5.dp else 1.dp,
                color = borderColor,
                shape = RoundedCornerShape(12.dp)
            )
            .onFocusChanged { isFocused = it.isFocused }
            .focusable()
            .clickable(enabled = !isAdding, onClick = onActionClick)
            .padding(bottom = 10.dp)
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .clip(RoundedCornerShape(topStart = 12.dp, topEnd = 12.dp))
                .background(AtrisColors.ElevatedCard)
        ) {
            val posterUrl = item.posterUrl
            if (!posterUrl.isNullOrBlank()) {
                val imageRequest = remember(posterUrl) {
                    ImageRequest.Builder(context)
                        .data(posterUrl)
                        .size(260, 390)
                        .precision(Precision.INEXACT)
                        .build()
                }
                AsyncImage(
                    model = imageRequest,
                    contentDescription = item.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
            } else {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Default.Movie,
                        contentDescription = null,
                        tint = AtrisColors.TextSecondary,
                        modifier = Modifier.size(36.dp)
                    )
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(68.dp)
                    .align(Alignment.BottomCenter)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color.Transparent, Color.Black.copy(alpha = 0.9f))
                        )
                    )
            )

            // Rating badge top-right
            item.rating?.let { score ->
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(6.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color.Black.copy(alpha = 0.72f))
                        .padding(horizontal = 6.dp, vertical = 2.dp)
                ) {
                    Text(
                        text = "★ ${String.format("%.1f", score)}",
                        color = AtrisColors.AccentCyan,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }

            // Airing countdown pill bottom-left
            if (!countdown.isNullOrBlank()) {
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(8.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(AtrisColors.Background.copy(alpha = 0.85f))
                        .border(1.dp, AtrisColors.AccentCyan.copy(alpha = 0.55f), RoundedCornerShape(6.dp))
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Schedule,
                        contentDescription = null,
                        tint = AtrisColors.AccentCyan,
                        modifier = Modifier.size(12.dp)
                    )
                    Text(
                        text = countdown,
                        color = AtrisColors.AccentCyan,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1
                    )
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Text(
                text = item.title,
                style = MaterialTheme.typography.labelLarge,
                color = if (isFocused) AtrisColors.AccentCyan else AtrisColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )

            val meta = (item.studios.take(1) + item.genres.take(2)).joinToString(" • ")
            if (meta.isNotBlank()) {
                Text(
                    text = meta,
                    style = MaterialTheme.typography.labelSmall,
                    color = AtrisColors.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            // Watchlist action squircle inside card
            Surface(
                shape = RoundedCornerShape(9.dp),
                color = when {
                    item.inWatchlist -> AtrisColors.SavedEmeraldBg
                    isFocused -> AtrisColors.PrimaryCtaFill
                    else -> AtrisColors.GlassFill
                },
                border = BorderStroke(
                    1.dp,
                    when {
                        item.inWatchlist -> AtrisColors.SavedEmeraldBorder
                        isFocused -> AtrisColors.PrimaryCtaFill
                        else -> AtrisColors.GlassBorder
                    }
                ),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center
                ) {
                    if (isAdding) {
                        CircularProgressIndicator(
                            color = AtrisColors.AccentCyan,
                            strokeWidth = 2.dp,
                            modifier = Modifier.size(14.dp)
                        )
                    } else {
                        Icon(
                            imageVector = if (item.inWatchlist) Icons.Default.Check else Icons.Default.Add,
                            contentDescription = null,
                            tint = when {
                                item.inWatchlist -> AtrisColors.SavedEmerald
                                isFocused -> AtrisColors.PrimaryCtaInk
                                else -> AtrisColors.TextPrimary
                            },
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = if (item.inWatchlist) {
                                stringResource(R.string.schedule_in_watchlist)
                            } else {
                                stringResource(R.string.schedule_add_watchlist)
                            },
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = when {
                                item.inWatchlist -> AtrisColors.SavedEmerald
                                isFocused -> AtrisColors.PrimaryCtaInk
                                else -> AtrisColors.TextPrimary
                            },
                            maxLines = 1
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun seasonLabel(season: AnimeSeason): String = when (season) {
    AnimeSeason.WINTER -> stringResource(R.string.season_winter)
    AnimeSeason.SPRING -> stringResource(R.string.season_spring)
    AnimeSeason.SUMMER -> stringResource(R.string.season_summer)
    AnimeSeason.FALL -> stringResource(R.string.season_fall)
}

@Composable
fun presetDisplayLabel(preset: BrowsePreset): String = when (preset.labelKey) {
    "preset_popular" -> stringResource(R.string.preset_popular)
    "preset_trending" -> stringResource(R.string.preset_trending)
    "preset_latest" -> stringResource(R.string.preset_latest)
    "preset_top_rated" -> stringResource(R.string.preset_top_rated)
    "preset_now_playing" -> stringResource(R.string.preset_now_playing)
    "preset_on_air" -> stringResource(R.string.preset_on_air)
    "preset_airing" -> stringResource(R.string.preset_airing)
    "preset_upcoming" -> stringResource(R.string.preset_upcoming)
    "preset_latest_aired" -> stringResource(R.string.preset_latest_aired)
    "preset_new_on_site" -> stringResource(R.string.preset_new_on_site)
    "preset_all" -> stringResource(R.string.preset_all)
    else -> preset.label
}

@Preview(
    name = "TvBrowsePresetsAndSchedulePreview",
    widthDp = 1280,
    heightDp = 720,
    showBackground = true,
    backgroundColor = 0xFF08090C
)
@Composable
fun TvBrowsePresetsAndSchedulePreview() {
    val now = 1_760_000_000_000L
    val samplePresets = listOf(
        BrowsePreset("trending", "Trend", "preset_trending", isDefault = true),
        BrowsePreset("popular", "Popüler", "preset_popular"),
        BrowsePreset("latest", "En Yeni", "preset_latest"),
        BrowsePreset("top_rated", "En Yüksek Puan", "preset_top_rated"),
        BrowsePreset("airing", "Yayında", "preset_airing")
    )
    val sampleSeasonal = listOf(
        AnimeScheduleItem(
            id = "al_1",
            title = "Frieren: Beyond Journey's End S2",
            studios = listOf("Madhouse"),
            genres = listOf("Adventure", "Fantasy"),
            rating = 9.2,
            nextEpisode = 8,
            nextAiringAt = System.currentTimeMillis() + (28 * 3600_000L),
            season = AnimeSeason.SPRING,
            year = 2026,
            inWatchlist = true
        ),
        AnimeScheduleItem(
            id = "al_2",
            title = "Solo Leveling: Arise",
            studios = listOf("A-1 Pictures"),
            genres = listOf("Action", "Fantasy"),
            rating = 8.7,
            nextEpisode = 11,
            nextAiringAt = System.currentTimeMillis() + (5 * 3600_000L),
            season = AnimeSeason.SPRING,
            year = 2026,
            inWatchlist = false
        ),
        AnimeScheduleItem(
            id = "al_3",
            title = "Sakamoto Days Part 2",
            studios = listOf("TMS Entertainment"),
            genres = listOf("Action", "Comedy"),
            rating = 8.4,
            nextEpisode = 4,
            nextAiringAt = System.currentTimeMillis() + (52 * 3600_000L),
            season = AnimeSeason.SPRING,
            year = 2026,
            inWatchlist = false
        ),
        AnimeScheduleItem(
            id = "al_4",
            title = "Dandadan Season 2",
            studios = listOf("Science SARU"),
            genres = listOf("Sci-Fi", "Action"),
            rating = 8.9,
            nextEpisode = 6,
            nextAiringAt = System.currentTimeMillis() + (75 * 3600_000L),
            season = AnimeSeason.SPRING,
            year = 2026,
            inWatchlist = true
        ),
        AnimeScheduleItem(
            id = "al_5",
            title = "Apothecary Diaries S2",
            studios = listOf("OLM"),
            genres = listOf("Mystery", "Drama"),
            rating = 8.8,
            nextEpisode = 14,
            nextAiringAt = System.currentTimeMillis() + (98 * 3600_000L),
            season = AnimeSeason.SPRING,
            year = 2026,
            inWatchlist = false
        )
    )

    AtrisStreamTheme {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(AtrisColors.Background)
                .padding(horizontal = 32.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    Text(
                        text = "Anime",
                        style = MaterialTheme.typography.headlineMedium
                    )
                    TvUnderlineTab(label = "Keşfet", selected = false, onClick = {})
                    TvUnderlineTab(label = "Sezonluk", selected = true, onClick = {})
                    TvUnderlineTab(label = "Takvim", selected = false, onClick = {})
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TvFilterChip(
                        label = "AnimeX",
                        selected = true,
                        style = TvChipStyle.SOURCE,
                        onClick = {}
                    )
                    TvFilterChip(
                        label = "ReAnime",
                        selected = false,
                        style = TvChipStyle.SOURCE,
                        onClick = {}
                    )
                }
            }

            // Preset chips bar preview
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                samplePresets.forEach { preset ->
                    TvFilterChip(
                        label = preset.label,
                        selected = preset.isDefault,
                        style = TvChipStyle.PRESET,
                        onClick = {}
                    )
                }
            }

            SeasonalAnimeContent(
                selectedSeason = AnimeSeason.SPRING,
                selectedYear = 2026,
                items = sampleSeasonal,
                isLoading = false,
                error = null,
                addingItemId = null,
                onSelectSeason = { _, _ -> },
                onAddWatchlist = {},
                onOpenLinked = { _, _, _ -> },
                onRetry = {}
            )
        }
    }
}
