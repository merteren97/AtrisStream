package com.atrishub.atrisstream.ui.screens.browse

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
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
import com.atrishub.atrisstream.ui.theme.TvFocusButton
import com.atrishub.atrisstream.ui.theme.TvUnderlineTab
import com.atrishub.atrisstream.util.formatAiringCountdown
import java.text.DateFormat
import java.util.Date
import java.util.Locale

@Composable
fun SeasonalAnimeContent(
    selectedSeason: AnimeSeason,
    selectedYear: Int,
    items: List<AnimeScheduleItem>,
    isLoading: Boolean,
    error: String?,
    addingItemId: String?,
    onSelectSeason: (AnimeSeason, Int) -> Unit,
    onOpenDetail: (AnimeScheduleItem) -> Unit,
    onToggleWatchlist: (AnimeScheduleItem) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    gridState: LazyGridState = rememberLazyGridState(),
    pendingRestoreFocusId: String? = null,
    onFocusRestored: () -> Unit = {},
    onItemFocused: (String) -> Unit = {}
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
            gridState = gridState,
            pendingRestoreFocusId = pendingRestoreFocusId,
            onFocusRestored = onFocusRestored,
            onItemFocused = onItemFocused,
            onOpenDetail = onOpenDetail,
            onToggleWatchlist = onToggleWatchlist,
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
    onOpenDetail: (AnimeScheduleItem) -> Unit,
    onToggleWatchlist: (AnimeScheduleItem) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    gridState: LazyGridState = rememberLazyGridState(),
    pendingRestoreFocusId: String? = null,
    onFocusRestored: () -> Unit = {},
    onItemFocused: (String) -> Unit = {}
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
            gridState = gridState,
            pendingRestoreFocusId = pendingRestoreFocusId,
            onFocusRestored = onFocusRestored,
            onItemFocused = onItemFocused,
            onOpenDetail = onOpenDetail,
            onToggleWatchlist = onToggleWatchlist,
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
    gridState: LazyGridState,
    pendingRestoreFocusId: String?,
    onFocusRestored: () -> Unit,
    onItemFocused: (String) -> Unit,
    onOpenDetail: (AnimeScheduleItem) -> Unit,
    onToggleWatchlist: (AnimeScheduleItem) -> Unit,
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
                state = gridState,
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
                        shouldRestoreFocus = pendingRestoreFocusId == item.id,
                        onFocusRestored = onFocusRestored,
                        onFocused = { onItemFocused(item.id) },
                        onCardClick = { onOpenDetail(item) },
                        onToggleWatchlist = { onToggleWatchlist(item) }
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
    onCardClick: () -> Unit,
    onToggleWatchlist: () -> Unit,
    modifier: Modifier = Modifier,
    shouldRestoreFocus: Boolean = false,
    onFocusRestored: () -> Unit = {},
    onFocused: () -> Unit = {}
) {
    val context = LocalContext.current
    val isEnglish = LocalConfiguration.current.locales[0]?.language == "en"
    val countdown = remember(item.nextEpisode, item.nextAiringAt, isEnglish) {
        formatAiringCountdown(item.nextEpisode, item.nextAiringAt, isEnglish)
    }

    val cardFocusRequester = remember { FocusRequester() }
    LaunchedEffect(shouldRestoreFocus) {
        if (shouldRestoreFocus) {
            runCatching { cardFocusRequester.requestFocus() }
            onFocusRestored()
        }
    }

    var isCardFocused by remember { mutableStateOf(false) }
    var isToggleFocused by remember { mutableStateOf(false) }
    val anyFocused = isCardFocused || isToggleFocused

    val scale by animateFloatAsState(
        targetValue = if (anyFocused) 1.04f else 1.0f,
        animationSpec = tween(140),
        label = "scheduleCardScale"
    )
    val borderColor by animateColorAsState(
        targetValue = when {
            anyFocused -> AtrisColors.AccentCyan
            item.inWatchlist -> AtrisColors.SavedEmeraldBorder
            else -> AtrisColors.CardBorder
        },
        animationSpec = tween(140),
        label = "scheduleCardBorder"
    )

    val openDetailsCd = stringResource(R.string.schedule_card_open_details_cd, item.title)
    val toggleCd = if (item.inWatchlist) {
        stringResource(R.string.schedule_toggle_remove_cd, item.title)
    } else {
        stringResource(R.string.schedule_toggle_add_cd, item.title)
    }

    Column(
        modifier = modifier
            .scale(scale)
            .clip(RoundedCornerShape(12.dp))
            .background(AtrisColors.Surface)
            .border(
                width = if (anyFocused) 2.5.dp else 1.dp,
                color = borderColor,
                shape = RoundedCornerShape(12.dp)
            )
            .padding(bottom = 10.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .focusRequester(cardFocusRequester)
                .onFocusChanged {
                    isCardFocused = it.isFocused
                    if (it.isFocused) onFocused()
                }
                .semantics {
                    contentDescription = openDetailsCd
                    role = Role.Button
                }
                .clickable(onClick = {
                    onFocused()
                    onCardClick()
                })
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
                        contentDescription = null,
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
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text(
                    text = item.title,
                    style = MaterialTheme.typography.labelLarge,
                    color = if (isCardFocused) AtrisColors.AccentCyan else AtrisColors.TextPrimary,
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
            }
        }

        // Separate quick watchlist toggle button inside card
        Surface(
            shape = RoundedCornerShape(9.dp),
            color = when {
                isToggleFocused && item.inWatchlist -> AtrisColors.SavedEmeraldBg.copy(alpha = 0.28f)
                isToggleFocused -> AtrisColors.PrimaryCtaFill
                item.inWatchlist -> AtrisColors.SavedEmeraldBg
                else -> AtrisColors.GlassFill
            },
            border = BorderStroke(
                width = if (isToggleFocused) 2.dp else 1.dp,
                color = when {
                    isToggleFocused -> AtrisColors.AccentCyan
                    item.inWatchlist -> AtrisColors.SavedEmeraldBorder
                    else -> AtrisColors.GlassBorder
                }
            ),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp)
                .onFocusChanged {
                    isToggleFocused = it.isFocused
                    if (it.isFocused) onFocused()
                }
                .semantics {
                    contentDescription = toggleCd
                    role = Role.Button
                }
                .clickable(enabled = !isAdding) {
                    onFocused()
                    onToggleWatchlist()
                }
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
                            isToggleFocused -> AtrisColors.PrimaryCtaInk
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
                            isToggleFocused -> AtrisColors.PrimaryCtaInk
                            else -> AtrisColors.TextPrimary
                        },
                        maxLines = 1
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ScheduleAnimeDetailDialog(
    item: AnimeScheduleItem,
    isTogglingWatchlist: Boolean,
    onToggleWatchlist: () -> Unit,
    onOpenLinked: (sourceId: String, mediaId: String, type: MediaType) -> Unit,
    onDismiss: () -> Unit
) {
    val configuration = LocalConfiguration.current
    val locale = configuration.locales[0] ?: Locale.getDefault()
    val isEnglish = locale.language == "en"
    val isCompact = configuration.screenWidthDp < 600

    val countdown = remember(item.nextEpisode, item.nextAiringAt, isEnglish) {
        formatAiringCountdown(item.nextEpisode, item.nextAiringAt, isEnglish)
    }
    val formattedAirDate = remember(item.nextAiringAt, locale) {
        item.nextAiringAt?.takeIf { it > 0L }?.let { ms ->
            DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale).format(Date(ms))
        }
    }

    val primaryFocusRequester = remember { FocusRequester() }


    val closeLabel = stringResource(R.string.update_close)
    val toggleCd = if (item.inWatchlist) {
        stringResource(R.string.schedule_toggle_remove_cd, item.title)
    } else {
        stringResource(R.string.schedule_toggle_add_cd, item.title)
    }
    val hasLinkedSource = item.inWatchlist &&
        !item.linkedSourceId.isNullOrBlank() &&
        !item.linkedMediaId.isNullOrBlank()

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        LaunchedEffect(item.id, isTogglingWatchlist) {
            if (!isTogglingWatchlist) primaryFocusRequester.requestFocus()
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.78f))
                .onPreviewKeyEvent { event ->
                    if (event.key != Key.Back && event.key != Key.Escape) return@onPreviewKeyEvent false
                    if (event.type == KeyEventType.KeyUp) onDismiss()
                    true
                }
                .pointerInput(item.id) { detectTapGestures { onDismiss() } }
                .padding(
                    horizontal = if (isCompact) 16.dp else 48.dp,
                    vertical = if (isCompact) 20.dp else 32.dp
                ),
            contentAlignment = Alignment.Center
        ) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = AtrisColors.Surface,
                border = BorderStroke(1.dp, AtrisColors.CardBorder),
                modifier = (if (isCompact) {
                    Modifier
                        .fillMaxWidth()
                        .heightIn(max = 640.dp)
                } else {
                    Modifier
                        .widthIn(max = 860.dp)
                        .heightIn(max = 560.dp)
                }).pointerInput(Unit) { detectTapGestures { } }
            ) {
                if (isCompact) {
                    Column(
                        modifier = Modifier.padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                            verticalAlignment = Alignment.Top
                        ) {
                            ScheduleDialogPoster(
                                posterUrl = item.posterUrl,
                                title = item.title,
                                rating = item.rating,
                                modifier = Modifier
                                    .width(96.dp)
                                    .aspectRatio(2f / 3f)
                            )
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.Top
                                ) {
                                    Text(
                                        text = item.title,
                                        style = MaterialTheme.typography.titleMedium,
                                        maxLines = 3,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                    Spacer(modifier = Modifier.width(8.dp))
                                    ScheduleDialogCloseButton(
                                        contentDescription = closeLabel,
                                        onClick = onDismiss
                                    )
                                }
                                item.altTitles.firstOrNull { !it.equals(item.title, ignoreCase = true) }?.let { alt ->
                                    Text(
                                        text = alt,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = AtrisColors.TextSecondary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                ScheduleDialogMetadataFlow(item = item)
                            }
                        }

                        Column(
                            modifier = Modifier
                                .weight(1f, fill = false)
                                .verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            ScheduleDialogNextEpisodeBanner(
                                countdown = countdown,
                                formattedAirDate = formattedAirDate
                            )
                            ScheduleDialogSynopsis(synopsis = item.synopsis)
                        }

                        ScheduleDialogActions(
                            item = item,
                            isTogglingWatchlist = isTogglingWatchlist,
                            toggleContentDescription = toggleCd,
                            hasLinkedSource = hasLinkedSource,
                            primaryFocusRequester = primaryFocusRequester,
                            isCompact = true,
                            onToggleWatchlist = onToggleWatchlist,
                            onOpenLinked = onOpenLinked,
                            onDismiss = onDismiss
                        )
                    }
                } else {
                    Row(
                        modifier = Modifier.padding(24.dp),
                        horizontalArrangement = Arrangement.spacedBy(24.dp)
                    ) {
                        ScheduleDialogPoster(
                            posterUrl = item.posterUrl,
                            title = item.title,
                            rating = item.rating,
                            modifier = Modifier
                                .width(210.dp)
                                .aspectRatio(2f / 3f)
                        )

                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.Top
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    Text(
                                        text = item.title,
                                        style = MaterialTheme.typography.headlineSmall,
                                        color = AtrisColors.TextPrimary,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    item.altTitles.firstOrNull { !it.equals(item.title, ignoreCase = true) }?.let { alt ->
                                        Text(
                                            text = alt,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = AtrisColors.TextSecondary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                }
                                Spacer(modifier = Modifier.width(12.dp))
                                ScheduleDialogCloseButton(
                                    contentDescription = closeLabel,
                                    onClick = onDismiss
                                )
                            }

                            Column(
                                modifier = Modifier
                                    .weight(1f)
                                    .verticalScroll(rememberScrollState()),
                                verticalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                ScheduleDialogMetadataFlow(item = item)
                                ScheduleDialogNextEpisodeBanner(
                                    countdown = countdown,
                                    formattedAirDate = formattedAirDate
                                )
                                ScheduleDialogSynopsis(synopsis = item.synopsis)
                            }

                            ScheduleDialogActions(
                                item = item,
                                isTogglingWatchlist = isTogglingWatchlist,
                                toggleContentDescription = toggleCd,
                                hasLinkedSource = hasLinkedSource,
                                primaryFocusRequester = primaryFocusRequester,
                                isCompact = false,
                                onToggleWatchlist = onToggleWatchlist,
                                onOpenLinked = onOpenLinked,
                                onDismiss = onDismiss
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ScheduleDialogPoster(
    posterUrl: String?,
    title: String,
    rating: Double?,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .background(AtrisColors.ElevatedCard)
            .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(12.dp))
    ) {
        if (!posterUrl.isNullOrBlank()) {
            val imageRequest = remember(posterUrl) {
                ImageRequest.Builder(context)
                    .data(posterUrl)
                    .size(420, 630)
                    .precision(Precision.INEXACT)
                    .build()
            }
            AsyncImage(
                model = imageRequest,
                contentDescription = title,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Default.Movie,
                    contentDescription = null,
                    tint = AtrisColors.TextSecondary,
                    modifier = Modifier.size(42.dp)
                )
            }
        }

        rating?.let { score ->
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(8.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(Color.Black.copy(alpha = 0.78f))
                    .padding(horizontal = 7.dp, vertical = 3.dp)
            ) {
                Text(
                    text = "★ ${String.format("%.1f", score)}",
                    color = AtrisColors.AccentCyan,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }
    }
}

@Composable
private fun ScheduleDialogCloseButton(
    contentDescription: String,
    onClick: () -> Unit
) {
    var focused by remember { mutableStateOf(false) }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (focused) AtrisColors.ActiveControl else AtrisColors.GlassFill,
        border = BorderStroke(
            width = if (focused) 2.dp else 1.dp,
            color = if (focused) AtrisColors.AccentCyan else AtrisColors.GlassBorder
        ),
        modifier = Modifier
            .size(38.dp)
            .onFocusChanged { focused = it.isFocused }
            .semantics {
                this.contentDescription = contentDescription
                role = Role.Button
            }
            .clickable(onClick = onClick)
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(
                imageVector = Icons.Default.Close,
                contentDescription = null,
                tint = if (focused) AtrisColors.AccentCyan else AtrisColors.TextPrimary,
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ScheduleDialogMetadataFlow(item: AnimeScheduleItem) {
    val seasonYearText = when {
        item.season != null && item.year != null -> "${seasonLabel(item.season!!)} ${item.year}"
        item.season != null -> seasonLabel(item.season!!)
        item.year != null -> item.year.toString()
        else -> null
    }
    val statusText = scheduleStatusLabel(item.status)
    val episodesText = item.totalEpisodes?.takeIf { it > 0 }?.let {
        stringResource(R.string.schedule_episodes_count, it)
    }
    val studiosText = item.studios.takeIf { it.isNotEmpty() }?.joinToString(", ")

    val pills = buildList {
        seasonYearText?.let { add(it to true) }
        statusText?.let { add(it to true) }
        episodesText?.let { add(it to false) }
        studiosText?.let { add(it to false) }
        item.genres.forEach { add(it to false) }
    }

    if (pills.isNotEmpty()) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            pills.forEach { (label, accent) ->
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (accent) AtrisColors.IceTintBg else AtrisColors.GlassFill)
                        .border(
                            1.dp,
                            if (accent) AtrisColors.IceTintBorder else AtrisColors.GlassBorder,
                            RoundedCornerShape(8.dp)
                        )
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (accent) AtrisColors.AccentCyan else AtrisColors.TextPrimary
                    )
                }
            }
        }
    }
}

@Composable
private fun ScheduleDialogNextEpisodeBanner(
    countdown: String?,
    formattedAirDate: String?
) {
    if (countdown.isNullOrBlank() && formattedAirDate.isNullOrBlank()) return
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(AtrisColors.IceTintBg)
            .border(1.dp, AtrisColors.IceTintBorder, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Icon(
            imageVector = Icons.Default.Schedule,
            contentDescription = null,
            tint = AtrisColors.AccentCyan,
            modifier = Modifier.size(18.dp)
        )
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = stringResource(R.string.schedule_next_episode_title),
                style = MaterialTheme.typography.labelSmall,
                color = AtrisColors.TextSecondary
            )
            val summary = listOfNotNull(countdown, formattedAirDate).joinToString(" • ")
            Text(
                text = summary,
                style = MaterialTheme.typography.labelLarge,
                color = AtrisColors.AccentCyan
            )
        }
    }
}

@Composable
private fun ScheduleDialogSynopsis(synopsis: String?) {
    Text(
        text = synopsis?.takeIf { it.isNotBlank() } ?: stringResource(R.string.schedule_no_synopsis),
        style = MaterialTheme.typography.bodyMedium,
        color = if (synopsis.isNullOrBlank()) AtrisColors.TextSecondary else AtrisColors.TextPrimary
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ScheduleDialogActions(
    item: AnimeScheduleItem,
    isTogglingWatchlist: Boolean,
    toggleContentDescription: String,
    hasLinkedSource: Boolean,
    primaryFocusRequester: FocusRequester,
    isCompact: Boolean,
    onToggleWatchlist: () -> Unit,
    onOpenLinked: (sourceId: String, mediaId: String, type: MediaType) -> Unit,
    onDismiss: () -> Unit
) {
    var toggleFocused by remember { mutableStateOf(false) }

    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = when {
                toggleFocused && item.inWatchlist -> AtrisColors.SavedEmeraldBg.copy(alpha = 0.28f)
                toggleFocused -> AtrisColors.PrimaryCtaFill
                item.inWatchlist -> AtrisColors.SavedEmeraldBg
                else -> AtrisColors.GlassFill
            },
            border = BorderStroke(
                width = if (toggleFocused) 2.dp else 1.dp,
                color = when {
                    toggleFocused -> AtrisColors.AccentCyan
                    item.inWatchlist -> AtrisColors.SavedEmeraldBorder
                    else -> AtrisColors.GlassBorder
                }
            ),
            modifier = Modifier
                .focusRequester(primaryFocusRequester)
                .onFocusChanged { toggleFocused = it.isFocused }
                .semantics {
                    contentDescription = toggleContentDescription
                    role = Role.Button
                }
                .clickable(enabled = !isTogglingWatchlist, onClick = onToggleWatchlist)
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (isTogglingWatchlist) {
                    CircularProgressIndicator(
                        color = AtrisColors.AccentCyan,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(16.dp)
                    )
                } else {
                    Icon(
                        imageVector = if (item.inWatchlist) Icons.Default.Check else Icons.Default.Add,
                        contentDescription = null,
                        tint = when {
                            item.inWatchlist -> AtrisColors.SavedEmerald
                            toggleFocused -> AtrisColors.PrimaryCtaInk
                            else -> AtrisColors.TextPrimary
                        },
                        modifier = Modifier.size(16.dp)
                    )
                }
                Text(
                    text = if (item.inWatchlist) {
                        stringResource(R.string.schedule_remove_watchlist)
                    } else {
                        stringResource(R.string.schedule_add_watchlist)
                    },
                    style = MaterialTheme.typography.labelLarge,
                    color = when {
                        item.inWatchlist -> AtrisColors.SavedEmerald
                        toggleFocused -> AtrisColors.PrimaryCtaInk
                        else -> AtrisColors.TextPrimary
                    }
                )
            }
        }

        if (hasLinkedSource) {
            TvFocusButton(
                text = stringResource(R.string.schedule_open_details),
                icon = Icons.Default.PlayArrow,
                onClick = {
                    onDismiss()
                    onOpenLinked(item.linkedSourceId!!, item.linkedMediaId!!, MediaType.ANIME)
                }
            )
        }

        if (!isCompact) {
            TvFocusButton(
                text = stringResource(R.string.update_close),
                onClick = onDismiss
            )
        }
    }
}

@Composable
private fun scheduleStatusLabel(status: String?): String? = when (status?.uppercase(Locale.ROOT)) {
    "RELEASING" -> stringResource(R.string.schedule_status_releasing)
    "FINISHED" -> stringResource(R.string.schedule_status_finished)
    "NOT_YET_RELEASED" -> stringResource(R.string.schedule_status_upcoming)
    "HIATUS" -> stringResource(R.string.schedule_status_hiatus)
    else -> status?.takeIf { it.isNotBlank() }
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
                onOpenDetail = {},
                onToggleWatchlist = {},
                onRetry = {}
            )
        }
    }
}
