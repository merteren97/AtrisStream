package com.atrishub.atrisstream.feature.player

import android.view.KeyEvent as AndroidKeyEvent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AspectRatio
import androidx.compose.material.icons.rounded.Audiotrack
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.FastForward
import androidx.compose.material.icons.rounded.FastRewind
import androidx.compose.material.icons.rounded.Forward10
import androidx.compose.material.icons.rounded.HighQuality
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Replay10
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material.icons.rounded.Subtitles
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.nativeKeyCode
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atrishub.atrisstream.core.model.PlayerLaunchArgs
import com.atrishub.atrisstream.core.model.StreamSource
import com.atrishub.atrisstream.core.model.SubtitleAppearance
import com.atrishub.atrisstream.core.model.SubtitleTrack

internal val LocalPlayerAccentColor = compositionLocalOf { Color(0xFF38BDF8) }

// Glass surface palette matching desktop v0.2.29 (1aaf01f) without heavy GPU blur
private val TabularNumStyle = TextStyle(fontFeatureSettings = "tnum")

private val GlassSurface = Color(0xDB0A0F17)       // rgba(10,15,23,.86)
private val GlassBorder = Color(0x24FFFFFF)        // #ffffff24
private val PanelBackground = Color(0xF510151E)    // #10151e
private val PillBackground = Color(0xCC171A21)
private val FocusedBackground = Color(0xFFF8FAFC)
private val FocusedContent = Color(0xFF07111B)

// TV 16:9 overscan safe margins (5% of 1920x1080 -> 48dp H / 27dp V)
internal val TvSafeHorizontal = 48.dp
internal val TvSafeVertical = 27.dp

private val TopScrimBrush = Brush.verticalGradient(
    listOf(Color(0xCC000000), Color.Transparent)
)
private val BottomScrimBrush = Brush.verticalGradient(
    listOf(Color.Transparent, Color(0xE0000000))
)

/**
 * TV D-pad focusable icon/text button with crisp high-contrast focus ring and 48dp min target.
 */
@Composable
fun TvPlayerButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    label: String? = null,
    isHighlighted: Boolean = false,
    enabled: Boolean = true,
    contentDescription: String? = label,
    onFocused: () -> Unit = {}
) {
    var isFocused by remember { mutableStateOf(false) }
    val accentColor = LocalPlayerAccentColor.current
    val bgColor = when {
        !enabled -> PillBackground.copy(alpha = 0.45f)
        isFocused -> FocusedBackground
        isHighlighted -> accentColor.copy(alpha = 0.22f)
        else -> GlassSurface
    }
    val contentColor = when {
        !enabled -> Color.White.copy(alpha = 0.4f)
        isFocused -> FocusedContent
        else -> Color(0xFFF8FAFC)
    }

    Row(
        modifier = modifier
            .height(48.dp)
            .widthIn(min = 48.dp)
            .scale(if (isFocused && enabled) 1.06f else 1.0f)
            .clip(RoundedCornerShape(14.dp))
            .background(bgColor)
            .border(
                width = if (isFocused) 2.5.dp else 1.dp,
                color = when {
                    !enabled -> Color.White.copy(alpha = 0.08f)
                    isFocused -> accentColor
                    isHighlighted -> accentColor.copy(alpha = 0.6f)
                    else -> GlassBorder
                },
                shape = RoundedCornerShape(14.dp)
            )
            .onFocusChanged {
                isFocused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .focusable(enabled = enabled)
            .clickable(
                enabled = enabled,
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick
            )
            .padding(horizontal = if (label != null) 14.dp else 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)
    ) {
        if (icon != null) {
            Icon(
                imageVector = icon,
                contentDescription = contentDescription,
                tint = contentColor,
                modifier = Modifier.size(21.dp)
            )
        }
        if (label != null) {
            Text(
                text = label,
                color = contentColor,
                fontSize = 14.sp,
                fontWeight = if (isFocused || isHighlighted) FontWeight.Bold else FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

/**
 * Circular accent play/pause control (primary focal anchor for Center/Dock/Rail layouts).
 */
@Composable
private fun TvPlayPauseCircleButton(
    isPlaying: Boolean,
    size: Dp,
    cornerRadius: Dp = size / 2,
    onClick: () -> Unit,
    onFocused: () -> Unit,
    modifier: Modifier = Modifier
) {
    var isFocused by remember { mutableStateOf(false) }
    val accentColor = LocalPlayerAccentColor.current
    val shape = RoundedCornerShape(cornerRadius)
    val bgColor = if (isFocused) Color.White else accentColor
    val iconColor = FocusedContent

    Box(
        modifier = modifier
            .size(size)
            .scale(if (isFocused) 1.09f else 1.0f)
            .clip(shape)
            .background(bgColor)
            .border(
                width = if (isFocused) 3.dp else 4.dp,
                color = if (isFocused) accentColor else Color.White.copy(alpha = 0.16f),
                shape = shape
            )
            .onFocusChanged {
                isFocused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .focusable()
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick
            ),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
            contentDescription = stringResource(
                if (isPlaying) R.string.player_pause else R.string.player_play
            ),
            tint = iconColor,
            modifier = Modifier.size(size * 0.48f)
        )
    }
}

/**
 * Circular/glass jump-10s transport button.
 */
@Composable
private fun TvJumpButton(
    isForward: Boolean,
    size: Dp = 54.dp,
    onClick: () -> Unit,
    onFocused: () -> Unit,
    modifier: Modifier = Modifier
) {
    var isFocused by remember { mutableStateOf(false) }
    val accentColor = LocalPlayerAccentColor.current
    Box(
        modifier = modifier
            .size(size)
            .scale(if (isFocused) 1.08f else 1.0f)
            .clip(CircleShape)
            .background(if (isFocused) FocusedBackground else GlassSurface)
            .border(
                width = if (isFocused) 2.5.dp else 1.dp,
                color = if (isFocused) accentColor else GlassBorder,
                shape = CircleShape
            )
            .onFocusChanged {
                isFocused = it.isFocused
                if (it.isFocused) onFocused()
            }
            .focusable()
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick
            ),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = if (isForward) Icons.Rounded.Forward10 else Icons.Rounded.Replay10,
            contentDescription = if (isForward) "+10s" else "-10s",
            tint = if (isFocused) FocusedContent else Color.White,
            modifier = Modifier.size(size * 0.50f)
        )
    }
}

@Composable
private fun PlayerTitleBlock(
    launchArgs: PlayerLaunchArgs,
    isLarge: Boolean = false,
    centered: Boolean = false,
    modifier: Modifier = Modifier
) {
    val accentColor = LocalPlayerAccentColor.current
    val baseTitle = remember(launchArgs.title) {
        launchArgs.title.substringBefore(" • S").trim().ifEmpty { launchArgs.title }
    }
    Column(
        modifier = modifier,
        horizontalAlignment = if (centered) Alignment.CenterHorizontally else Alignment.Start
    ) {
        Text(
            text = baseTitle,
            color = Color.White,
            fontSize = if (isLarge) 28.sp else 22.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
        if (launchArgs.seasonNumber != null && launchArgs.episodeNumber != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(top = 4.dp)
            ) {
                Text(
                    text = "S%02d • E%02d".format(launchArgs.seasonNumber, launchArgs.episodeNumber),
                    color = accentColor,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold
                )
            }
        }
    }
}

/**
 * Top bar showing Back button, optional title, active server/quality pill, and Playback Settings trigger.
 */
@Composable
fun PlayerTopBar(
    launchArgs: PlayerLaunchArgs,
    currentStream: StreamSource?,
    selectedQualityLabel: String,
    layout: PlayerLayout,
    activeDrawer: PlayerDrawerType,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit,
    onUserInteraction: () -> Unit,
    modifier: Modifier = Modifier,
    settingsFocusRequester: FocusRequester? = null
) {
    val accentColor = LocalPlayerAccentColor.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(TopScrimBrush)
            .padding(horizontal = TvSafeHorizontal, vertical = TvSafeVertical),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        TvPlayerButton(
            onClick = onBack,
            icon = Icons.AutoMirrored.Rounded.ArrowBack,
            label = stringResource(R.string.player_error_back),
            onFocused = onUserInteraction
        )

        if (layout != PlayerLayout.RAIL) {
            PlayerTitleBlock(
                launchArgs = launchArgs,
                centered = layout == PlayerLayout.DOCK,
                modifier = Modifier.weight(1f)
            )
        } else {
            Spacer(modifier = Modifier.weight(1f))
        }

        if (currentStream != null) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(24.dp))
                    .background(GlassSurface)
                    .border(1.dp, GlassBorder, RoundedCornerShape(24.dp))
                    .padding(horizontal = 14.dp, vertical = 9.dp)
            ) {
                Text(
                    text = "${currentStream.serverName} • $selectedQualityLabel",
                    color = Color.White,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1
                )
            }
        }

        if (layout != PlayerLayout.RAIL) {
            TvPlayerButton(
                onClick = onOpenSettings,
                icon = Icons.Rounded.Settings,
                contentDescription = stringResource(R.string.player_playback_settings),
                isHighlighted = activeDrawer == PlayerDrawerType.PLAYBACK_SETTINGS,
                onFocused = onUserInteraction,
                modifier = (if (settingsFocusRequester != null) Modifier.focusRequester(settingsFocusRequester) else Modifier)
                    .border(
                        width = 0.dp,
                        color = accentColor.copy(alpha = 0f),
                        shape = RoundedCornerShape(14.dp)
                    )
            )
        }
    }
}

/**
 * Recomposition-isolated seek bar leaf that reads live position/duration via lambdas
 * so 500ms position ticks never recompose TopBar, Rail, or Transport controls.
 */
@Composable
fun PlayerSeekBarSection(
    positionProvider: () -> Long,
    durationProvider: () -> Long,
    bufferedProvider: () -> Long,
    onSeekBy: (Long) -> Unit,
    onSeekTo: (Long) -> Unit,
    onUserInteraction: () -> Unit,
    modifier: Modifier = Modifier,
    focusRequester: FocusRequester? = null,
    rightTargetFocus: FocusRequester? = null
) {
    PlayerSeekBar(
        positionMs = positionProvider(),
        durationMs = durationProvider(),
        bufferedPositionMs = bufferedProvider(),
        onSeekBy = onSeekBy,
        onSeekTo = onSeekTo,
        onUserInteraction = onUserInteraction,
        modifier = modifier
            .let { if (focusRequester != null) it.focusRequester(focusRequester) else it }
            .let {
                if (rightTargetFocus != null) {
                    it.focusProperties { right = rightTargetFocus }
                } else {
                    it
                }
            }
    )
}

/**
 * Custom TV D-pad focusable seek bar with buffered indicator and tabular-nums elapsed/total time labels.
 */
@Composable
fun PlayerSeekBar(
    positionMs: Long,
    durationMs: Long,
    bufferedPositionMs: Long,
    onSeekBy: (Long) -> Unit,
    onUserInteraction: () -> Unit,
    modifier: Modifier = Modifier,
    onSeekTo: (Long) -> Unit = {}
) {
    var isFocused by remember { mutableStateOf(false) }
    val accentColor = LocalPlayerAccentColor.current
    val progress = if (durationMs > 0L) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
    val buffered = if (durationMs > 0L) (bufferedPositionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f

    Column(modifier = modifier.fillMaxWidth()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(30.dp)
                .pointerInput(durationMs) {
                    detectTapGestures { offset ->
                        if (durationMs > 0L && size.width > 0) {
                            val fraction = (offset.x / size.width).coerceIn(0f, 1f)
                            onUserInteraction()
                            onSeekTo((fraction * durationMs).toLong())
                        }
                    }
                }
                .pointerInput(durationMs) {
                    detectHorizontalDragGestures(
                        onDragStart = { offset ->
                            if (durationMs > 0L && size.width > 0) {
                                val fraction = (offset.x / size.width).coerceIn(0f, 1f)
                                onUserInteraction()
                                onSeekTo((fraction * durationMs).toLong())
                            }
                        },
                        onHorizontalDrag = { change, _ ->
                            change.consume()
                            if (durationMs > 0L && size.width > 0) {
                                val fraction = (change.position.x / size.width).coerceIn(0f, 1f)
                                onUserInteraction()
                                onSeekTo((fraction * durationMs).toLong())
                            }
                        }
                    )
                }
                .onFocusChanged {
                    isFocused = it.isFocused
                    if (it.isFocused) onUserInteraction()
                }
                .focusable()
                .onKeyEvent { event ->
                    if (event.type == KeyEventType.KeyDown) {
                        val step = when {
                            event.nativeKeyEvent.repeatCount >= 16 -> 60_000L
                            event.nativeKeyEvent.repeatCount >= 6 -> 30_000L
                            else -> 10_000L
                        }
                        when (event.key.nativeKeyCode) {
                            AndroidKeyEvent.KEYCODE_DPAD_LEFT -> {
                                onUserInteraction()
                                onSeekBy(-step)
                                true
                            }
                            AndroidKeyEvent.KEYCODE_DPAD_RIGHT -> {
                                onUserInteraction()
                                onSeekBy(step)
                                true
                            }
                            else -> false
                        }
                    } else {
                        false
                    }
                },
            contentAlignment = Alignment.CenterStart
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(if (isFocused) 9.dp else 5.dp)
                    .clip(RoundedCornerShape(5.dp))
                    .background(Color.White.copy(alpha = 0.26f))
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(buffered)
                        .fillMaxHeight()
                        .background(Color.White.copy(alpha = 0.45f))
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth(progress)
                        .fillMaxHeight()
                        .background(if (isFocused) Color.White else accentColor)
                )
            }

            if (isFocused) {
                Row(modifier = Modifier.fillMaxWidth()) {
                    if (progress > 0.01f) {
                        Spacer(modifier = Modifier.weight(progress.coerceAtMost(0.99f)))
                    }
                    Box(
                        modifier = Modifier
                            .size(18.dp)
                            .clip(CircleShape)
                            .background(Color.White)
                            .border(2.5.dp, accentColor, CircleShape)
                    )
                    if (progress < 0.99f) {
                        Spacer(modifier = Modifier.weight((1f - progress).coerceAtLeast(0.01f)))
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = PlayerMediaBuilder.formatTimeMs(positionMs),
                color = Color.White,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                style = TabularNumStyle
            )
            Text(
                text = PlayerMediaBuilder.formatTimeMs(durationMs),
                color = Color.White.copy(alpha = 0.78f),
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                style = TabularNumStyle
            )
        }
    }
}

/**
 * Full HUD overlay supporting the 3 TV-adapted layouts (`CENTER`, `DOCK`, `RAIL`).
 * Position ticker reads are strictly isolated inside [PlayerSeekBarSection].
 */
@Composable
fun PlayerHudOverlay(
    layout: PlayerLayout,
    launchArgs: PlayerLaunchArgs,
    playerState: AtrisPlayerState,
    selectedQualityLabel: String,
    hasNextEpisode: Boolean,
    activeDrawer: PlayerDrawerType,
    playPauseFocusRequester: FocusRequester,
    onOpenDrawer: (PlayerDrawerType) -> Unit,
    onNextEpisode: () -> Unit,
    onBack: () -> Unit,
    onUserInteraction: () -> Unit,
    modifier: Modifier = Modifier
) {
    val railTopFocus = remember { FocusRequester() }
    val seekBarFocus = remember { FocusRequester() }

    Box(modifier = modifier.fillMaxSize()) {
        // Top bar (always present; hides title/settings in Rail mode)
        PlayerTopBar(
            launchArgs = launchArgs,
            currentStream = playerState.currentStream,
            selectedQualityLabel = selectedQualityLabel,
            layout = layout,
            activeDrawer = activeDrawer,
            onBack = onBack,
            onOpenSettings = { onOpenDrawer(PlayerDrawerType.PLAYBACK_SETTINGS) },
            onUserInteraction = onUserInteraction,
            modifier = Modifier.align(Alignment.TopCenter)
        )

        when (layout) {
            PlayerLayout.CENTER -> {
                // Centered transport cluster
                Row(
                    modifier = Modifier.align(Alignment.Center),
                    horizontalArrangement = Arrangement.spacedBy(36.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TvJumpButton(
                        isForward = false,
                        size = 56.dp,
                        onClick = {
                            onUserInteraction()
                            playerState.seekBy(-10_000L)
                        },
                        onFocused = onUserInteraction
                    )
                    TvPlayPauseCircleButton(
                        isPlaying = playerState.isPlaying,
                        size = 82.dp,
                        onClick = {
                            onUserInteraction()
                            playerState.togglePlayPause()
                        },
                        onFocused = onUserInteraction,
                        modifier = Modifier.focusRequester(playPauseFocusRequester)
                    )
                    TvJumpButton(
                        isForward = true,
                        size = 56.dp,
                        onClick = {
                            onUserInteraction()
                            playerState.seekBy(10_000L)
                        },
                        onFocused = onUserInteraction
                    )
                }

                // Bottom seek bar + uncrowded action row
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(BottomScrimBrush)
                        .padding(horizontal = TvSafeHorizontal, vertical = TvSafeVertical),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    PlayerSeekBarSection(
                        positionProvider = { playerState.currentPositionMs },
                        durationProvider = { playerState.durationMs },
                        bufferedProvider = { playerState.bufferedPositionMs },
                        onSeekBy = { playerState.seekBy(it) },
                        onSeekTo = { playerState.seekTo(it) },
                        onUserInteraction = onUserInteraction,
                        focusRequester = seekBarFocus
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (hasNextEpisode) {
                                TvPlayerButton(
                                    onClick = {
                                        onUserInteraction()
                                        onNextEpisode()
                                    },
                                    icon = Icons.Rounded.SkipNext,
                                    label = stringResource(R.string.player_next),
                                    onFocused = onUserInteraction
                                )
                            }
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.ASPECT) },
                                icon = Icons.Rounded.AspectRatio,
                                contentDescription = stringResource(R.string.player_aspect),
                                isHighlighted = activeDrawer == PlayerDrawerType.ASPECT,
                                onFocused = onUserInteraction
                            )
                        }
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.SPEED) },
                                label = "${playerState.playbackSpeed}x",
                                isHighlighted = activeDrawer == PlayerDrawerType.SPEED,
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.QUALITY) },
                                icon = Icons.Rounded.HighQuality,
                                label = stringResource(R.string.player_quality),
                                isHighlighted = activeDrawer == PlayerDrawerType.QUALITY,
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.SUBTITLES) },
                                icon = Icons.Rounded.Subtitles,
                                label = stringResource(R.string.player_subtitles),
                                isHighlighted = isSubtitleDrawer(activeDrawer),
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.AUDIO) },
                                icon = Icons.Rounded.Audiotrack,
                                label = stringResource(R.string.player_audio),
                                isHighlighted = activeDrawer == PlayerDrawerType.AUDIO,
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.SERVERS) },
                                icon = Icons.Rounded.Dns,
                                label = stringResource(R.string.player_servers),
                                isHighlighted = activeDrawer == PlayerDrawerType.SERVERS,
                                onFocused = onUserInteraction
                            )
                        }
                    }
                }
            }

            PlayerLayout.DOCK -> {
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(BottomScrimBrush)
                        .padding(horizontal = TvSafeHorizontal, vertical = TvSafeVertical),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    // Floating rounded-26dp dock pill
                    Row(
                        modifier = Modifier
                            .widthIn(max = 980.dp)
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(26.dp))
                            .background(GlassSurface)
                            .border(1.dp, GlassBorder, RoundedCornerShape(26.dp))
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        // Left group: Next + Aspect
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (hasNextEpisode) {
                                TvPlayerButton(
                                    onClick = {
                                        onUserInteraction()
                                        onNextEpisode()
                                    },
                                    icon = Icons.Rounded.SkipNext,
                                    label = stringResource(R.string.player_next),
                                    onFocused = onUserInteraction
                                )
                            }
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.ASPECT) },
                                icon = Icons.Rounded.AspectRatio,
                                contentDescription = stringResource(R.string.player_aspect),
                                isHighlighted = activeDrawer == PlayerDrawerType.ASPECT,
                                onFocused = onUserInteraction
                            )
                        }

                        // Center transport
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TvJumpButton(
                                isForward = false,
                                size = 48.dp,
                                onClick = {
                                    onUserInteraction()
                                    playerState.seekBy(-10_000L)
                                },
                                onFocused = onUserInteraction
                            )
                            TvPlayPauseCircleButton(
                                isPlaying = playerState.isPlaying,
                                size = 56.dp,
                                cornerRadius = 16.dp,
                                onClick = {
                                    onUserInteraction()
                                    playerState.togglePlayPause()
                                },
                                onFocused = onUserInteraction,
                                modifier = Modifier.focusRequester(playPauseFocusRequester)
                            )
                            TvJumpButton(
                                isForward = true,
                                size = 48.dp,
                                onClick = {
                                    onUserInteraction()
                                    playerState.seekBy(10_000L)
                                },
                                onFocused = onUserInteraction
                            )
                        }

                        // Right group: icon-only drawer triggers
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.SPEED) },
                                label = "${playerState.playbackSpeed}x",
                                isHighlighted = activeDrawer == PlayerDrawerType.SPEED,
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.QUALITY) },
                                icon = Icons.Rounded.HighQuality,
                                contentDescription = stringResource(R.string.player_quality),
                                isHighlighted = activeDrawer == PlayerDrawerType.QUALITY,
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.SUBTITLES) },
                                icon = Icons.Rounded.Subtitles,
                                contentDescription = stringResource(R.string.player_subtitles),
                                isHighlighted = isSubtitleDrawer(activeDrawer),
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.AUDIO) },
                                icon = Icons.Rounded.Audiotrack,
                                contentDescription = stringResource(R.string.player_audio),
                                isHighlighted = activeDrawer == PlayerDrawerType.AUDIO,
                                onFocused = onUserInteraction
                            )
                            TvPlayerButton(
                                onClick = { onOpenDrawer(PlayerDrawerType.SERVERS) },
                                icon = Icons.Rounded.Dns,
                                contentDescription = stringResource(R.string.player_servers),
                                isHighlighted = activeDrawer == PlayerDrawerType.SERVERS,
                                onFocused = onUserInteraction
                            )
                        }
                    }

                    PlayerSeekBarSection(
                        positionProvider = { playerState.currentPositionMs },
                        durationProvider = { playerState.durationMs },
                        bufferedProvider = { playerState.bufferedPositionMs },
                        onSeekBy = { playerState.seekBy(it) },
                        onSeekTo = { playerState.seekTo(it) },
                        onUserInteraction = onUserInteraction,
                        modifier = Modifier.widthIn(max = 980.dp),
                        focusRequester = seekBarFocus
                    )
                }
            }

            PlayerLayout.RAIL -> {
                // Right-edge vertical 72dp floating icon pill
                Column(
                    modifier = Modifier
                        .align(Alignment.CenterEnd)
                        .padding(end = TvSafeHorizontal)
                        .width(72.dp)
                        .clip(RoundedCornerShape(24.dp))
                        .background(GlassSurface)
                        .border(1.dp, GlassBorder, RoundedCornerShape(24.dp))
                        .padding(vertical = 10.dp, horizontal = 8.dp)
                        .focusProperties { left = playPauseFocusRequester },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    TvPlayerButton(
                        onClick = { onOpenDrawer(PlayerDrawerType.PLAYBACK_SETTINGS) },
                        icon = Icons.Rounded.Settings,
                        contentDescription = stringResource(R.string.player_playback_settings),
                        isHighlighted = activeDrawer == PlayerDrawerType.PLAYBACK_SETTINGS,
                        onFocused = onUserInteraction,
                        modifier = Modifier.focusRequester(railTopFocus)
                    )
                    TvPlayerButton(
                        onClick = { onOpenDrawer(PlayerDrawerType.QUALITY) },
                        icon = Icons.Rounded.HighQuality,
                        contentDescription = stringResource(R.string.player_quality),
                        isHighlighted = activeDrawer == PlayerDrawerType.QUALITY,
                        onFocused = onUserInteraction
                    )
                    TvPlayerButton(
                        onClick = { onOpenDrawer(PlayerDrawerType.SUBTITLES) },
                        icon = Icons.Rounded.Subtitles,
                        contentDescription = stringResource(R.string.player_subtitles),
                        isHighlighted = isSubtitleDrawer(activeDrawer),
                        onFocused = onUserInteraction
                    )
                    TvPlayerButton(
                        onClick = { onOpenDrawer(PlayerDrawerType.AUDIO) },
                        icon = Icons.Rounded.Audiotrack,
                        contentDescription = stringResource(R.string.player_audio),
                        isHighlighted = activeDrawer == PlayerDrawerType.AUDIO,
                        onFocused = onUserInteraction
                    )
                    TvPlayerButton(
                        onClick = { onOpenDrawer(PlayerDrawerType.SERVERS) },
                        icon = Icons.Rounded.Dns,
                        contentDescription = stringResource(R.string.player_servers),
                        isHighlighted = activeDrawer == PlayerDrawerType.SERVERS,
                        onFocused = onUserInteraction
                    )
                    TvPlayerButton(
                        onClick = { onOpenDrawer(PlayerDrawerType.SPEED) },
                        icon = Icons.Rounded.Speed,
                        contentDescription = stringResource(R.string.player_speed),
                        isHighlighted = activeDrawer == PlayerDrawerType.SPEED,
                        onFocused = onUserInteraction
                    )
                    TvPlayerButton(
                        onClick = { onOpenDrawer(PlayerDrawerType.ASPECT) },
                        icon = Icons.Rounded.AspectRatio,
                        contentDescription = stringResource(R.string.player_aspect),
                        isHighlighted = activeDrawer == PlayerDrawerType.ASPECT,
                        onFocused = onUserInteraction
                    )
                }

                // Bottom-left large title + transport + seek bar stopping short of rail
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .fillMaxWidth()
                        .background(BottomScrimBrush)
                        .padding(
                            start = TvSafeHorizontal,
                            end = TvSafeHorizontal + 92.dp,
                            top = 18.dp,
                            bottom = TvSafeVertical
                        ),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    PlayerTitleBlock(launchArgs = launchArgs, isLarge = true)

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        TvPlayPauseCircleButton(
                            isPlaying = playerState.isPlaying,
                            size = 58.dp,
                            onClick = {
                                onUserInteraction()
                                playerState.togglePlayPause()
                            },
                            onFocused = onUserInteraction,
                            modifier = Modifier.focusRequester(playPauseFocusRequester)
                        )
                        TvJumpButton(
                            isForward = false,
                            size = 48.dp,
                            onClick = {
                                onUserInteraction()
                                playerState.seekBy(-10_000L)
                            },
                            onFocused = onUserInteraction
                        )
                        TvJumpButton(
                            isForward = true,
                            size = 48.dp,
                            onClick = {
                                onUserInteraction()
                                playerState.seekBy(10_000L)
                            },
                            onFocused = onUserInteraction,
                            modifier = if (!hasNextEpisode) {
                                Modifier.focusProperties { right = railTopFocus }
                            } else {
                                Modifier
                            }
                        )
                        if (hasNextEpisode) {
                            TvPlayerButton(
                                onClick = {
                                    onUserInteraction()
                                    onNextEpisode()
                                },
                                icon = Icons.Rounded.SkipNext,
                                label = stringResource(R.string.player_next),
                                onFocused = onUserInteraction,
                                modifier = Modifier.focusProperties { right = railTopFocus }
                            )
                        }
                    }

                    PlayerSeekBarSection(
                        positionProvider = { playerState.currentPositionMs },
                        durationProvider = { playerState.durationMs },
                        bufferedProvider = { playerState.bufferedPositionMs },
                        onSeekBy = { playerState.seekBy(it) },
                        onSeekTo = { playerState.seekTo(it) },
                        onUserInteraction = onUserInteraction,
                        focusRequester = seekBarFocus,
                        rightTargetFocus = railTopFocus
                    )
                }
            }
        }
    }
}

private fun isSubtitleDrawer(drawer: PlayerDrawerType): Boolean =
    drawer == PlayerDrawerType.SUBTITLES ||
        drawer == PlayerDrawerType.SUBTITLE_STYLE ||
        drawer == PlayerDrawerType.ADD_SUBTITLE_URL ||
        drawer == PlayerDrawerType.SUBTITLE_SEARCH

/**
 * 5-second auto-play next episode countdown overlay.
 */
@Composable
fun AutoPlayNextOverlay(
    secondsRemaining: Int,
    onPlayNow: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier
) {
    val playNowFocus = remember { FocusRequester() }
    val accentColor = LocalPlayerAccentColor.current
    LaunchedEffect(Unit) {
        runCatching { playNowFocus.requestFocus() }
    }

    Column(
        modifier = modifier
            .widthIn(min = 320.dp, max = 420.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(PanelBackground)
            .border(1.dp, GlassBorder, RoundedCornerShape(22.dp))
            .padding(22.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(
            text = stringResource(R.string.player_next_countdown_title),
            color = accentColor,
            fontSize = 13.sp,
            fontWeight = FontWeight.Bold
        )
        Text(
            text = stringResource(R.string.player_next_countdown_subtitle, secondsRemaining),
            color = Color.White,
            fontSize = 20.sp,
            fontWeight = FontWeight.Bold
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TvPlayerButton(
                onClick = onPlayNow,
                icon = Icons.Rounded.SkipNext,
                label = stringResource(R.string.player_play_now),
                isHighlighted = true,
                modifier = Modifier
                    .weight(1f)
                    .focusRequester(playNowFocus)
            )
            TvPlayerButton(
                onClick = onCancel,
                label = stringResource(R.string.player_sub_cancel)
            )
        }
    }
}

/**
 * Visual seek indicator shown briefly when seeking via D-pad / media keys while HUD is hidden.
 */
@Composable
fun SeekFeedbackOverlay(
    seekDeltaMs: Long?,
    modifier: Modifier = Modifier
) {
    AnimatedVisibility(
        visible = seekDeltaMs != null,
        enter = fadeIn(),
        exit = fadeOut(),
        modifier = modifier
    ) {
        val delta = seekDeltaMs ?: 0L
        val isForward = delta >= 0L
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(26.dp))
                .background(GlassSurface)
                .border(1.dp, GlassBorder, RoundedCornerShape(26.dp))
                .padding(horizontal = 22.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = if (isForward) Icons.Rounded.FastForward else Icons.Rounded.FastRewind,
                contentDescription = null,
                tint = Color.White
            )
            Text(
                text = if (isForward) "+${delta / 1000}s" else "${delta / 1000}s",
                color = Color.White,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                style = TabularNumStyle
            )
        }
    }
}

/**
 * Side modal drawer for Playback Settings, Quality, Subtitles, Subtitle Style,
 * External Subtitle URL, Servers, Audio, Playback Speed, and Aspect Mode.
 * Opens on the LEFT in [PlayerLayout.RAIL] mode (matching desktop v0.2.29).
 */
@Composable
fun PlayerSideDrawer(
    drawerType: PlayerDrawerType,
    playerState: AtrisPlayerState,
    layout: PlayerLayout,
    ambientVideo: Boolean,
    autoPlayNext: Boolean,
    preferredAudioLang: String,
    subtitleAppearance: SubtitleAppearance,
    isSearchingSubtitles: Boolean = false,
    externalSubtitleResults: List<SubtitleTrack> = emptyList(),
    externalSubtitleSearchLang: String = "tr",
    onUpdateLayout: (PlayerLayout) -> Unit,
    onUpdateAmbientVideo: (Boolean) -> Unit,
    onUpdateAutoPlayNext: (Boolean) -> Unit,
    onUpdatePreferredAudioLang: (String) -> Unit,
    onSearchExternalSubtitles: (String) -> Unit = {},
    onUpdateSubtitleAppearance: (SubtitleAppearance) -> Unit,
    onChangeDrawer: (PlayerDrawerType) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier
) {
    val firstItemFocus = remember { FocusRequester() }
    LaunchedEffect(drawerType) {
        if (drawerType != PlayerDrawerType.NONE && drawerType != PlayerDrawerType.ADD_SUBTITLE_URL) {
            runCatching { firstItemFocus.requestFocus() }
        }
    }

    Column(
        modifier = modifier
            .width(388.dp)
            .fillMaxHeight()
            .background(PanelBackground)
            .border(1.dp, GlassBorder)
            .padding(22.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // Drawer header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            val title = when (drawerType) {
                PlayerDrawerType.PLAYBACK_SETTINGS -> stringResource(R.string.player_drawer_playback_settings)
                PlayerDrawerType.QUALITY -> stringResource(R.string.player_drawer_quality)
                PlayerDrawerType.SUBTITLES -> stringResource(R.string.player_drawer_subtitles)
                PlayerDrawerType.SUBTITLE_STYLE -> stringResource(R.string.player_drawer_subtitle_style)
                PlayerDrawerType.ADD_SUBTITLE_URL -> stringResource(R.string.player_drawer_add_subtitle)
                PlayerDrawerType.SUBTITLE_SEARCH -> stringResource(R.string.player_drawer_search_subtitles)
                PlayerDrawerType.SERVERS -> stringResource(R.string.player_drawer_servers)
                PlayerDrawerType.AUDIO -> stringResource(R.string.player_drawer_audio)
                PlayerDrawerType.SPEED -> stringResource(R.string.player_drawer_speed)
                PlayerDrawerType.ASPECT -> stringResource(R.string.player_drawer_aspect)
                PlayerDrawerType.NONE -> ""
            }
            Text(
                text = title,
                color = Color.White,
                fontSize = 19.sp,
                fontWeight = FontWeight.Bold
            )
            TvPlayerButton(
                onClick = onClose,
                icon = Icons.Rounded.Close,
                contentDescription = stringResource(R.string.player_sub_cancel)
            )
        }

        when (drawerType) {
            PlayerDrawerType.PLAYBACK_SETTINGS -> {
                PlaybackSettingsContent(
                    layout = layout,
                    ambientVideo = ambientVideo,
                    isLowRamDevice = playerState.isLowRamDevice,
                    autoPlayNext = autoPlayNext,
                    preferredAudioLang = preferredAudioLang,
                    onUpdateLayout = onUpdateLayout,
                    onUpdateAmbientVideo = onUpdateAmbientVideo,
                    onUpdateAutoPlayNext = onUpdateAutoPlayNext,
                    onUpdatePreferredAudioLang = onUpdatePreferredAudioLang,
                    firstFocusRequester = firstItemFocus
                )
            }

            PlayerDrawerType.QUALITY -> {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    itemsIndexed(playerState.qualityOptions) { index, option ->
                        DrawerOptionRow(
                            label = option.label,
                            subtitle = if (!option.isAuto && option.bitrate > 0) {
                                "${option.bitrate / 1000} kbps"
                            } else null,
                            isSelected = option.id == playerState.selectedQualityId,
                            onClick = {
                                playerState.selectQuality(option)
                                onClose()
                            },
                            modifier = if (index == 0) Modifier.focusRequester(firstItemFocus) else Modifier
                        )
                    }
                }
            }

            PlayerDrawerType.SUBTITLES -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TvPlayerButton(
                        onClick = {
                            onSearchExternalSubtitles(externalSubtitleSearchLang)
                            onChangeDrawer(PlayerDrawerType.SUBTITLE_SEARCH)
                        },
                        icon = Icons.Rounded.Search,
                        label = stringResource(R.string.player_sub_search),
                        modifier = Modifier.weight(1f)
                    )
                    TvPlayerButton(
                        onClick = { onChangeDrawer(PlayerDrawerType.ADD_SUBTITLE_URL) },
                        icon = Icons.Rounded.Add,
                        label = stringResource(R.string.player_sub_add_url),
                        modifier = Modifier.weight(1f)
                    )
                    TvPlayerButton(
                        onClick = { onChangeDrawer(PlayerDrawerType.SUBTITLE_STYLE) },
                        icon = Icons.Rounded.Tune,
                        label = stringResource(R.string.player_sub_style),
                        modifier = Modifier.weight(1f)
                    )
                }
                val externalLabel = stringResource(R.string.player_sub_external)
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    itemsIndexed(playerState.textTracks) { index, track ->
                        DrawerOptionRow(
                            label = track.label,
                            subtitle = if (track.isExternal) externalLabel else track.language?.uppercase(),
                            isSelected = track.id == playerState.selectedTextTrackId,
                            onClick = {
                                playerState.selectTextTrack(track)
                                onClose()
                            },
                            modifier = if (index == 0) Modifier.focusRequester(firstItemFocus) else Modifier
                        )
                    }
                }
            }

            PlayerDrawerType.SUBTITLE_SEARCH -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("tr" to "TR", "en" to "EN", "all" to "*").forEach { (code, shortLabel) ->
                        TvPlayerButton(
                            onClick = { onSearchExternalSubtitles(code) },
                            label = shortLabel,
                            isHighlighted = externalSubtitleSearchLang == code,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
                when {
                    isSearchingSubtitles -> {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.padding(vertical = 12.dp)
                        ) {
                            CircularProgressIndicator(
                                color = LocalPlayerAccentColor.current,
                                modifier = Modifier.size(20.dp),
                                strokeWidth = 2.dp
                            )
                            Text(
                                text = stringResource(R.string.player_sub_searching),
                                color = Color.White.copy(alpha = 0.8f),
                                fontSize = 14.sp
                            )
                        }
                    }
                    externalSubtitleResults.isEmpty() -> {
                        Text(
                            text = stringResource(R.string.player_sub_search_empty),
                            color = Color.White.copy(alpha = 0.7f),
                            fontSize = 14.sp
                        )
                    }
                    else -> {
                        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            itemsIndexed(externalSubtitleResults) { index, track ->
                                DrawerOptionRow(
                                    label = track.label,
                                    subtitle = "${track.language.uppercase()} • ${track.format.name}",
                                    isSelected = false,
                                    onClick = {
                                        playerState.addExternalSubtitle(
                                            url = track.url,
                                            label = track.label,
                                            language = track.language
                                        )
                                        onClose()
                                    },
                                    modifier = if (index == 0) Modifier.focusRequester(firstItemFocus) else Modifier
                                )
                            }
                        }
                    }
                }
            }

            PlayerDrawerType.ADD_SUBTITLE_URL -> {
                AddSubtitleUrlContent(
                    onAdd = { url, label ->
                        playerState.addExternalSubtitle(url = url, label = label)
                        onClose()
                    },
                    onCancel = { onChangeDrawer(PlayerDrawerType.SUBTITLES) }
                )
            }

            PlayerDrawerType.SUBTITLE_STYLE -> {
                SubtitleStyleContent(
                    appearance = subtitleAppearance,
                    onUpdate = onUpdateSubtitleAppearance,
                    firstFocusRequester = firstItemFocus
                )
            }

            PlayerDrawerType.SERVERS -> {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    itemsIndexed(playerState.streams) { index, stream ->
                        DrawerOptionRow(
                            label = stream.serverName,
                            subtitle = "${stream.quality} • ${stream.format.name}",
                            isSelected = index == playerState.currentStreamIndex,
                            onClick = {
                                playerState.switchServer(index)
                                onClose()
                            },
                            modifier = if (index == 0) Modifier.focusRequester(firstItemFocus) else Modifier
                        )
                    }
                }
            }

            PlayerDrawerType.AUDIO -> {
                if (playerState.audioTracks.isEmpty()) {
                    Text(
                        text = stringResource(R.string.player_no_audio_tracks),
                        color = Color.White.copy(alpha = 0.7f),
                        fontSize = 14.sp
                    )
                } else {
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        itemsIndexed(playerState.audioTracks) { index, track ->
                            DrawerOptionRow(
                                label = track.label,
                                subtitle = track.language?.uppercase(),
                                isSelected = track.id == playerState.selectedAudioTrackId,
                                onClick = {
                                    playerState.selectAudioTrack(track)
                                    onClose()
                                },
                                modifier = if (index == 0) Modifier.focusRequester(firstItemFocus) else Modifier
                            )
                        }
                    }
                }
            }

            PlayerDrawerType.SPEED -> {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    itemsIndexed(PLAYBACK_SPEED_OPTIONS) { index, (speed, label) ->
                        DrawerOptionRow(
                            label = label,
                            subtitle = null,
                            isSelected = playerState.playbackSpeed == speed,
                            onClick = {
                                playerState.setSpeed(speed)
                                onClose()
                            },
                            modifier = if (index == 0) Modifier.focusRequester(firstItemFocus) else Modifier
                        )
                    }
                }
            }

            PlayerDrawerType.ASPECT -> {
                val aspectOptions = listOf(
                    PlayerAspectMode.FIT to stringResource(R.string.player_aspect_fit),
                    PlayerAspectMode.FILL to stringResource(R.string.player_aspect_fill),
                    PlayerAspectMode.ZOOM to stringResource(R.string.player_aspect_zoom)
                )
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    itemsIndexed(aspectOptions) { index, (mode, label) ->
                        DrawerOptionRow(
                            label = label,
                            subtitle = null,
                            isSelected = playerState.aspectMode == mode,
                            onClick = {
                                playerState.selectAspectMode(mode)
                                onClose()
                            },
                            modifier = if (index == 0) Modifier.focusRequester(firstItemFocus) else Modifier
                        )
                    }
                }
            }

            PlayerDrawerType.NONE -> Unit
        }
    }
}

@Composable
private fun PlaybackSettingsContent(
    layout: PlayerLayout,
    ambientVideo: Boolean,
    isLowRamDevice: Boolean,
    autoPlayNext: Boolean,
    preferredAudioLang: String,
    onUpdateLayout: (PlayerLayout) -> Unit,
    onUpdateAmbientVideo: (Boolean) -> Unit,
    onUpdateAutoPlayNext: (Boolean) -> Unit,
    onUpdatePreferredAudioLang: (String) -> Unit,
    firstFocusRequester: FocusRequester
) {
    Column(
        modifier = Modifier.verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // Control layout picker with drawn glyphs
        Text(
            text = stringResource(R.string.player_layout_label),
            color = Color(0xFFBAC4D2),
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            listOf(
                PlayerLayout.CENTER to stringResource(R.string.player_layout_center),
                PlayerLayout.DOCK to stringResource(R.string.player_layout_dock),
                PlayerLayout.RAIL to stringResource(R.string.player_layout_rail)
            ).forEachIndexed { index, (option, label) ->
                LayoutChoiceCard(
                    layout = option,
                    label = label,
                    selected = layout == option,
                    onClick = { onUpdateLayout(option) },
                    modifier = Modifier
                        .weight(1f)
                        .let { if (index == 0) it.focusRequester(firstFocusRequester) else it }
                )
            }
        }

        // Ambient lighting toggle
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            ToggleOptionRow(
                icon = Icons.Rounded.AutoAwesome,
                label = stringResource(R.string.player_ambient_video),
                checked = !isLowRamDevice && ambientVideo,
                enabled = !isLowRamDevice,
                onClick = { if (!isLowRamDevice) onUpdateAmbientVideo(!ambientVideo) }
            )
            Text(
                text = stringResource(
                    if (isLowRamDevice) R.string.player_ambient_low_ram else R.string.player_ambient_hint
                ),
                color = Color(0xFFA9B4C4),
                fontSize = 12.sp,
                modifier = Modifier.padding(start = 6.dp)
            )
        }

        // Auto-play next episode toggle
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            ToggleOptionRow(
                icon = Icons.Rounded.SkipNext,
                label = stringResource(R.string.player_auto_play_next),
                checked = autoPlayNext,
                enabled = true,
                onClick = { onUpdateAutoPlayNext(!autoPlayNext) }
            )
            Text(
                text = stringResource(R.string.player_auto_play_hint),
                color = Color(0xFFA9B4C4),
                fontSize = 12.sp,
                modifier = Modifier.padding(start = 6.dp)
            )
        }

        // Preferred audio language selector
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = stringResource(R.string.player_audio_pref),
                color = Color(0xFFBAC4D2),
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold
            )
            Text(
                text = stringResource(R.string.player_audio_pref_hint),
                color = Color(0xFFA9B4C4),
                fontSize = 12.sp
            )
            AUDIO_LANGUAGE_CODES.forEach { code ->
                DrawerOptionRow(
                    label = audioPreferenceLabel(code),
                    subtitle = code.takeIf { it.length == 2 }?.uppercase(),
                    isSelected = preferredAudioLang.equals(code, ignoreCase = true),
                    onClick = { onUpdatePreferredAudioLang(code) }
                )
            }
        }
    }
}

@Composable
private fun audioPreferenceLabel(code: String): String = when (code.lowercase()) {
    "" -> stringResource(R.string.player_audio_source_default)
    "original" -> stringResource(R.string.player_audio_original)
    "dub" -> stringResource(R.string.player_audio_dub)
    "tr" -> stringResource(R.string.player_lang_tr)
    "en" -> stringResource(R.string.player_lang_en)
    "ja" -> stringResource(R.string.player_lang_ja)
    "de" -> stringResource(R.string.player_lang_de)
    "fr" -> stringResource(R.string.player_lang_fr)
    "es" -> stringResource(R.string.player_lang_es)
    "ko" -> stringResource(R.string.player_lang_ko)
    else -> code.uppercase()
}

@Composable
private fun LayoutChoiceCard(
    layout: PlayerLayout,
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    var isFocused by remember { mutableStateOf(false) }
    val accentColor = LocalPlayerAccentColor.current
    val fgColor = when {
        isFocused -> FocusedContent
        selected -> accentColor
        else -> Color.White
    }
    val bgColor = when {
        isFocused -> FocusedBackground
        selected -> accentColor.copy(alpha = 0.14f)
        else -> Color(0x0DFFFFFF)
    }

    Column(
        modifier = modifier
            .scale(if (isFocused) 1.04f else 1f)
            .clip(RoundedCornerShape(14.dp))
            .background(bgColor)
            .border(
                width = if (isFocused) 2.5.dp else 1.dp,
                color = when {
                    isFocused -> accentColor
                    selected -> accentColor
                    else -> GlassBorder
                },
                shape = RoundedCornerShape(14.dp)
            )
            .onFocusChanged { isFocused = it.isFocused }
            .focusable()
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick
            )
            .padding(vertical = 12.dp, horizontal = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Canvas(modifier = Modifier.size(width = 52.dp, height = 32.dp)) {
            drawRoundRect(
                color = fgColor,
                cornerRadius = CornerRadius(5.dp.toPx(), 5.dp.toPx()),
                style = Stroke(width = 1.5.dp.toPx())
            )
            val w = size.width
            val h = size.height
            when (layout) {
                PlayerLayout.CENTER -> {
                    // Bottom seek bar
                    drawRoundRect(
                        color = fgColor,
                        topLeft = Offset(4.dp.toPx(), h - 6.dp.toPx()),
                        size = Size(w - 8.dp.toPx(), 2.dp.toPx()),
                        cornerRadius = CornerRadius(2.dp.toPx())
                    )
                    // Center play dot + side jump dots
                    drawCircle(fgColor, radius = 4.5.dp.toPx(), center = Offset(w / 2f, h * 0.44f))
                    drawCircle(fgColor, radius = 2.dp.toPx(), center = Offset(w * 0.24f, h * 0.44f))
                    drawCircle(fgColor, radius = 2.dp.toPx(), center = Offset(w * 0.76f, h * 0.44f))
                }
                PlayerLayout.DOCK -> {
                    // Bottom pill dock
                    drawRoundRect(
                        color = fgColor.copy(alpha = 0.45f),
                        topLeft = Offset(4.dp.toPx(), h - 12.dp.toPx()),
                        size = Size(w - 8.dp.toPx(), 8.dp.toPx()),
                        cornerRadius = CornerRadius(4.dp.toPx())
                    )
                    drawCircle(fgColor, radius = 3.5.dp.toPx(), center = Offset(w / 2f, h - 8.dp.toPx()))
                }
                PlayerLayout.RAIL -> {
                    // Right rail
                    drawRoundRect(
                        color = fgColor,
                        topLeft = Offset(w - 8.dp.toPx(), 5.dp.toPx()),
                        size = Size(4.dp.toPx(), h - 14.dp.toPx()),
                        cornerRadius = CornerRadius(2.dp.toPx())
                    )
                    // Bottom-left play + seek bar
                    drawCircle(fgColor, radius = 4.dp.toPx(), center = Offset(10.dp.toPx(), h - 11.dp.toPx()))
                    drawRoundRect(
                        color = fgColor,
                        topLeft = Offset(4.dp.toPx(), h - 5.dp.toPx()),
                        size = Size(w - 14.dp.toPx(), 2.dp.toPx()),
                        cornerRadius = CornerRadius(2.dp.toPx())
                    )
                }
            }
        }
        Text(
            text = label,
            color = fgColor,
            fontSize = 12.sp,
            fontWeight = if (selected || isFocused) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun ToggleOptionRow(
    icon: ImageVector,
    label: String,
    checked: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    var isFocused by remember { mutableStateOf(false) }
    val accentColor = LocalPlayerAccentColor.current
    val textColor = if (isFocused && enabled) FocusedContent else Color(0xFFF8FAFC)
    val bgColor = when {
        !enabled -> PillBackground.copy(alpha = 0.45f)
        isFocused -> FocusedBackground
        checked -> accentColor.copy(alpha = 0.16f)
        else -> PillBackground
    }

    Row(
        modifier = modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.55f)
            .clip(RoundedCornerShape(12.dp))
            .background(bgColor)
            .border(
                width = if (isFocused) 2.5.dp else 1.dp,
                color = when {
                    isFocused && enabled -> accentColor
                    checked -> accentColor.copy(alpha = 0.55f)
                    else -> GlassBorder
                },
                shape = RoundedCornerShape(12.dp)
            )
            .onFocusChanged { isFocused = it.isFocused }
            .focusable(enabled = enabled)
            .clickable(
                enabled = enabled,
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick
            )
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (checked && !(isFocused && enabled)) accentColor else textColor,
            modifier = Modifier.size(20.dp)
        )
        Text(
            text = label,
            color = textColor,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.weight(1f)
        )
        Text(
            text = stringResource(if (checked) R.string.player_on else R.string.player_off),
            color = if (checked && !(isFocused && enabled)) accentColor else textColor.copy(alpha = 0.78f),
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold
        )
    }
}

@Composable
private fun DrawerOptionRow(
    label: String,
    subtitle: String?,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    var isFocused by remember { mutableStateOf(false) }
    val accentColor = LocalPlayerAccentColor.current
    val bgColor = when {
        isFocused -> FocusedBackground
        isSelected -> accentColor.copy(alpha = 0.22f)
        else -> PillBackground
    }
    val textColor = if (isFocused) FocusedContent else Color(0xFFF8FAFC)

    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(bgColor)
            .border(
                width = if (isFocused) 2.5.dp else 1.dp,
                color = when {
                    isFocused -> accentColor
                    isSelected -> accentColor.copy(alpha = 0.55f)
                    else -> Color.White.copy(alpha = 0.12f)
                },
                shape = RoundedCornerShape(12.dp)
            )
            .onFocusChanged { isFocused = it.isFocused }
            .focusable()
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onClick
            )
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = label,
                color = textColor,
                fontSize = 15.sp,
                fontWeight = if (isSelected || isFocused) FontWeight.Bold else FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    color = textColor.copy(alpha = 0.72f),
                    fontSize = 12.sp
                )
            }
        }
        if (isSelected) {
            Icon(
                imageVector = Icons.Rounded.Check,
                contentDescription = stringResource(R.string.player_selected),
                tint = textColor,
                modifier = Modifier.size(18.dp)
            )
        }
    }
}

@Composable
private fun AddSubtitleUrlContent(
    onAdd: (url: String, label: String) -> Unit,
    onCancel: () -> Unit
) {
    val defaultExternalLabel = stringResource(R.string.player_sub_external)
    var urlText by remember { mutableStateOf("") }
    var labelText by remember(defaultExternalLabel) { mutableStateOf(defaultExternalLabel) }
    val urlFocus = remember { FocusRequester() }
    val accentColor = LocalPlayerAccentColor.current
    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = Color.White,
        unfocusedTextColor = Color.White,
        focusedBorderColor = accentColor,
        unfocusedBorderColor = Color.White.copy(alpha = 0.25f),
        focusedLabelColor = accentColor,
        unfocusedLabelColor = Color.White.copy(alpha = 0.7f)
    )

    LaunchedEffect(Unit) {
        runCatching { urlFocus.requestFocus() }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(
            value = urlText,
            onValueChange = { urlText = it },
            label = { Text(stringResource(R.string.player_sub_url_label)) },
            singleLine = true,
            colors = fieldColors,
            modifier = Modifier
                .fillMaxWidth()
                .focusRequester(urlFocus)
        )
        OutlinedTextField(
            value = labelText,
            onValueChange = { labelText = it },
            label = { Text(stringResource(R.string.player_sub_name_label)) },
            singleLine = true,
            colors = fieldColors,
            modifier = Modifier.fillMaxWidth()
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TvPlayerButton(
                onClick = { if (urlText.isNotBlank()) onAdd(urlText, labelText) },
                icon = Icons.Rounded.Add,
                label = stringResource(R.string.player_sub_add_load),
                isHighlighted = urlText.isNotBlank(),
                modifier = Modifier.weight(1f)
            )
            TvPlayerButton(
                onClick = onCancel,
                label = stringResource(R.string.player_sub_cancel)
            )
        }
    }
}

@Composable
private fun SubtitleStyleContent(
    appearance: SubtitleAppearance,
    onUpdate: (SubtitleAppearance) -> Unit,
    firstFocusRequester: FocusRequester
) {
    Column(
        modifier = Modifier.verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(Color(0xFF111318))
                .border(1.dp, Color.White.copy(alpha = 0.10f), RoundedCornerShape(10.dp))
                .padding(16.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = stringResource(R.string.player_sub_preview),
                color = Color(appearance.textColorArgb),
                fontSize = appearance.fontSizeSp.sp,
                modifier = Modifier
                    .background(Color(appearance.backgroundColorArgb), RoundedCornerShape(4.dp))
                    .padding(horizontal = 8.dp, vertical = 2.dp)
            )
        }

        Text(
            text = stringResource(R.string.player_sub_font_size, appearance.fontSizeSp.toInt()),
            color = Color.White,
            fontSize = 14.sp
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TvPlayerButton(
                onClick = {
                    val next = (appearance.fontSizeSp - 2f).coerceAtLeast(14f)
                    onUpdate(appearance.copy(fontSizeSp = next))
                },
                label = stringResource(R.string.player_sub_smaller),
                modifier = Modifier
                    .weight(1f)
                    .focusRequester(firstFocusRequester)
            )
            TvPlayerButton(
                onClick = {
                    val next = (appearance.fontSizeSp + 2f).coerceAtMost(36f)
                    onUpdate(appearance.copy(fontSizeSp = next))
                },
                label = stringResource(R.string.player_sub_larger),
                modifier = Modifier.weight(1f)
            )
        }

        Text(stringResource(R.string.player_sub_background), color = Color.White, fontSize = 14.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TvPlayerButton(
                onClick = { onUpdate(appearance.copy(backgroundColorArgb = 0x00000000L)) },
                label = stringResource(R.string.player_sub_bg_none),
                isHighlighted = appearance.backgroundColorArgb == 0x00000000L,
                modifier = Modifier.weight(1f)
            )
            TvPlayerButton(
                onClick = { onUpdate(appearance.copy(backgroundColorArgb = 0x80000000L)) },
                label = stringResource(R.string.player_sub_bg_semi),
                isHighlighted = appearance.backgroundColorArgb == 0x80000000L,
                modifier = Modifier.weight(1f)
            )
            TvPlayerButton(
                onClick = { onUpdate(appearance.copy(backgroundColorArgb = 0xE6000000L)) },
                label = stringResource(R.string.player_sub_bg_solid),
                isHighlighted = appearance.backgroundColorArgb == 0xE6000000L,
                modifier = Modifier.weight(1f)
            )
        }

        Text(stringResource(R.string.player_sub_text_color), color = Color.White, fontSize = 14.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TvPlayerButton(
                onClick = { onUpdate(appearance.copy(textColorArgb = 0xFFFFFFFFL)) },
                label = stringResource(R.string.player_sub_color_white),
                isHighlighted = appearance.textColorArgb == 0xFFFFFFFFL,
                modifier = Modifier.weight(1f)
            )
            TvPlayerButton(
                onClick = { onUpdate(appearance.copy(textColorArgb = 0xFFFFEB3BL)) },
                label = stringResource(R.string.player_sub_color_yellow),
                isHighlighted = appearance.textColorArgb == 0xFFFFEB3BL,
                modifier = Modifier.weight(1f)
            )
        }

        Text(
            text = stringResource(R.string.player_sub_bottom_offset, appearance.bottomOffsetPct.toInt()),
            color = Color.White,
            fontSize = 14.sp
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TvPlayerButton(
                onClick = {
                    val next = (appearance.bottomOffsetPct - 2f).coerceAtLeast(2f)
                    onUpdate(appearance.copy(bottomOffsetPct = next))
                },
                label = "↓ (-2%)",
                modifier = Modifier.weight(1f)
            )
            TvPlayerButton(
                onClick = {
                    val next = (appearance.bottomOffsetPct + 2f).coerceAtMost(24f)
                    onUpdate(appearance.copy(bottomOffsetPct = next))
                },
                label = "↑ (+2%)",
                modifier = Modifier.weight(1f)
            )
        }
    }
}
