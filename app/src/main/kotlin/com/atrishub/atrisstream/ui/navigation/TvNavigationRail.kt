package com.atrishub.atrisstream.ui.navigation

import androidx.annotation.StringRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Extension
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Tv
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atrishub.atrisstream.R
import com.atrishub.atrisstream.ui.theme.AtrisColors
import com.atrishub.atrisstream.ui.theme.AtrisStreamLogo

data class NavDestination(
    val route: String,
    @StringRes val labelRes: Int,
    val icon: ImageVector
)

val topLevelDestinations = listOf(
    NavDestination(Screen.Home.route, R.string.nav_home, Icons.Default.Home),
    NavDestination(Screen.Movies.route, R.string.nav_movies, Icons.Default.Movie),
    NavDestination(Screen.Series.route, R.string.nav_series, Icons.Default.Tv),
    NavDestination(Screen.Anime.route, R.string.nav_anime, Icons.Default.AutoAwesome),
    NavDestination(Screen.Search.route, R.string.nav_search, Icons.Default.Search),
    NavDestination(Screen.Watchlist.route, R.string.nav_watchlist, Icons.Default.Bookmark),
    NavDestination(Screen.Resources.route, R.string.nav_resources, Icons.Default.Extension),
    NavDestination(Screen.Settings.route, R.string.nav_settings, Icons.Default.Settings)
)

private val categoryDestinationsByKey = mapOf(
    "MOVIE" to NavDestination(Screen.Movies.route, R.string.nav_movies, Icons.Default.Movie),
    "TV" to NavDestination(Screen.Series.route, R.string.nav_series, Icons.Default.Tv),
    "ANIME" to NavDestination(Screen.Anime.route, R.string.nav_anime, Icons.Default.AutoAwesome)
)

private fun buildOrderedDestinations(categoryOrder: List<String>): List<NavDestination> {
    val orderedCategories = CategoryOrderPolicy.resolveOrder(emptyList(), categoryOrder)
        .mapNotNull { categoryDestinationsByKey[it] }
    return listOf(NavDestination(Screen.Home.route, R.string.nav_home, Icons.Default.Home)) +
        orderedCategories +
        listOf(
            NavDestination(Screen.Search.route, R.string.nav_search, Icons.Default.Search),
            NavDestination(Screen.Watchlist.route, R.string.nav_watchlist, Icons.Default.Bookmark),
            NavDestination(Screen.Resources.route, R.string.nav_resources, Icons.Default.Extension),
            NavDestination(Screen.Settings.route, R.string.nav_settings, Icons.Default.Settings)
        )
}

private val CollapsedRailWidth = 72.dp
private val ExpandedRailWidth = 224.dp
private val RailHorizontalPadding = 10.dp

private fun lerpFloat(start: Float, stop: Float, fraction: Float): Float =
    start + (stop - start) * fraction

private class HorizontalClipShape(private val widthPx: Float) : Shape {
    override fun createOutline(
        size: Size,
        layoutDirection: LayoutDirection,
        density: Density
    ): Outline = Outline.Rectangle(
        Rect(0f, 0f, widthPx.coerceIn(0f, size.width), size.height)
    )
}

/**
 * Collapsible left-edge TV Navigation Rail. Expands smoothly when any rail item receives D-pad focus
 * using GPU-composited clipping and draw-phase updates without per-frame layout passes.
 */
@Composable
fun TvNavigationRail(
    currentRoute: String?,
    sourceUpdateCount: Int = 0,
    categoryOrder: List<String> = CategoryOrderPolicy.DEFAULT_ORDER,
    onNavigate: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val destinations = remember(categoryOrder) { buildOrderedDestinations(categoryOrder) }
    var isRailFocused by remember { mutableStateOf(false) }
    val expandProgressState = animateFloatAsState(
        targetValue = if (isRailFocused) 1f else 0f,
        animationSpec = tween(durationMillis = 160, easing = FastOutSlowInEasing),
        label = "railExpandProgress"
    )

    // Share the reveal timeline and draw directly over content without a full-screen fade layer.
    Spacer(
        Modifier.fillMaxSize().drawBehind {
            val progress = expandProgressState.value
            if (progress > 0f) drawRect(Color.Black.copy(alpha = 0.48f * progress))
        }
    )

    Box(
        modifier = modifier
            .fillMaxHeight()
            .width(CollapsedRailWidth)
            .onFocusChanged { isRailFocused = it.hasFocus }
            .focusGroup()
    ) {
        Box(
            modifier = Modifier
                .fillMaxHeight()
                .wrapContentWidth(align = Alignment.Start, unbounded = true)
                .width(ExpandedRailWidth)
                .graphicsLayer {
                    val visibleWidthPx = lerpFloat(
                        CollapsedRailWidth.toPx(),
                        ExpandedRailWidth.toPx(),
                        expandProgressState.value
                    )
                    clip = true
                    shape = HorizontalClipShape(visibleWidthPx)
                }
                .drawBehind {
                    val p = expandProgressState.value
                    val visibleWidthPx = lerpFloat(
                        CollapsedRailWidth.toPx(),
                        ExpandedRailWidth.toPx(),
                        p
                    )
                    val surfaceAlpha = lerpFloat(1f, 0.96f, p)
                    drawRect(
                        color = AtrisColors.RailSurface.copy(alpha = surfaceAlpha),
                        size = Size(visibleWidthPx, size.height)
                    )
                }
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .fillMaxHeight()
                    .padding(vertical = 20.dp, horizontal = RailHorizontalPadding),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                // Brand emblem (V4 Prism Motion)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 6.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    AtrisStreamLogo(
                        showTile = true,
                        modifier = Modifier.size(38.dp)
                    )
                    Text(
                        text = "AtrisStream",
                        color = AtrisColors.TextPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Clip,
                        modifier = Modifier.graphicsLayer {
                            val p = expandProgressState.value
                            alpha = ((p - 0.15f) / 0.85f).coerceIn(0f, 1f)
                            translationX = (1f - p) * (-8.dp.toPx())
                        }
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))

                destinations.forEach { dest ->
                    key(dest.route) {
                        val selected = currentRoute == dest.route
                        val badgeCount = if (dest.route == Screen.Resources.route) sourceUpdateCount else 0
                        RailItem(
                            destination = dest,
                            selected = selected,
                            expandProgressState = expandProgressState,
                            badgeCount = badgeCount,
                            onClick = { onNavigate(dest.route) }
                        )
                    }
                }
            }

            // Hairline right divider tracked to the animated visible edge
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .width(1.dp)
                    .graphicsLayer {
                        val visibleWidthPx = lerpFloat(
                            CollapsedRailWidth.toPx(),
                            ExpandedRailWidth.toPx(),
                            expandProgressState.value
                        )
                        translationX = visibleWidthPx - 1.dp.toPx()
                    }
                    .background(AtrisColors.CardBorder)
            )
        }
    }
}

@Composable
private fun RailItem(
    destination: NavDestination,
    selected: Boolean,
    expandProgressState: State<Float>,
    badgeCount: Int = 0,
    onClick: () -> Unit
) {
    var itemFocused by remember { mutableStateOf(false) }
    val hasBadge = badgeCount > 0
    val badgeText = if (badgeCount > 9) "9+" else badgeCount.toString()

    val bgColorState = animateColorAsState(
        targetValue = when {
            itemFocused -> AtrisColors.ActiveControl
            selected -> AtrisColors.ElevatedCard
            hasBadge -> AtrisColors.Warning.copy(alpha = 0.10f)
            else -> Color.Transparent
        },
        animationSpec = tween(durationMillis = 120),
        label = "railItemBg"
    )

    val contentColor = when {
        itemFocused -> AtrisColors.AccentCyan
        selected -> AtrisColors.TextPrimary
        hasBadge -> AtrisColors.Warning
        else -> AtrisColors.TextSecondary
    }

    val borderColor = when {
        itemFocused -> AtrisColors.AccentCyan
        hasBadge && !selected -> AtrisColors.Warning.copy(alpha = 0.35f)
        selected -> AtrisColors.CardBorder
        else -> Color.Transparent
    }
    val borderWidth = if (itemFocused) 1.5.dp else 1.dp

    Row(
        modifier = Modifier
            // Keep D-pad geometry clear of the first content column, even while expanded.
            .width(CollapsedRailWidth - RailHorizontalPadding * 2)
            .height(44.dp)
            .onFocusChanged { itemFocused = it.isFocused }
            .clickable(onClick = onClick)
            .wrapContentWidth(align = Alignment.Start, unbounded = true)
            .width(ExpandedRailWidth - RailHorizontalPadding * 2)
            .drawBehind {
                val p = expandProgressState.value
                val collapsedItemWidthPx = (CollapsedRailWidth - RailHorizontalPadding * 2).toPx()
                val pillWidthPx = lerpFloat(collapsedItemWidthPx, size.width, p)
                val cornerRadius = CornerRadius(10.dp.toPx())

                val bg = bgColorState.value
                if (bg != Color.Transparent) {
                    drawRoundRect(
                        color = bg,
                        size = Size(pillWidthPx, size.height),
                        cornerRadius = cornerRadius
                    )
                }

                if (borderColor != Color.Transparent) {
                    val strokePx = borderWidth.toPx()
                    val halfStroke = strokePx / 2f
                    drawRoundRect(
                        color = borderColor,
                        topLeft = Offset(halfStroke, halfStroke),
                        size = Size(pillWidthPx - strokePx, size.height - strokePx),
                        cornerRadius = cornerRadius,
                        style = Stroke(width = strokePx)
                    )
                }
            }
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Box(modifier = Modifier.size(26.dp), contentAlignment = Alignment.Center) {
            Icon(
                imageVector = destination.icon,
                contentDescription = stringResource(destination.labelRes),
                tint = contentColor,
                modifier = Modifier.size(22.dp)
            )
            if (hasBadge) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .graphicsLayer {
                            alpha = (1f - expandProgressState.value * 2.5f).coerceIn(0f, 1f)
                        }
                        .clip(CircleShape)
                        .background(AtrisColors.Warning)
                        .border(1.5.dp, AtrisColors.RailSurface, CircleShape)
                        .padding(horizontal = 4.dp, vertical = 1.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = badgeText,
                        color = AtrisColors.PrimaryCtaInk,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.ExtraBold
                    )
                }
            }
        }
        Text(
            text = stringResource(destination.labelRes),
            color = contentColor,
            fontSize = 14.sp,
            fontWeight = if (selected || itemFocused || hasBadge) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .graphicsLayer {
                    val p = expandProgressState.value
                    alpha = ((p - 0.15f) / 0.85f).coerceIn(0f, 1f)
                }
        )
        if (hasBadge) {
            Box(
                modifier = Modifier
                    .graphicsLayer {
                        val p = expandProgressState.value
                        alpha = ((p - 0.25f) / 0.75f).coerceIn(0f, 1f)
                    }
                    .clip(RoundedCornerShape(999.dp))
                    .background(AtrisColors.Warning)
                    .padding(horizontal = 7.dp, vertical = 2.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = badgeText,
                    color = AtrisColors.PrimaryCtaInk,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.ExtraBold
                )
            }
        }
    }
}
