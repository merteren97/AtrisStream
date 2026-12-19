package com.atrishub.atrisstream.feature.player

import android.graphics.Color as AndroidColor
import android.util.TypedValue
import android.view.KeyEvent as AndroidKeyEvent
import androidx.annotation.OptIn
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.nativeKeyCode
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.PlayerLaunchArgs
import com.atrishub.atrisstream.core.model.StreamResult
import com.atrishub.atrisstream.core.model.SubtitleAppearance
import com.atrishub.atrisstream.core.model.SubtitleTrack
import kotlinx.coroutines.delay
import okhttp3.OkHttpClient

/**
 * Full-screen Android TV Media3 video player screen with three v0.2.29-parity HUD layouts
 * (`CENTER`, `DOCK`, `RAIL`), low-RAM-safe ambient edge bars, playback preferences drawer,
 * dynamic quality/subtitle/audio/server/speed/aspect drawers, and 5-second auto-play next countdown.
 */
@OptIn(UnstableApi::class)
@Composable
fun AtrisPlayerScreen(
    launchArgs: PlayerLaunchArgs,
    streamResult: StreamResult?,
    isLoadingStreams: Boolean,
    streamError: String?,
    okHttpClient: OkHttpClient,
    subtitleAppearance: SubtitleAppearance,
    accentColor: Color = Color(0xFF38BDF8),
    preferredQuality: String = "Auto",
    preferredSubtitleLang: String = "tr",
    playerLayout: PlayerLayout = PlayerLayout.CENTER,
    ambientVideo: Boolean = false,
    autoPlayNext: Boolean = true,
    preferredAudioLang: String = "",
    hasNextEpisode: Boolean = false,
    isSearchingSubtitles: Boolean = false,
    externalSubtitleResults: List<SubtitleTrack> = emptyList(),
    externalSubtitleSearchLang: String = "tr",
    onSearchExternalSubtitles: (String) -> Unit = {},
    onRememberSubtitleLang: (String) -> Unit = {},
    onUpdatePlayerLayout: (PlayerLayout) -> Unit = {},
    onUpdateAmbientVideo: (Boolean) -> Unit = {},
    onUpdateAutoPlayNext: (Boolean) -> Unit = {},
    onUpdatePreferredAudioLang: (String) -> Unit = {},
    onUpdateSubtitleAppearance: (SubtitleAppearance) -> Unit,
    onProgressUpdate: (positionMs: Long, durationMs: Long) -> Unit,
    onRetryLoadStreams: () -> Unit,
    onNextEpisode: () -> Unit = {},
    onBack: () -> Unit,
    onPlaybackEnded: (positionMs: Long, durationMs: Long) -> Unit = { _, _ -> }
) {
    val context = LocalContext.current
    val playerState = remember(okHttpClient) {
        AtrisPlayerState(context = context, okHttpClient = okHttpClient)
    }

    val latestProgressCallback by rememberUpdatedState(onProgressUpdate)
    val latestOnPlaybackEnded by rememberUpdatedState(onPlaybackEnded)
    val latestOnBack by rememberUpdatedState(onBack)
    val latestOnRememberSubtitleLang by rememberUpdatedState(onRememberSubtitleLang)
    val latestOnUpdatePreferredAudioLang by rememberUpdatedState(onUpdatePreferredAudioLang)
    val latestOnNextEpisode by rememberUpdatedState(onNextEpisode)
    val latestAutoPlayNext by rememberUpdatedState(autoPlayNext)
    val latestHasNextEpisode by rememberUpdatedState(hasNextEpisode)
    val latestIsLoading by rememberUpdatedState(isLoadingStreams)
    val latestStreamResult by rememberUpdatedState(streamResult)

    var isHudVisible by remember { mutableStateOf(true) }
    var activeDrawer by remember { mutableStateOf(PlayerDrawerType.NONE) }
    var lastInteractionTick by remember { mutableLongStateOf(0L) }
    var seekFeedbackDeltaMs by remember { mutableStateOf<Long?>(null) }
    var nextCountdownSec by remember { mutableIntStateOf(0) }

    val rootFocusRequester = remember { FocusRequester() }
    val playPauseFocusRequester = remember { FocusRequester() }

    fun wakeHud() {
        isHudVisible = true
        lastInteractionTick++
    }

    // Load streams when streamResult arrives or clear playback when switching episodes
    LaunchedEffect(streamResult) {
        nextCountdownSec = 0
        if (streamResult != null) {
            playerState.loadStreamResult(
                streamResult = streamResult,
                resumePositionMs = launchArgs.resumePositionMs,
                preferredQuality = preferredQuality,
                preferredSubtitleLang = preferredSubtitleLang,
                preferredAudioLang = preferredAudioLang,
                isAnime = launchArgs.type == MediaType.ANIME
            )
        } else {
            playerState.clearPlayback()
        }
    }

    // Auto-play next episode countdown
    LaunchedEffect(nextCountdownSec) {
        if (nextCountdownSec > 0) {
            delay(1_000L)
            if (nextCountdownSec == 1) {
                nextCountdownSec = 0
                latestOnNextEpisode()
            } else {
                nextCountdownSec -= 1
            }
        }
    }

    // Auto-hide HUD after 5 seconds when playing and no drawer/countdown is open
    LaunchedEffect(isHudVisible, playerState.isPlaying, activeDrawer, nextCountdownSec, lastInteractionTick) {
        if (isHudVisible && playerState.isPlaying && activeDrawer == PlayerDrawerType.NONE && nextCountdownSec == 0) {
            delay(5_000L)
            isHudVisible = false
            runCatching { rootFocusRequester.requestFocus() }
        }
    }

    // Request focus on Play/Pause when HUD opens without a drawer or when layout changes
    LaunchedEffect(isHudVisible, activeDrawer, playerLayout) {
        if (isHudVisible && activeDrawer == PlayerDrawerType.NONE && nextCountdownSec == 0) {
            delay(60L)
            runCatching { playPauseFocusRequester.requestFocus() }
        }
    }

    // Clear seek feedback pill after 1 second
    LaunchedEffect(seekFeedbackDeltaMs) {
        if (seekFeedbackDeltaMs != null) {
            delay(1_000L)
            seekFeedbackDeltaMs = null
        }
    }

    // Smart position ticker: 500ms only while playing & HUD visible; 5s background progress sync while HUD hidden
    LaunchedEffect(playerState, playerState.isPlaying, isHudVisible) {
        if (isHudVisible) {
            playerState.syncPositions()
        }
        if (!playerState.isPlaying) return@LaunchedEffect

        var tickCount = 0
        while (true) {
            if (isHudVisible) {
                delay(500L)
                playerState.syncPositions()
                tickCount++
                if (tickCount % 10 == 0 && !latestIsLoading && latestStreamResult != null && playerState.durationMs > 0L) {
                    latestProgressCallback(playerState.currentPositionMs, playerState.durationMs)
                }
            } else {
                delay(5_000L)
                playerState.syncPositions()
                if (!latestIsLoading && latestStreamResult != null && playerState.durationMs > 0L) {
                    latestProgressCallback(playerState.currentPositionMs, playerState.durationMs)
                }
            }
        }
    }

    // Lifecycle handling for Android TV background/foreground transitions
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner, playerState) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE -> {
                    playerState.syncPositions()
                    playerState.player.pause()
                    if (!latestIsLoading && latestStreamResult != null && playerState.durationMs > 0L) {
                        latestProgressCallback(playerState.currentPositionMs, playerState.durationMs)
                    }
                }
                Lifecycle.Event.ON_STOP -> {
                    playerState.stopForBackground()
                }
                Lifecycle.Event.ON_START -> {
                    playerState.resumeFromBackground()
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    // Wire playback-ended callback, remember subtitle/audio languages, report final progress & release ExoPlayer
    DisposableEffect(playerState) {
        playerState.onPreferredSubtitleLangChanged = { lang ->
            latestOnRememberSubtitleLang(lang)
        }
        playerState.onPreferredAudioLangChanged = { lang ->
            latestOnUpdatePreferredAudioLang(lang)
        }
        playerState.onPlaybackEnded = { pos, dur ->
            if (!latestIsLoading && latestStreamResult != null) {
                latestOnPlaybackEnded(pos, dur)
                if (latestAutoPlayNext && latestHasNextEpisode) {
                    nextCountdownSec = 5
                }
            }
        }
        onDispose {
            playerState.onPreferredSubtitleLangChanged = null
            playerState.onPreferredAudioLangChanged = null
            playerState.onPlaybackEnded = null
            playerState.syncPositions()
            if (!latestIsLoading && latestStreamResult != null && playerState.durationMs > 0L) {
                latestProgressCallback(playerState.currentPositionMs, playerState.durationMs)
            }
            playerState.release()
        }
    }

    CompositionLocalProvider(LocalPlayerAccentColor provides accentColor) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black)
                .focusRequester(rootFocusRequester)
                .focusable()
                .onPreviewKeyEvent { event ->
                    if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false

                    when (event.key.nativeKeyCode) {
                        AndroidKeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                            playerState.togglePlayPause()
                            wakeHud()
                            true
                        }
                        AndroidKeyEvent.KEYCODE_MEDIA_PLAY -> {
                            playerState.player.play()
                            wakeHud()
                            true
                        }
                        AndroidKeyEvent.KEYCODE_MEDIA_PAUSE -> {
                            playerState.player.pause()
                            wakeHud()
                            true
                        }
                        AndroidKeyEvent.KEYCODE_MEDIA_REWIND -> {
                            val step = seekStepMs(event.nativeKeyEvent.repeatCount)
                            playerState.seekBy(-step)
                            seekFeedbackDeltaMs = -step
                            true
                        }
                        AndroidKeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                            val step = seekStepMs(event.nativeKeyEvent.repeatCount)
                            playerState.seekBy(step)
                            seekFeedbackDeltaMs = step
                            true
                        }
                        AndroidKeyEvent.KEYCODE_MENU,
                        AndroidKeyEvent.KEYCODE_INFO -> {
                            if (activeDrawer == PlayerDrawerType.PLAYBACK_SETTINGS) {
                                activeDrawer = PlayerDrawerType.NONE
                            } else {
                                activeDrawer = PlayerDrawerType.PLAYBACK_SETTINGS
                            }
                            wakeHud()
                            true
                        }
                        AndroidKeyEvent.KEYCODE_DPAD_LEFT -> {
                            if (!isHudVisible && activeDrawer == PlayerDrawerType.NONE && nextCountdownSec == 0) {
                                val step = seekStepMs(event.nativeKeyEvent.repeatCount)
                                playerState.seekBy(-step)
                                seekFeedbackDeltaMs = -step
                                true
                            } else {
                                wakeHud()
                                false
                            }
                        }
                        AndroidKeyEvent.KEYCODE_DPAD_RIGHT -> {
                            if (!isHudVisible && activeDrawer == PlayerDrawerType.NONE && nextCountdownSec == 0) {
                                val step = seekStepMs(event.nativeKeyEvent.repeatCount)
                                playerState.seekBy(step)
                                seekFeedbackDeltaMs = step
                                true
                            } else {
                                wakeHud()
                                false
                            }
                        }
                        AndroidKeyEvent.KEYCODE_DPAD_CENTER,
                        AndroidKeyEvent.KEYCODE_ENTER -> {
                            if (!isHudVisible && nextCountdownSec == 0) {
                                wakeHud()
                                true
                            } else {
                                lastInteractionTick++
                                false
                            }
                        }
                        AndroidKeyEvent.KEYCODE_BACK -> {
                            when {
                                activeDrawer != PlayerDrawerType.NONE -> {
                                    activeDrawer = PlayerDrawerType.NONE
                                    wakeHud()
                                    true
                                }
                                nextCountdownSec > 0 -> {
                                    nextCountdownSec = 0
                                    wakeHud()
                                    true
                                }
                                isHudVisible -> {
                                    isHudVisible = false
                                    runCatching { rootFocusRequester.requestFocus() }
                                    true
                                }
                                else -> {
                                    latestOnBack()
                                    true
                                }
                            }
                        }
                        else -> {
                            wakeHud()
                            false
                        }
                    }
                }
        ) {
            // Video surface
            val captionStyle = remember(subtitleAppearance) {
                CaptionStyleCompat(
                    subtitleAppearance.textColorArgb.toInt(),
                    subtitleAppearance.backgroundColorArgb.toInt(),
                    AndroidColor.TRANSPARENT,
                    subtitleAppearance.edgeType,
                    AndroidColor.BLACK,
                    null
                )
            }
            val targetResizeMode = when (playerState.aspectMode) {
                PlayerAspectMode.FIT -> AspectRatioFrameLayout.RESIZE_MODE_FIT
                PlayerAspectMode.FILL -> AspectRatioFrameLayout.RESIZE_MODE_FILL
                PlayerAspectMode.ZOOM -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
            }
            val lastAppliedSubtitleAppearance = remember { arrayOfNulls<SubtitleAppearance>(1) }
            AndroidView(
                factory = { ctx ->
                    PlayerView(ctx).apply {
                        player = playerState.player
                        useController = false
                        keepScreenOn = true
                        setBackgroundColor(AndroidColor.BLACK)
                    }
                },
                update = { playerView ->
                    if (playerView.player !== playerState.player) {
                        playerView.player = playerState.player
                    }
                    if (playerView.resizeMode != targetResizeMode) {
                        playerView.resizeMode = targetResizeMode
                    }
                    playerView.keepScreenOn = playerState.isPlaying
                    if (lastAppliedSubtitleAppearance[0] != subtitleAppearance) {
                        lastAppliedSubtitleAppearance[0] = subtitleAppearance
                        playerView.subtitleView?.let { subView ->
                            subView.setStyle(captionStyle)
                            subView.setFixedTextSize(TypedValue.COMPLEX_UNIT_SP, subtitleAppearance.fontSizeSp)
                            subView.setBottomPaddingFraction((subtitleAppearance.bottomOffsetPct / 100f).coerceIn(0.02f, 0.25f))
                        }
                    }
                },
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(Unit) {
                        detectTapGestures(
                            onTap = {
                                if (activeDrawer != PlayerDrawerType.NONE) {
                                    activeDrawer = PlayerDrawerType.NONE
                                    wakeHud()
                                } else if (isHudVisible) {
                                    isHudVisible = false
                                    runCatching { rootFocusRequester.requestFocus() }
                                } else {
                                    wakeHud()
                                }
                            }
                        )
                    }
            )

            // Low-RAM-safe ambient edge bars (disabled automatically on low-RAM devices)
            PlayerAmbientBars(
                enabled = ambientVideo,
                isLowRamDevice = playerState.isLowRamDevice,
                artworkUrl = launchArgs.posterUrl,
                videoAspectRatio = playerState.videoAspectRatio,
                aspectMode = playerState.aspectMode,
                accentColor = accentColor,
                okHttpClient = okHttpClient
            )

            // Buffering / stream loading spinner
            val activeError = streamError ?: playerState.playbackError
            if ((isLoadingStreams || playerState.isBuffering) && activeError == null) {
                CircularProgressIndicator(
                    color = Color.White,
                    modifier = Modifier.align(Alignment.Center)
                )
            }

            // Seek feedback indicator when HUD is hidden
            SeekFeedbackOverlay(
                seekDeltaMs = seekFeedbackDeltaMs,
                modifier = Modifier.align(Alignment.Center)
            )

            // Error card
            if (activeError != null) {
                PlayerErrorCard(
                    message = activeError,
                    onRetry = {
                        if (streamError != null) {
                            onRetryLoadStreams()
                        } else {
                            playerState.retryCurrentStream()
                        }
                    },
                    onSwitchServer = if (streamError == null && playerState.streams.size > 1) {
                        { playerState.switchToNextServer() }
                    } else {
                        null
                    },
                    onBack = onBack,
                    modifier = Modifier.align(Alignment.Center)
                )
            }

            // 3-layout HUD overlay
            AnimatedVisibility(
                visible = isHudVisible && activeError == null && nextCountdownSec == 0,
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(Unit) {
                        detectTapGestures(
                            onTap = {
                                if (activeDrawer != PlayerDrawerType.NONE) {
                                    activeDrawer = PlayerDrawerType.NONE
                                    wakeHud()
                                } else if (isHudVisible) {
                                    isHudVisible = false
                                    runCatching { rootFocusRequester.requestFocus() }
                                } else {
                                    wakeHud()
                                }
                            }
                        )
                    }
            ) {
                val selectedQualityLabel = playerState.qualityOptions
                    .firstOrNull { it.id == playerState.selectedQualityId }?.label ?: "Auto"

                PlayerHudOverlay(
                    layout = playerLayout,
                    launchArgs = launchArgs,
                    playerState = playerState,
                    selectedQualityLabel = selectedQualityLabel,
                    hasNextEpisode = hasNextEpisode,
                    activeDrawer = activeDrawer,
                    playPauseFocusRequester = playPauseFocusRequester,
                    onOpenDrawer = { drawer ->
                        activeDrawer = if (activeDrawer == drawer) PlayerDrawerType.NONE else drawer
                        wakeHud()
                    },
                    onNextEpisode = {
                        nextCountdownSec = 0
                        onNextEpisode()
                    },
                    onBack = onBack,
                    onUserInteraction = { wakeHud() }
                )
            }

            // Auto-play next episode 5-second countdown
            AnimatedVisibility(
                visible = nextCountdownSec > 0 && activeError == null,
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(horizontal = TvSafeHorizontal, vertical = TvSafeVertical)
            ) {
                AutoPlayNextOverlay(
                    secondsRemaining = nextCountdownSec,
                    onPlayNow = {
                        nextCountdownSec = 0
                        onNextEpisode()
                    },
                    onCancel = {
                        nextCountdownSec = 0
                        wakeHud()
                    }
                )
            }

            // Side drawer (opens on LEFT in RAIL mode to stay clear of the right rail)
            AnimatedVisibility(
                visible = activeDrawer != PlayerDrawerType.NONE,
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier.align(
                    if (playerLayout == PlayerLayout.RAIL) Alignment.CenterStart else Alignment.CenterEnd
                )
            ) {
                PlayerSideDrawer(
                    drawerType = activeDrawer,
                    playerState = playerState,
                    layout = playerLayout,
                    ambientVideo = ambientVideo,
                    autoPlayNext = autoPlayNext,
                    preferredAudioLang = preferredAudioLang,
                    subtitleAppearance = subtitleAppearance,
                    isSearchingSubtitles = isSearchingSubtitles,
                    externalSubtitleResults = externalSubtitleResults,
                    externalSubtitleSearchLang = externalSubtitleSearchLang,
                    onUpdateLayout = onUpdatePlayerLayout,
                    onUpdateAmbientVideo = onUpdateAmbientVideo,
                    onUpdateAutoPlayNext = onUpdateAutoPlayNext,
                    onUpdatePreferredAudioLang = onUpdatePreferredAudioLang,
                    onSearchExternalSubtitles = onSearchExternalSubtitles,
                    onUpdateSubtitleAppearance = onUpdateSubtitleAppearance,
                    onChangeDrawer = {
                        activeDrawer = it
                        wakeHud()
                    },
                    onClose = {
                        activeDrawer = PlayerDrawerType.NONE
                        wakeHud()
                    }
                )
            }
        }
    }
}

@Composable
private fun PlayerErrorCard(
    message: String,
    onRetry: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    onSwitchServer: (() -> Unit)? = null
) {
    val retryFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        runCatching { retryFocus.requestFocus() }
    }

    Column(
        modifier = modifier
            .widthIn(max = 480.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(Color(0xF0111318))
            .border(1.dp, Color.White.copy(alpha = 0.14f), RoundedCornerShape(16.dp))
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Text(
            text = stringResource(R.string.player_error_title),
            color = Color(0xFFF8FAFC),
            fontSize = 20.sp,
            fontWeight = FontWeight.Bold
        )
        Text(
            text = message,
            color = Color(0xFF8B95A7),
            fontSize = 14.sp,
            textAlign = TextAlign.Center
        )
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            TvPlayerButton(
                onClick = onRetry,
                label = stringResource(R.string.player_error_retry),
                isHighlighted = true,
                modifier = Modifier.focusRequester(retryFocus)
            )
            if (onSwitchServer != null) {
                TvPlayerButton(
                    onClick = onSwitchServer,
                    label = stringResource(R.string.player_error_switch_server)
                )
            }
            TvPlayerButton(
                onClick = onBack,
                label = stringResource(R.string.player_error_back)
            )
        }
    }
}

private fun seekStepMs(repeatCount: Int): Long = when {
    repeatCount >= 16 -> 60_000L
    repeatCount >= 6 -> 30_000L
    else -> 10_000L
}
