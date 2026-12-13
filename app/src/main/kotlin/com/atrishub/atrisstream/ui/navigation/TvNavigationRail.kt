package com.atrishub.atrisstream.ui.navigation

import androidx.annotation.StringRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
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

/**
 * Collapsible left-edge TV Navigation Rail. Expands smoothly when any rail item receives D-pad focus.
 */
@Composable
fun TvNavigationRail(
    currentRoute: String?,
    sourceUpdateCount: Int = 0,
    categoryOrder: List<String> = CategoryOrderPolicy.DEFAULT_ORDER,
    onExpandedChange: (Boolean) -> Unit = {},
    onNavigate: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val destinations = remember(categoryOrder) { buildOrderedDestinations(categoryOrder) }
    var isRailFocused by remember { mutableStateOf(false) }
    val railWidth by animateDpAsState(
        targetValue = if (isRailFocused) 224.dp else 72.dp,
        animationSpec = tween(durationMillis = 160),
        label = "railWidth"
    )

    Row(
        modifier = modifier
            .fillMaxHeight()
            .width(railWidth)
            .background(AtrisColors.RailSurface.copy(alpha = if (isRailFocused) 0.96f else 1f))
            .onFocusChanged {
                isRailFocused = it.hasFocus
                onExpandedChange(it.hasFocus)
            }
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxHeight()
                .padding(vertical = 20.dp, horizontal = 10.dp),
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
                if (isRailFocused) {
                    Text(
                        text = "AtrisStream",
                        color = AtrisColors.TextPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Clip
                    )
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            destinations.forEach { dest ->
                val selected = currentRoute == dest.route
                val badgeCount = if (dest.route == Screen.Resources.route) sourceUpdateCount else 0
                RailItem(
                    destination = dest,
                    selected = selected,
                    expanded = isRailFocused,
                    badgeCount = badgeCount,
                    onClick = { onNavigate(dest.route) }
                )
            }
        }

        // Hairline right divider
        Box(
            modifier = Modifier
                .fillMaxHeight()
                .width(1.dp)
                .background(AtrisColors.CardBorder)
        )
    }
}

@Composable
private fun RailItem(
    destination: NavDestination,
    selected: Boolean,
    expanded: Boolean,
    badgeCount: Int = 0,
    onClick: () -> Unit
) {
    var itemFocused by remember { mutableStateOf(false) }
    val hasBadge = badgeCount > 0
    val badgeText = if (badgeCount > 9) "9+" else badgeCount.toString()

    val bgColor by animateColorAsState(
        targetValue = when {
            itemFocused -> AtrisColors.ActiveControl
            selected -> AtrisColors.ElevatedCard
            hasBadge -> AtrisColors.Warning.copy(alpha = 0.10f)
            else -> Color.Transparent
        },
        label = "railItemBg"
    )

    val contentColor = when {
        itemFocused -> AtrisColors.AccentCyan
        selected -> AtrisColors.TextPrimary
        hasBadge -> AtrisColors.Warning
        else -> AtrisColors.TextSecondary
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(bgColor)
            .then(
                when {
                    itemFocused -> Modifier.border(1.5.dp, AtrisColors.AccentCyan, RoundedCornerShape(10.dp))
                    hasBadge && !selected -> Modifier.border(1.dp, AtrisColors.Warning.copy(alpha = 0.35f), RoundedCornerShape(10.dp))
                    selected -> Modifier.border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(10.dp))
                    else -> Modifier
                }
            )
            .onFocusChanged { itemFocused = it.isFocused }
            .focusable()
            .clickable(onClick = onClick)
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
            if (!expanded && hasBadge) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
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
        if (expanded) {
            Text(
                text = stringResource(destination.labelRes),
                color = contentColor,
                fontSize = 14.sp,
                fontWeight = if (selected || itemFocused || hasBadge) FontWeight.SemiBold else FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            if (hasBadge) {
                Box(
                    modifier = Modifier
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
}
