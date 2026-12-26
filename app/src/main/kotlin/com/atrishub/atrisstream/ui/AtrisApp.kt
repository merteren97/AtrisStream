package com.atrishub.atrisstream.ui

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.InstallMobile
import androidx.compose.material.icons.filled.Security
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.viewmodel.compose.viewModel
import com.atrishub.atrisstream.R
import com.atrishub.atrisstream.ui.theme.TvFocusButton
import com.atrishub.atrisstream.update.AppUpdateManager
import com.atrishub.atrisstream.update.UpdateUiState
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.PlayerLaunchArgs
import com.atrishub.atrisstream.di.AppContainer
import com.atrishub.atrisstream.tvhome.TvDeepLinkAction
import com.atrishub.atrisstream.tvhome.TvDeepLinkTarget
import com.atrishub.atrisstream.ui.navigation.CategoryOrderPolicy
import com.atrishub.atrisstream.ui.navigation.Screen
import com.atrishub.atrisstream.ui.navigation.TvNavigationRail
import com.atrishub.atrisstream.ui.screens.browse.BrowseScreen
import com.atrishub.atrisstream.ui.screens.browse.BrowseViewModel
import com.atrishub.atrisstream.ui.screens.details.DetailsScreen
import com.atrishub.atrisstream.ui.screens.details.DetailsViewModel
import com.atrishub.atrisstream.ui.screens.home.HomeScreen
import com.atrishub.atrisstream.ui.screens.home.HomeViewModel
import com.atrishub.atrisstream.ui.screens.player.PlayerRoute
import com.atrishub.atrisstream.ui.screens.player.PlayerViewModel
import com.atrishub.atrisstream.ui.screens.resources.ResourcesScreen
import com.atrishub.atrisstream.ui.screens.resources.ResourcesViewModel
import com.atrishub.atrisstream.ui.screens.search.SearchScreen
import com.atrishub.atrisstream.ui.screens.search.SearchViewModel
import com.atrishub.atrisstream.ui.screens.settings.SettingsScreen
import com.atrishub.atrisstream.ui.screens.settings.SettingsViewModel
import com.atrishub.atrisstream.ui.screens.watchlist.WatchlistScreen
import com.atrishub.atrisstream.ui.screens.watchlist.WatchlistViewModel
import com.atrishub.atrisstream.ui.theme.AtrisColors

@Composable
fun AtrisApp(
    container: AppContainer,
    pendingDeepLink: TvDeepLinkTarget? = null,
    onDeepLinkConsumed: () -> Unit = {}
) {
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val isPlayerRoute = currentRoute?.startsWith("player/") == true
    val isDetailsRoute = currentRoute?.startsWith("details/") == true
    val showNavRail = !isPlayerRoute && !isDetailsRoute
    val updateState by container.updateManager.state.collectAsStateWithLifecycle()
    val sourceRepositories by container.sourceManager.observeSourceRepositories().collectAsStateWithLifecycle(initialValue = emptyList())
    val allSources by container.sourceManager.observeSources().collectAsStateWithLifecycle(initialValue = emptyList())
    val enabledSources = remember(allSources) { allSources.filter { it.enabled } }
    val customCategoryOrder by container.preferencesRepository.categoryOrder.collectAsStateWithLifecycle(initialValue = null)
    val defaultCategory by container.preferencesRepository.defaultCategory.collectAsStateWithLifecycle(initialValue = null)
    val hasSeenCategoryOrderHint by container.preferencesRepository.hasSeenCategoryOrderHint.collectAsStateWithLifecycle(initialValue = true)
    val effectiveCategoryOrder = remember(enabledSources, customCategoryOrder) {
        CategoryOrderPolicy.resolveOrder(enabledSources, customCategoryOrder)
    }
    val sourceUpdateCount = remember(sourceRepositories) {
        sourceRepositories.sumOf { it.updateCount }
    }
    val scope = rememberCoroutineScope()

    var defaultCategoryResolved by remember { mutableStateOf(pendingDeepLink != null) }
    var resolvedStartDestination by remember { mutableStateOf(Screen.Home.route) }
    LaunchedEffect(defaultCategory, pendingDeepLink) {
        if (!defaultCategoryResolved) {
            if (pendingDeepLink != null) {
                resolvedStartDestination = Screen.Home.route
                defaultCategoryResolved = true
                return@LaunchedEffect
            }
            val pref = defaultCategory ?: return@LaunchedEffect
            resolvedStartDestination = when (pref) {
                "MOVIE" -> Screen.Movies.route
                "TV" -> Screen.Series.route
                "ANIME" -> Screen.Anime.route
                else -> Screen.Home.route
            }
            defaultCategoryResolved = true
        }
    }
    LaunchedEffect(Unit) {
        // Fallback so UI never hangs if DataStore emits empty/null on first install
        delay(250L)
        if (!defaultCategoryResolved) {
            resolvedStartDestination = Screen.Home.route
            defaultCategoryResolved = true
        }
    }

    LaunchedEffect(container.updateManager) {
        delay(4_000L)
        if (container.updateManager.autoCheckUpdates.value) {
            container.updateManager.checkForUpdates(manual = false)
        }
    }

    LaunchedEffect(container.sourceManager) {
        delay(4_500L)
        container.sourceManager.refreshAllSourceRepositories(staleThresholdMs = 15L * 60_000L)
    }

    LaunchedEffect(pendingDeepLink, defaultCategoryResolved) {
        val target = pendingDeepLink ?: return@LaunchedEffect
        if (!defaultCategoryResolved) {
            resolvedStartDestination = Screen.Home.route
            defaultCategoryResolved = true
            return@LaunchedEffect
        }
        if (target.action == TvDeepLinkAction.PLAY && !target.title.isNullOrBlank()) {
            navController.navigate(
                Screen.Player.createRoute(
                    PlayerLaunchArgs(
                        sourceId = target.sourceId,
                        mediaId = target.mediaId,
                        type = target.type,
                        title = target.title,
                        posterUrl = target.posterUrl,
                        seasonNumber = target.seasonNumber,
                        episodeNumber = target.episodeNumber,
                        resumePositionMs = target.resumePositionMs
                    )
                )
            ) {
                launchSingleTop = true
            }
        } else {
            navController.navigate(
                Screen.Details.createRoute(target.sourceId, target.mediaId, target.type)
            ) {
                launchSingleTop = true
            }
        }
        onDeepLinkConsumed()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(AtrisColors.Background)
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(start = if (showNavRail) 72.dp else 0.dp)
        ) {
            if (defaultCategoryResolved) {
                NavHost(
                    navController = navController,
                    startDestination = resolvedStartDestination
                ) {
                    composable(Screen.Home.route) {
                        val vm: HomeViewModel = viewModel(
                            factory = HomeViewModel.Factory(
                                container.sourceManager,
                                container.repository,
                                container.preferencesRepository
                            )
                        )
                        HomeScreen(
                            viewModel = vm,
                            isLowRamDevice = container.isLowRamDevice,
                            onOpenDetails = { sourceId, mediaId, type ->
                                navController.navigate(Screen.Details.createRoute(sourceId, mediaId, type))
                            },
                            onPlayDirect = { args ->
                                navController.navigate(Screen.Player.createRoute(args))
                            },
                            onNavigateToResources = {
                                val keepState = !container.isLowRamDevice
                                navController.navigate(Screen.Resources.route) {
                                    popUpTo(Screen.Home.route) { saveState = keepState }
                                    launchSingleTop = true
                                    restoreState = keepState
                                }
                            }
                        )
                    }

                composable(Screen.Movies.route) {
                    val vm: BrowseViewModel = viewModel(
                        key = "browse_movie",
                        factory = BrowseViewModel.Factory(
                            MediaType.MOVIE,
                            container.sourceManager,
                            container.preferencesRepository,
                            container.repository
                        )
                    )
                    BrowseScreen(
                        viewModel = vm,
                        onOpenDetails = { sourceId, mediaId, type ->
                            navController.navigate(Screen.Details.createRoute(sourceId, mediaId, type))
                        }
                    )
                }

                composable(Screen.Series.route) {
                    val vm: BrowseViewModel = viewModel(
                        key = "browse_tv",
                        factory = BrowseViewModel.Factory(
                            MediaType.TV,
                            container.sourceManager,
                            container.preferencesRepository,
                            container.repository
                        )
                    )
                    BrowseScreen(
                        viewModel = vm,
                        onOpenDetails = { sourceId, mediaId, type ->
                            navController.navigate(Screen.Details.createRoute(sourceId, mediaId, type))
                        }
                    )
                }

                composable(Screen.Anime.route) {
                    val vm: BrowseViewModel = viewModel(
                        key = "browse_anime",
                        factory = BrowseViewModel.Factory(
                            MediaType.ANIME,
                            container.sourceManager,
                            container.preferencesRepository,
                            container.repository
                        )
                    )
                    BrowseScreen(
                        viewModel = vm,
                        onOpenDetails = { sourceId, mediaId, type ->
                            navController.navigate(Screen.Details.createRoute(sourceId, mediaId, type))
                        }
                    )
                }

                composable(Screen.Search.route) {
                    val vm: SearchViewModel = viewModel(
                        factory = SearchViewModel.Factory(
                            sourceManager = container.sourceManager,
                            isLowRamDevice = container.isLowRamDevice
                        )
                    )
                    SearchScreen(
                        viewModel = vm,
                        onOpenDetails = { sourceId, mediaId, type ->
                            navController.navigate(Screen.Details.createRoute(sourceId, mediaId, type))
                        }
                    )
                }

                composable(Screen.Watchlist.route) {
                    val vm: WatchlistViewModel = viewModel(
                        factory = WatchlistViewModel.Factory(
                            container.repository,
                            container.sourceManager,
                            container.preferencesRepository
                        )
                    )
                    WatchlistScreen(
                        viewModel = vm,
                        onOpenDetails = { sourceId, mediaId, type ->
                            navController.navigate(Screen.Details.createRoute(sourceId, mediaId, type))
                        }
                    )
                }

                composable(Screen.Resources.route) {
                    val vm: ResourcesViewModel = viewModel(
                        factory = ResourcesViewModel.Factory(
                            container.sourceManager,
                            container.lanPasteServer,
                            container.preferencesRepository
                        )
                    )
                    ResourcesScreen(viewModel = vm)
                }

                composable(Screen.Settings.route) {
                    val vm: SettingsViewModel = viewModel(
                        factory = SettingsViewModel.Factory(
                            container.preferencesRepository,
                            container.sourceManager,
                            container.updateManager
                        )
                    )
                    SettingsScreen(viewModel = vm)
                }

                composable(
                    route = Screen.Details.route,
                    arguments = listOf(
                        navArgument("sourceId") { type = NavType.StringType },
                        navArgument("mediaId") { type = NavType.StringType },
                        navArgument("type") { type = NavType.StringType }
                    )
                ) { entry ->
                    val sourceId = Uri.decode(entry.arguments?.getString("sourceId").orEmpty())
                    val mediaId = Uri.decode(entry.arguments?.getString("mediaId").orEmpty())
                    val type = runCatching {
                        MediaType.valueOf(entry.arguments?.getString("type") ?: MediaType.MOVIE.name)
                    }.getOrDefault(MediaType.MOVIE)

                    val vm: DetailsViewModel = viewModel(
                        key = "details_${sourceId}_${type.name}_$mediaId",
                        factory = DetailsViewModel.Factory(
                            sourceId = sourceId,
                            mediaId = mediaId,
                            mediaType = type,
                            sourceManager = container.sourceManager,
                            repository = container.repository
                        )
                    )
                    DetailsScreen(
                        viewModel = vm,
                        isLowRamDevice = container.isLowRamDevice,
                        onPlay = { args -> navController.navigate(Screen.Player.createRoute(args)) },
                        onBack = { navController.popBackStack() }
                    )
                }

                composable(
                    route = Screen.Player.route,
                    arguments = listOf(
                        navArgument("sourceId") { type = NavType.StringType },
                        navArgument("mediaId") { type = NavType.StringType },
                        navArgument("type") { type = NavType.StringType },
                        navArgument("title") { type = NavType.StringType },
                        navArgument("posterUrl") { type = NavType.StringType; defaultValue = "" },
                        navArgument("season") { type = NavType.IntType; defaultValue = -1 },
                        navArgument("episode") { type = NavType.IntType; defaultValue = -1 },
                        navArgument("resumeMs") { type = NavType.LongType; defaultValue = 0L }
                    )
                ) { entry ->
                    val args = entry.arguments!!
                    val sourceId = Uri.decode(args.getString("sourceId").orEmpty())
                    val mediaId = Uri.decode(args.getString("mediaId").orEmpty())
                    val type = runCatching {
                        MediaType.valueOf(args.getString("type") ?: MediaType.MOVIE.name)
                    }.getOrDefault(MediaType.MOVIE)
                    val title = Uri.decode(args.getString("title").orEmpty())
                    val posterUrl = Uri.decode(args.getString("posterUrl").orEmpty()).ifBlank { null }
                    val season = args.getInt("season").takeIf { it > 0 }
                    val episode = args.getInt("episode").takeIf { it > 0 }
                    val resumeMs = args.getLong("resumeMs", 0L)

                    val launchArgs = PlayerLaunchArgs(
                        sourceId = sourceId,
                        mediaId = mediaId,
                        type = type,
                        title = title,
                        posterUrl = posterUrl,
                        seasonNumber = season,
                        episodeNumber = episode,
                        resumePositionMs = resumeMs
                    )

                    val vm: PlayerViewModel = viewModel(
                        key = "player_${sourceId}_${mediaId}_${season}_${episode}",
                        factory = PlayerViewModel.Factory(
                            initialArgs = launchArgs,
                            sourceManager = container.sourceManager,
                            repository = container.repository,
                            preferencesRepository = container.preferencesRepository,
                            appScope = container.appScope
                        )
                    )
                    PlayerRoute(
                        viewModel = vm,
                        okHttpClient = container.networkClient.baseClient,
                        onBack = { navController.popBackStack() }
                    )
                }
            }
            }
        }

        if (showNavRail) {
            TvNavigationRail(
                currentRoute = currentRoute,
                sourceUpdateCount = sourceUpdateCount,
                categoryOrder = effectiveCategoryOrder,
                onNavigate = { route ->
                    if (currentRoute != route) {
                        val keepState = !container.isLowRamDevice
                        navController.navigate(route) {
                            popUpTo(Screen.Home.route) { saveState = keepState }
                            launchSingleTop = true
                            restoreState = keepState
                        }
                    }
                },
                modifier = Modifier.align(Alignment.CenterStart)
            )
        }
    }

    val shouldShowUpdateDialog = when (val st = updateState) {
        UpdateUiState.Idle,
        UpdateUiState.Checking,
        is UpdateUiState.UpToDate -> false
        is UpdateUiState.Available,
        is UpdateUiState.Downloading,
        is UpdateUiState.Verifying,
        is UpdateUiState.PermissionRequired,
        is UpdateUiState.Installing,
        is UpdateUiState.AwaitingUserConfirmation,
        UpdateUiState.Installed,
        is UpdateUiState.Error -> !isPlayerRoute && currentRoute != Screen.Settings.route
        is UpdateUiState.ReadyToInstall -> st.fromLan || (!isPlayerRoute && currentRoute != Screen.Settings.route)
        is UpdateUiState.SigningConflict -> st.release.fromLan || (!isPlayerRoute && currentRoute != Screen.Settings.route)
    }

    if (shouldShowUpdateDialog) {
        UpdatePromptDialog(
            state = updateState,
            updateManager = container.updateManager,
            onDownload = { release ->
                scope.launch { container.updateManager.downloadAndVerify(release) }
            }
        )
    } else if (
        !isPlayerRoute &&
        enabledSources.isNotEmpty() &&
        !hasSeenCategoryOrderHint &&
        customCategoryOrder.isNullOrEmpty()
    ) {
        CategoryOrderHintDialog(
            onOpenSettings = {
                scope.launch { container.preferencesRepository.setHasSeenCategoryOrderHint(true) }
                if (currentRoute != Screen.Settings.route) {
                    val keepState = !container.isLowRamDevice
                    navController.navigate(Screen.Settings.route) {
                        popUpTo(Screen.Home.route) { saveState = keepState }
                        launchSingleTop = true
                        restoreState = keepState
                    }
                }
            },
            onDismiss = {
                scope.launch { container.preferencesRepository.setHasSeenCategoryOrderHint(true) }
            }
        )
    }
}

@Composable
private fun CategoryOrderHintDialog(
    onOpenSettings: () -> Unit,
    onDismiss: () -> Unit
) {
    val gotItFocusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        runCatching { gotItFocusRequester.requestFocus() }
    }
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(dismissOnBackPress = true, dismissOnClickOutside = true)
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(AtrisColors.Surface)
                .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(16.dp))
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Text(
                text = stringResource(R.string.category_order_hint_title),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = AtrisColors.TextPrimary
            )
            Text(
                text = stringResource(R.string.category_order_hint_message),
                style = MaterialTheme.typography.bodyMedium,
                color = AtrisColors.TextSecondary
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
            ) {
                TvFocusButton(
                    text = stringResource(R.string.category_order_hint_open_settings),
                    onClick = onOpenSettings
                )
                TvFocusButton(
                    text = stringResource(R.string.category_order_hint_got_it),
                    modifier = Modifier.focusRequester(gotItFocusRequester),
                    onClick = onDismiss
                )
            }
        }
    }
}

@Composable
private fun UpdatePromptDialog(
    state: UpdateUiState,
    updateManager: AppUpdateManager,
    onDownload: (com.atrishub.atrisstream.update.UpdateReleaseInfo) -> Unit
) {
    val context = LocalContext.current
    val primaryFocus = remember { FocusRequester() }
    val canDismiss = state !is UpdateUiState.Downloading && state !is UpdateUiState.Verifying
    var showSettingsFallback by remember(state) { mutableStateOf(false) }
    var showUninstallFallback by remember(state) { mutableStateOf(false) }

    LaunchedEffect(state::class) {
        runCatching { primaryFocus.requestFocus() }
    }

    Dialog(
        onDismissRequest = {
            if (canDismiss) {
                if (state is UpdateUiState.Installing || state is UpdateUiState.AwaitingUserConfirmation) {
                    updateManager.cancelInstalling()
                } else {
                    updateManager.dismissPrompt()
                }
            }
        },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Column(
            modifier = Modifier
                .padding(horizontal = 32.dp)
                .widthIn(min = 520.dp, max = 660.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(AtrisColors.Surface)
                .border(1.5.dp, AtrisColors.AccentCyan.copy(alpha = 0.6f), RoundedCornerShape(16.dp))
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            when (state) {
                UpdateUiState.Idle,
                UpdateUiState.Checking,
                is UpdateUiState.UpToDate -> Unit
                is UpdateUiState.Available -> {
                    Text(
                        text = stringResource(R.string.update_available_title, state.release.version),
                        style = MaterialTheme.typography.headlineMedium,
                        color = AtrisColors.AccentCyan
                    )
                    if (state.release.releaseNotes.isNotBlank()) {
                        Text(
                            text = state.release.releaseNotes,
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 6,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
                    ) {
                        TvFocusButton(
                            text = stringResource(R.string.update_skip_version),
                            onClick = { updateManager.skipVersion(state.release.version) }
                        )
                        TvFocusButton(
                            text = stringResource(R.string.update_later),
                            onClick = { updateManager.dismissPrompt() }
                        )
                        TvFocusButton(
                            text = stringResource(R.string.update_download_install),
                            icon = Icons.Default.Download,
                            isPrimary = true,
                            modifier = Modifier.focusRequester(primaryFocus),
                            onClick = { onDownload(state.release) }
                        )
                    }
                }
                is UpdateUiState.Downloading -> {
                    val pct = (state.progress * 100).toInt().coerceIn(0, 100)
                    Text(
                        text = stringResource(R.string.update_downloading, pct),
                        style = MaterialTheme.typography.titleLarge,
                        color = AtrisColors.AccentCyan
                    )
                    LinearProgressIndicator(
                        progress = { state.progress.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(6.dp),
                        color = AtrisColors.AccentCyan,
                        trackColor = AtrisColors.CardBorder
                    )
                }
                is UpdateUiState.Verifying -> {
                    Text(
                        text = stringResource(R.string.update_verifying),
                        style = MaterialTheme.typography.titleLarge,
                        color = AtrisColors.AccentCyan
                    )
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth().height(4.dp),
                        color = AtrisColors.AccentCyan,
                        trackColor = AtrisColors.CardBorder
                    )
                }
                is UpdateUiState.ReadyToInstall -> {
                    Text(
                        text = if (state.fromLan) {
                            stringResource(R.string.update_lan_ready_title, state.release.version)
                        } else {
                            stringResource(R.string.update_ready_to_install, state.release.version)
                        },
                        style = MaterialTheme.typography.headlineMedium,
                        color = AtrisColors.Success
                    )
                    if (state.fromLan) {
                        Text(
                            text = stringResource(R.string.update_lan_ready_desc),
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                    if (state.release.releaseNotes.isNotBlank()) {
                        Text(
                            text = state.release.releaseNotes,
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 4,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
                    ) {
                        TvFocusButton(
                            text = stringResource(R.string.update_later),
                            onClick = { updateManager.dismissPrompt() }
                        )
                        TvFocusButton(
                            text = stringResource(R.string.update_install_now),
                            icon = Icons.Default.InstallMobile,
                            isPrimary = true,
                            modifier = Modifier.focusRequester(primaryFocus),
                            onClick = { updateManager.installApk(context, state.apkFile, state.release) }
                        )
                    }
                }
                is UpdateUiState.PermissionRequired -> {
                    Text(
                        text = stringResource(R.string.update_allow_unknown_apps),
                        style = MaterialTheme.typography.titleLarge,
                        color = AtrisColors.Warning
                    )
                    Text(
                        text = stringResource(R.string.update_permission_required),
                        style = MaterialTheme.typography.bodyMedium
                    )
                    if (showSettingsFallback) {
                        Text(
                            text = stringResource(R.string.update_unknown_sources_fallback),
                            style = MaterialTheme.typography.bodySmall,
                            color = AtrisColors.Warning
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
                    ) {
                        TvFocusButton(
                            text = stringResource(R.string.update_later),
                            onClick = { updateManager.dismissPrompt() }
                        )
                        TvFocusButton(
                            text = stringResource(R.string.update_retry_install),
                            icon = Icons.Default.InstallMobile,
                            onClick = { updateManager.installApk(context, state.apkFile, state.release) }
                        )
                        TvFocusButton(
                            text = stringResource(R.string.update_allow_unknown_apps),
                            icon = Icons.Default.Security,
                            isPrimary = true,
                            modifier = Modifier.focusRequester(primaryFocus),
                            onClick = {
                                val opened = runCatching {
                                    context.startActivity(updateManager.createUnknownSourcesIntent(context))
                                }.isSuccess
                                if (!opened) {
                                    showSettingsFallback = true
                                }
                            }
                        )
                    }
                }
                is UpdateUiState.Installing,
                is UpdateUiState.AwaitingUserConfirmation -> {
                    Text(
                        text = stringResource(R.string.update_installing),
                        style = MaterialTheme.typography.titleLarge,
                        color = AtrisColors.AccentCyan
                    )
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth().height(4.dp),
                        color = AtrisColors.AccentCyan,
                        trackColor = AtrisColors.CardBorder
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
                    ) {
                        TvFocusButton(
                            text = stringResource(R.string.action_cancel),
                            icon = Icons.Default.Close,
                            modifier = Modifier.focusRequester(primaryFocus),
                            onClick = { updateManager.cancelInstalling() }
                        )
                    }
                }
                is UpdateUiState.SigningConflict -> {
                    val releaseUrl = state.release.releaseUrl?.takeIf { it.isNotBlank() }
                        ?: "https://github.com/merteren97/AtrisStream/releases/latest"
                    Text(
                        text = stringResource(R.string.update_signing_conflict_title),
                        style = MaterialTheme.typography.headlineMedium,
                        color = AtrisColors.Warning
                    )
                    Text(
                        text = stringResource(R.string.update_signing_conflict_desc),
                        style = MaterialTheme.typography.bodyMedium
                    )
                    if (!state.installedCertSha256.isNullOrBlank() || !state.incomingCertSha256.isNullOrBlank()) {
                        Text(
                            text = stringResource(
                                R.string.update_signing_conflict_certs,
                                state.installedCertSha256?.take(12) ?: "—",
                                state.incomingCertSha256?.take(12) ?: "—"
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = AtrisColors.TextSecondary
                        )
                    }
                    Text(
                        text = stringResource(R.string.update_signing_conflict_keep_data_warning),
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Bold,
                        color = AtrisColors.Warning
                    )
                    Text(
                        text = stringResource(R.string.update_signing_conflict_backup_hint),
                        style = MaterialTheme.typography.bodySmall,
                        color = AtrisColors.TextSecondary
                    )
                    Text(
                        text = releaseUrl,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold,
                        color = AtrisColors.AccentCyan
                    )
                    if (showUninstallFallback) {
                        Text(
                            text = stringResource(R.string.update_uninstall_failed),
                            style = MaterialTheme.typography.bodySmall,
                            color = AtrisColors.Error
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
                    ) {
                        TvFocusButton(
                            text = stringResource(R.string.update_later),
                            onClick = { updateManager.dismissPrompt() }
                        )
                        TvFocusButton(
                            text = stringResource(R.string.update_uninstall_old),
                            icon = Icons.Default.Delete,
                            isPrimary = true,
                            modifier = Modifier.focusRequester(primaryFocus),
                            onClick = {
                                val opened = runCatching {
                                    context.startActivity(updateManager.createUninstallIntent(context))
                                }.isSuccess
                                if (!opened) {
                                    showUninstallFallback = true
                                }
                            }
                        )
                    }
                }
                UpdateUiState.Installed -> {
                    Text(
                        text = stringResource(R.string.update_installed),
                        style = MaterialTheme.typography.titleLarge,
                        color = AtrisColors.Success
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
                    ) {
                        TvFocusButton(
                            text = stringResource(R.string.update_close),
                            icon = Icons.Default.Close,
                            isPrimary = true,
                            modifier = Modifier.focusRequester(primaryFocus),
                            onClick = { updateManager.dismissPrompt() }
                        )
                    }
                }
                is UpdateUiState.Error -> {
                    Text(
                        text = stringResource(R.string.update_error, state.message),
                        style = MaterialTheme.typography.bodyLarge,
                        color = AtrisColors.Error
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End)
                    ) {
                        TvFocusButton(
                            text = stringResource(R.string.update_close),
                            icon = Icons.Default.Close,
                            isPrimary = true,
                            modifier = Modifier.focusRequester(primaryFocus),
                            onClick = { updateManager.dismissPrompt() }
                        )
                    }
                }
            }
        }
    }
}
