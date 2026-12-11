package com.atrishub.atrisstream.ui.theme

import android.view.KeyEvent as AndroidKeyEvent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.nativeKeyCode
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import coil.size.Precision
import com.atrishub.atrisstream.R
import com.atrishub.atrisstream.core.model.MediaCard

/**
 * D-pad focusable poster card with 2dp cyan focus ring, scale animation,
 * gradient overlay, optional rating/year badge, and optional watch progress bar.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TvPosterCard(
    item: MediaCard,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = 148.dp,
    progressFraction: Float? = null,
    badgeText: String? = null,
    badgeColor: Color = AtrisColors.AccentCyan,
    highlightBorder: Boolean = false,
    onLongClick: (() -> Unit)? = null
) {
    val context = LocalContext.current
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (isFocused) 1.06f else 1.0f,
        animationSpec = tween(durationMillis = 150),
        label = "posterScale"
    )
    val borderColor by animateColorAsState(
        targetValue = when {
            isFocused -> AtrisColors.AccentCyan
            highlightBorder -> AtrisColors.SavedEmerald
            else -> AtrisColors.CardBorder
        },
        animationSpec = tween(durationMillis = 150),
        label = "posterBorder"
    )

    var longPressConsumed by remember { mutableStateOf(false) }

    Column(
        modifier = modifier
            .width(width)
            .scale(scale)
            .onFocusChanged { isFocused = it.isFocused }
            .focusable()
            .then(
                if (onLongClick != null) {
                    Modifier.onPreviewKeyEvent { event ->
                        val nativeCode = event.key.nativeKeyCode
                        val isSelectKey = nativeCode == AndroidKeyEvent.KEYCODE_DPAD_CENTER ||
                            nativeCode == AndroidKeyEvent.KEYCODE_ENTER
                        when {
                            event.type == KeyEventType.KeyDown && nativeCode == AndroidKeyEvent.KEYCODE_MENU -> {
                                onLongClick()
                                true
                            }
                            event.type == KeyEventType.KeyDown && isSelectKey &&
                                (event.nativeKeyEvent.isLongPress || event.nativeKeyEvent.repeatCount >= 4) -> {
                                if (!longPressConsumed) {
                                    longPressConsumed = true
                                    onLongClick()
                                }
                                true
                            }
                            event.type == KeyEventType.KeyUp && isSelectKey && longPressConsumed -> {
                                longPressConsumed = false
                                true
                            }
                            else -> false
                        }
                    }
                } else {
                    Modifier
                }
            )
            .combinedClickable(
                onClick = onClick,
                onLongClick = onLongClick
            )
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .clip(RoundedCornerShape(12.dp))
                .background(AtrisColors.ElevatedCard)
                .border(
                    width = if (isFocused || highlightBorder) 2.5.dp else 1.dp,
                    color = borderColor,
                    shape = RoundedCornerShape(12.dp)
                )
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
                Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.Movie,
                        contentDescription = null,
                        tint = AtrisColors.TextSecondary,
                        modifier = Modifier.size(40.dp)
                    )
                }
            }

            // Bottom gradient scrim
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(64.dp)
                    .align(Alignment.BottomCenter)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color.Transparent, Color.Black.copy(alpha = 0.88f))
                        )
                    )
            )

            // Top-right rating or custom badge
            val topBadge = badgeText ?: item.rating?.let { "★ ${String.format("%.1f", it)}" }
            if (!topBadge.isNullOrBlank()) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(6.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color.Black.copy(alpha = 0.72f))
                        .padding(horizontal = 6.dp, vertical = 2.dp)
                ) {
                    Text(
                        text = topBadge,
                        color = badgeColor,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }

            // Bottom watch progress bar
            if (progressFraction != null && progressFraction > 0f) {
                LinearProgressIndicator(
                    progress = { progressFraction.coerceIn(0f, 1f) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .align(Alignment.BottomCenter),
                    color = AtrisColors.AccentCyan,
                    trackColor = Color.White.copy(alpha = 0.25f)
                )
            }
        }

        Spacer(modifier = Modifier.height(6.dp))

        Text(
            text = item.title,
            style = MaterialTheme.typography.labelLarge,
            color = if (isFocused) AtrisColors.AccentCyan else AtrisColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )

        val meta = listOfNotNull(
            item.year?.toString(),
            item.subtitle ?: item.type.name
        ).joinToString(" • ")

        if (meta.isNotBlank()) {
            Text(
                text = meta,
                style = MaterialTheme.typography.labelSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

/**
 * A+B Hybrid 10-foot TV action button:
 * - Primary CTA: Crisp Cinema White squircle (#F8FAFC) with dark ink (#090B10) and Ice Cyan focus ring.
 * - Saved state: Subtle Emerald glass squircle when unfocused; Active Control + Ice Cyan ring on focus.
 * - Secondary: Obsidian Glass squircle (White 6% fill, White 12% border); #1F242E + Ice Cyan border on focus.
 */
@Composable
fun TvFocusButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    isPrimary: Boolean = false,
    isSaved: Boolean = false,
    enabled: Boolean = true
) {
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (isFocused) 1.04f else 1.0f,
        animationSpec = tween(130),
        label = "btnScale"
    )

    val containerColor by animateColorAsState(
        targetValue = when {
            !enabled -> AtrisColors.Surface.copy(alpha = 0.55f)
            isPrimary && isFocused -> AtrisColors.AccentCyan
            isPrimary -> AtrisColors.PrimaryCtaFill
            isFocused -> AtrisColors.ActiveControl
            isSaved -> AtrisColors.SavedEmeraldBg
            else -> AtrisColors.GlassFill
        },
        animationSpec = tween(130),
        label = "btnContainer"
    )

    val contentColor = when {
        !enabled -> AtrisColors.TextSecondary.copy(alpha = 0.65f)
        isPrimary -> AtrisColors.PrimaryCtaInk
        isSaved && !isFocused -> AtrisColors.SavedEmerald
        else -> AtrisColors.TextPrimary
    }

    val borderColor by animateColorAsState(
        targetValue = when {
            !enabled -> AtrisColors.CardBorder
            isPrimary && isFocused -> Color.White
            isFocused -> AtrisColors.AccentCyan
            isPrimary -> AtrisColors.PrimaryCtaFill
            isSaved -> AtrisColors.SavedEmeraldBorder
            else -> AtrisColors.GlassBorder
        },
        animationSpec = tween(130),
        label = "btnBorder"
    )

    val borderWidth = when {
        isFocused && isPrimary -> 2.5.dp
        isFocused -> 2.dp
        else -> 1.dp
    }

    Surface(
        modifier = modifier
            .scale(scale)
            .onFocusChanged { isFocused = it.isFocused }
            .focusable(enabled = enabled)
            .clickable(enabled = enabled, onClick = onClick),
        shape = RoundedCornerShape(10.dp),
        color = containerColor,
        border = BorderStroke(borderWidth, borderColor)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (icon != null) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = contentColor,
                    modifier = Modifier.size(18.dp)
                )
            }
            Text(
                text = text,
                color = contentColor,
                fontSize = 14.sp,
                fontWeight = if (isPrimary) FontWeight.Bold else FontWeight.SemiBold,
                maxLines = 1
            )
        }
    }
}

enum class TvChipStyle {
    /** Preset / category filter squircle: active state uses raised #1F242E surface + glowing #38BDF8 micro-dot. */
    PRESET,
    /** Source selector squircle: active state uses subtle Ice tint (#38BDF8 14% bg, 40% border). */
    SOURCE
}

/**
 * D-pad focusable squircle chip (9dp radius) for presets, filters, seasons, and source selectors.
 */
@Composable
fun TvFilterChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: TvChipStyle = TvChipStyle.PRESET
) {
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (isFocused) 1.04f else 1.0f,
        animationSpec = tween(120),
        label = "chipScale"
    )

    val bg by animateColorAsState(
        targetValue = when {
            style == TvChipStyle.SOURCE && selected -> AtrisColors.IceTintBg
            selected -> AtrisColors.ActiveControl
            isFocused -> AtrisColors.ActiveControl
            else -> AtrisColors.Surface
        },
        animationSpec = tween(120),
        label = "chipBg"
    )
    val border by animateColorAsState(
        targetValue = when {
            isFocused -> AtrisColors.AccentCyan
            style == TvChipStyle.SOURCE && selected -> AtrisColors.IceTintBorder
            selected -> Color.White.copy(alpha = 0.16f)
            else -> AtrisColors.CardBorder
        },
        animationSpec = tween(120),
        label = "chipBorder"
    )
    val textColor = when {
        isFocused -> AtrisColors.TextPrimary
        style == TvChipStyle.SOURCE && selected -> AtrisColors.AccentCyan
        selected -> AtrisColors.TextPrimary
        else -> AtrisColors.TextSecondary
    }

    Surface(
        modifier = modifier
            .scale(scale)
            .onFocusChanged { isFocused = it.isFocused }
            .focusable()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(9.dp),
        color = bg,
        border = BorderStroke(if (isFocused) 2.dp else 1.dp, border)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp)
        ) {
            Text(
                text = label,
                color = textColor,
                fontSize = 14.sp,
                fontWeight = if (selected || isFocused) FontWeight.SemiBold else FontWeight.Medium,
                maxLines = 1
            )
        }
    }
}

/**
 * Clean 10-foot underline TV tab with a glowing 2.5dp Ice Cyan active indicator bar
 * and clear D-pad focus highlight.
 */
@Composable
fun TvUnderlineTab(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (isFocused) 1.03f else 1.0f,
        animationSpec = tween(120),
        label = "tabScale"
    )
    val bg by animateColorAsState(
        targetValue = if (isFocused) AtrisColors.ActiveControl else Color.Transparent,
        animationSpec = tween(120),
        label = "tabBg"
    )
    val textColor by animateColorAsState(
        targetValue = when {
            isFocused -> AtrisColors.TextPrimary
            selected -> AtrisColors.TextPrimary
            else -> AtrisColors.TextSecondary
        },
        animationSpec = tween(120),
        label = "tabText"
    )

    Column(
        modifier = modifier
            .scale(scale)
            .clip(RoundedCornerShape(8.dp))
            .background(bg)
            .then(
                if (isFocused) {
                    Modifier.border(1.5.dp, AtrisColors.AccentCyan, RoundedCornerShape(8.dp))
                } else {
                    Modifier
                }
            )
            .onFocusChanged { isFocused = it.isFocused }
            .focusable()
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(
            text = label,
            color = textColor,
            fontSize = 14.sp,
            fontWeight = if (selected || isFocused) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1
        )
        Box(
            modifier = Modifier
                .width(if (selected) 28.dp else 0.dp)
                .height(2.5.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(
                    if (selected) AtrisColors.AccentCyan else Color.Transparent
                )
        )
    }
}

/**
 * Horizontal titled section row of [TvPosterCard]s.
 */
@Composable
fun TvSectionRow(
    title: String,
    items: List<MediaCard>,
    onItemClick: (MediaCard) -> Unit,
    modifier: Modifier = Modifier,
    progressProvider: ((MediaCard) -> Float?)? = null
) {
    if (items.isEmpty()) return
    val uniqueItems = remember(items) {
        items.distinctBy { "${it.sourceId}_${it.type.name}_${it.id}" }
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleLarge,
            modifier = Modifier.padding(horizontal = 40.dp)
        )

        LazyRow(
            contentPadding = PaddingValues(horizontal = 40.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            items(
                items = uniqueItems,
                key = { "${it.sourceId}_${it.type.name}_${it.id}" },
                contentType = { "section_card" }
            ) { card ->
                TvPosterCard(
                    item = card,
                    onClick = { onItemClick(card) },
                    progressFraction = progressProvider?.invoke(card)
                )
            }
        }
    }
}

/**
 * Shimmer-like loading skeleton row for TV home & browse screens.
 */
@Composable
fun TvLoadingSkeletonRow(modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 40.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Box(
            modifier = Modifier
                .width(180.dp)
                .height(22.dp)
                .clip(RoundedCornerShape(6.dp))
                .background(AtrisColors.ElevatedCard)
        )
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            repeat(6) {
                Box(
                    modifier = Modifier
                        .width(148.dp)
                        .aspectRatio(2f / 3f)
                        .clip(RoundedCornerShape(12.dp))
                        .background(AtrisColors.ElevatedCard)
                )
            }
        }
    }
}

/**
 * Centered error banner with D-pad focusable Retry button.
 */
@Composable
fun TvErrorBanner(
    message: String,
    onRetry: (() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(16.dp))
            .background(AtrisColors.Surface)
            .border(1.dp, AtrisColors.Error.copy(alpha = 0.5f), RoundedCornerShape(16.dp))
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text(
            text = message,
            style = MaterialTheme.typography.bodyLarge,
            color = AtrisColors.TextPrimary
        )
        if (onRetry != null) {
            TvFocusButton(
                text = stringResource(R.string.action_retry),
                icon = Icons.Default.Refresh,
                isPrimary = true,
                onClick = onRetry
            )
        }
    }
}
