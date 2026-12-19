package com.atrishub.atrisstream.ui.screens.player

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import com.atrishub.atrisstream.feature.player.AtrisPlayerScreen
import com.atrishub.atrisstream.feature.player.PlayerLayout
import com.atrishub.atrisstream.ui.theme.AtrisColors
import okhttp3.OkHttpClient

@Composable
fun PlayerRoute(
    viewModel: PlayerViewModel,
    okHttpClient: OkHttpClient,
    onBack: () -> Unit
) {
    val state by viewModel.uiState.collectAsState()
    val subtitleAppearance by viewModel.subtitleAppearance.collectAsState()
    val preferredQuality by viewModel.preferredQuality.collectAsState()
    val preferredSubtitleLang by viewModel.preferredSubtitleLang.collectAsState()
    val playerLayoutKey by viewModel.playerLayout.collectAsState()
    val ambientVideo by viewModel.ambientVideo.collectAsState()
    val autoPlayNext by viewModel.autoPlayNext.collectAsState()
    val preferredAudioLang by viewModel.preferredAudioLang.collectAsState()

    AtrisPlayerScreen(
        launchArgs = state.launchArgs,
        streamResult = state.streamResult,
        isLoadingStreams = state.isLoading,
        streamError = state.error,
        okHttpClient = okHttpClient,
        subtitleAppearance = subtitleAppearance,
        accentColor = AtrisColors.AccentCyan,
        preferredQuality = preferredQuality,
        preferredSubtitleLang = preferredSubtitleLang,
        playerLayout = PlayerLayout.fromKey(playerLayoutKey),
        ambientVideo = ambientVideo,
        autoPlayNext = autoPlayNext,
        preferredAudioLang = preferredAudioLang,
        hasNextEpisode = state.hasNextEpisode,
        isSearchingSubtitles = state.isSearchingSubtitles,
        externalSubtitleResults = state.externalSubtitles,
        externalSubtitleSearchLang = state.subtitleSearchLang,
        onSearchExternalSubtitles = { lang -> viewModel.searchExternalSubtitles(lang) },
        onRememberSubtitleLang = { lang -> viewModel.rememberSubtitleLang(lang) },
        onUpdatePlayerLayout = { layout -> viewModel.updatePlayerLayout(layout.key) },
        onUpdateAmbientVideo = { enabled -> viewModel.updateAmbientVideo(enabled) },
        onUpdateAutoPlayNext = { enabled -> viewModel.updateAutoPlayNext(enabled) },
        onUpdatePreferredAudioLang = { lang -> viewModel.updatePreferredAudioLang(lang) },
        onUpdateSubtitleAppearance = { viewModel.updateSubtitleAppearance(it) },
        onProgressUpdate = { pos, dur -> viewModel.saveProgress(pos, dur) },
        onPlaybackEnded = { pos, dur -> viewModel.saveProgress(pos, dur, isEnded = true) },
        onRetryLoadStreams = { viewModel.retry() },
        onNextEpisode = { viewModel.playNextEpisode() },
        onBack = onBack
    )
}
