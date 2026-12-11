package com.atrishub.atrisstream.ui.screens.details

import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.SwapHoriz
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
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
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.SourceDriverType
import com.atrishub.atrisstream.core.model.SourceSwitchCandidate
import com.atrishub.atrisstream.ui.theme.AtrisColors
import com.atrishub.atrisstream.ui.theme.AtrisStreamTheme
import com.atrishub.atrisstream.ui.theme.TvChipStyle
import com.atrishub.atrisstream.ui.theme.TvFilterChip
import com.atrishub.atrisstream.ui.theme.TvFocusButton

@Composable
fun SourceSwitcherOverlay(
    currentTitle: String,
    currentSourceName: String,
    availableSources: List<InstalledSource>,
    selectedTargetSourceId: String?,
    searchTitles: List<String>,
    activeQuery: String,
    candidates: List<SourceSwitchCandidate>,
    isSearching: Boolean,
    isSwitching: Boolean,
    onSelectTargetSource: (String?) -> Unit,
    onSelectQuery: (String) -> Unit,
    onSelectCandidate: (SourceSwitchCandidate) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    BackHandler(enabled = !isSwitching) {
        onDismiss()
    }

    val closeFocusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        runCatching { closeFocusRequester.requestFocus() }
    }

    Dialog(
        onDismissRequest = { if (!isSwitching) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Box(
            modifier = modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.78f))
                .padding(horizontal = 48.dp, vertical = 32.dp),
            contentAlignment = Alignment.CenterEnd
        ) {
        Column(
            modifier = Modifier
                .fillMaxHeight()
                .widthIn(min = 520.dp, max = 660.dp)
                .clip(RoundedCornerShape(18.dp))
                .background(AtrisColors.Surface)
                .border(1.dp, AtrisColors.GlassBorder, RoundedCornerShape(18.dp))
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.SwapHoriz,
                            contentDescription = null,
                            tint = AtrisColors.AccentCyan,
                            modifier = Modifier.size(22.dp)
                        )
                        Text(
                            text = stringResource(R.string.source_switch_title),
                            style = MaterialTheme.typography.headlineMedium
                        )
                    }
                    Text(
                        text = "$currentTitle • $currentSourceName",
                        style = MaterialTheme.typography.labelLarge,
                        color = AtrisColors.AccentCyan,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                TvFocusButton(
                    text = stringResource(R.string.update_close),
                    icon = Icons.Default.Close,
                    enabled = !isSwitching,
                    modifier = Modifier.focusRequester(closeFocusRequester),
                    onClick = onDismiss
                )
            }

            Text(
                text = stringResource(R.string.source_switch_subtitle),
                style = MaterialTheme.typography.bodyMedium,
                color = AtrisColors.TextSecondary
            )

            // Target Source selector chips
            if (availableSources.isNotEmpty()) {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    item(key = "src_all") {
                        TvFilterChip(
                            label = stringResource(R.string.source_switch_all_sources),
                            selected = selectedTargetSourceId == null,
                            style = TvChipStyle.SOURCE,
                            onClick = { onSelectTargetSource(null) }
                        )
                    }
                    items(availableSources, key = { "src_${it.id}" }) { src ->
                        TvFilterChip(
                            label = src.name,
                            selected = selectedTargetSourceId == src.id,
                            style = TvChipStyle.SOURCE,
                            onClick = { onSelectTargetSource(src.id) }
                        )
                    }
                }
            }

            // Alt-title search chips
            if (searchTitles.size > 1) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = stringResource(R.string.source_switch_alt_titles),
                        style = MaterialTheme.typography.labelSmall,
                        color = AtrisColors.TextSecondary
                    )
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(searchTitles, key = { "q_$it" }) { q ->
                            TvFilterChip(
                                label = q,
                                selected = activeQuery.equals(q, ignoreCase = true),
                                onClick = { onSelectQuery(q) }
                            )
                        }
                    }
                }
            }

            // Candidate list
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
            ) {
                when {
                    isSearching || isSwitching -> {
                        Column(
                            modifier = Modifier.align(Alignment.Center),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            CircularProgressIndicator(color = AtrisColors.AccentCyan)
                            Text(
                                text = stringResource(R.string.source_switch_searching),
                                style = MaterialTheme.typography.bodyMedium,
                                color = AtrisColors.TextSecondary
                            )
                        }
                    }
                    candidates.isEmpty() -> {
                        Text(
                            text = stringResource(R.string.source_switch_no_candidates),
                            style = MaterialTheme.typography.bodyLarge,
                            color = AtrisColors.TextSecondary,
                            modifier = Modifier.align(Alignment.Center)
                        )
                    }
                    else -> {
                        LazyColumn(
                            contentPadding = PaddingValues(vertical = 4.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.fillMaxSize()
                        ) {
                            items(
                                items = candidates,
                                key = { "${it.sourceId}_${it.mediaId}" }
                            ) { candidate ->
                                SourceCandidateRow(
                                    candidate = candidate,
                                    onClick = { onSelectCandidate(candidate) }
                                )
                            }
                        }
                    }
                }
            }
        }
    }
    }
}

@Composable
private fun SourceCandidateRow(
    candidate: SourceSwitchCandidate,
    onClick: () -> Unit
) {
    val context = LocalContext.current
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (isFocused) 1.02f else 1.0f,
        animationSpec = tween(120),
        label = "candScale"
    )
    val borderColor by animateColorAsState(
        targetValue = when {
            isFocused -> AtrisColors.AccentCyan
            candidate.isExactMatch -> AtrisColors.SavedEmeraldBorder
            else -> AtrisColors.CardBorder
        },
        animationSpec = tween(120),
        label = "candBorder"
    )

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .scale(scale)
            .onFocusChanged { isFocused = it.isFocused }
            .focusable()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(12.dp),
        color = if (isFocused) AtrisColors.ActiveControl else AtrisColors.Background.copy(alpha = 0.75f),
        border = BorderStroke(if (isFocused) 2.dp else 1.dp, borderColor)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Poster thumbnail
            Box(
                modifier = Modifier
                    .width(54.dp)
                    .aspectRatio(2f / 3f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(AtrisColors.ElevatedCard),
                contentAlignment = Alignment.Center
            ) {
                val poster = candidate.posterUrl
                if (!poster.isNullOrBlank()) {
                    val req = remember(poster) {
                        ImageRequest.Builder(context)
                            .data(poster)
                            .size(120, 180)
                            .precision(Precision.INEXACT)
                            .build()
                    }
                    AsyncImage(
                        model = req,
                        contentDescription = candidate.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    Icon(
                        imageVector = Icons.Default.Movie,
                        contentDescription = null,
                        tint = AtrisColors.TextSecondary,
                        modifier = Modifier.size(22.dp)
                    )
                }
            }

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        text = candidate.title,
                        style = MaterialTheme.typography.titleMedium,
                        color = if (isFocused) AtrisColors.AccentCyan else AtrisColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (candidate.isExactMatch) {
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(AtrisColors.SavedEmeraldBg)
                                .border(1.dp, AtrisColors.SavedEmeraldBorder, RoundedCornerShape(6.dp))
                                .padding(horizontal = 7.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.CheckCircle,
                                contentDescription = null,
                                tint = AtrisColors.SavedEmerald,
                                modifier = Modifier.size(12.dp)
                            )
                            Text(
                                text = stringResource(R.string.source_switch_exact_match),
                                color = AtrisColors.SavedEmerald,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1
                            )
                        }
                    }
                }

                val meta = listOfNotNull(
                    candidate.sourceName,
                    candidate.year?.toString(),
                    candidate.rating?.let { "★ ${String.format("%.1f", it)}" }
                ).joinToString(" • ")

                Text(
                    text = meta,
                    style = MaterialTheme.typography.bodyMedium,
                    color = AtrisColors.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Preview(
    name = "TvDetailsSourceSwitcherPreview",
    widthDp = 1280,
    heightDp = 720,
    showBackground = true,
    backgroundColor = 0xFF08090C
)
@Composable
fun TvDetailsSourceSwitcherPreview() {
    val mockSources = listOf(
        InstalledSource(
            id = "builtin_reanime",
            name = "ReAnime (Anime)",
            version = "1.0.0",
            baseUrl = "https://reanime.cz",
            driverType = SourceDriverType.BUILTIN,
            supportedTypes = listOf(MediaType.ANIME)
        ),
        InstalledSource(
            id = "builtin_movy",
            name = "Movy.sx (TR)",
            version = "1.0.0",
            baseUrl = "https://www.movy.sx/tr",
            driverType = SourceDriverType.BUILTIN,
            supportedTypes = listOf(MediaType.MOVIE, MediaType.TV, MediaType.ANIME)
        )
    )
    val mockCandidates = listOf(
        SourceSwitchCandidate(
            sourceId = "builtin_reanime",
            sourceName = "ReAnime (Anime)",
            mediaId = "frieren-beyond-journeys-end",
            title = "Frieren: Beyond Journey's End",
            type = MediaType.ANIME,
            year = 2023,
            rating = 9.1,
            matchScore = 1.0,
            isExactMatch = true,
            matchedBy = "anilist_id"
        ),
        SourceSwitchCandidate(
            sourceId = "builtin_movy",
            sourceName = "Movy.sx (TR)",
            mediaId = "sousou-no-frieren-18542",
            title = "Sousou no Frieren",
            type = MediaType.ANIME,
            year = 2023,
            rating = 9.0,
            matchScore = 0.94,
            isExactMatch = true,
            matchedBy = "title_exact"
        ),
        SourceSwitchCandidate(
            sourceId = "builtin_movy",
            sourceName = "Movy.sx (TR)",
            mediaId = "frieren-mini-anime",
            title = "Frieren: Marumaru no Mahou",
            type = MediaType.ANIME,
            year = 2024,
            rating = 7.4,
            matchScore = 0.62,
            isExactMatch = false,
            matchedBy = "title_fuzzy"
        )
    )

    AtrisStreamTheme {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(AtrisColors.Background)
        ) {
            // Mock Details background behind the overlay
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(36.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text(
                    text = "Frieren: Beyond Journey's End",
                    style = MaterialTheme.typography.headlineLarge
                )
                Text(
                    text = "2023 • ★ 9.1 • ANIME • Adventure • Fantasy",
                    style = MaterialTheme.typography.bodyMedium,
                    color = AtrisColors.AccentCyan
                )
                Spacer(modifier = Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TvFocusButton(
                        text = "S1 E12 • Devam Et",
                        icon = Icons.Default.PlayArrow,
                        isPrimary = true,
                        onClick = {}
                    )
                    TvFocusButton(
                        text = "Listemde",
                        icon = Icons.Default.Bookmark,
                        isSaved = true,
                        onClick = {}
                    )
                    TvFocusButton(
                        text = "Kaynak: AnimeX ⇄ Değiştir",
                        icon = Icons.Default.SwapHoriz,
                        onClick = {}
                    )
                }
            }

            SourceSwitcherOverlay(
                currentTitle = "Frieren: Beyond Journey's End",
                currentSourceName = "AnimeX (Anime)",
                availableSources = mockSources,
                selectedTargetSourceId = null,
                searchTitles = listOf("Frieren: Beyond Journey's End", "Sousou no Frieren"),
                activeQuery = "Frieren: Beyond Journey's End",
                candidates = mockCandidates,
                isSearching = false,
                isSwitching = false,
                onSelectTargetSource = {},
                onSelectQuery = {},
                onSelectCandidate = {},
                onDismiss = {}
            )
        }
    }
}
