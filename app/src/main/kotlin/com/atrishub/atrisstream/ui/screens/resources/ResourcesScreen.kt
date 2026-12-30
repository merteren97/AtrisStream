package com.atrishub.atrisstream.ui.screens.resources

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Cloud
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.atrishub.atrisstream.AtrisApplication
import com.atrishub.atrisstream.R
import com.atrishub.atrisstream.core.model.InstalledSource
import com.atrishub.atrisstream.core.model.MediaType
import com.atrishub.atrisstream.core.model.RepoCatalogSource
import com.atrishub.atrisstream.core.model.RepoSourceInstallState
import com.atrishub.atrisstream.core.model.SourceRepositoryView
import com.atrishub.atrisstream.core.sourceengine.SourceHealthResult
import com.atrishub.atrisstream.server.LanServerState
import com.atrishub.atrisstream.sync.CloudSyncState
import com.atrishub.atrisstream.ui.theme.AtrisColors
import com.atrishub.atrisstream.ui.theme.TvFilterChip
import com.atrishub.atrisstream.ui.theme.TvFocusButton
import java.text.DateFormat
import java.util.Date

private const val OFFICIAL_REPO_URL =
    "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json"

private enum class ResourceTab {
    INSTALLED,
    REPOSITORIES,
    LAN_SYNC
}

private enum class ResourceCategoryFilter {
    ALL,
    MOVIE,
    TV,
    ANIME
}

private data class SourceUpdateTarget(
    val repoUrl: String,
    val catalogItem: RepoCatalogSource
)

@Composable
fun ResourcesScreen(viewModel: ResourcesViewModel) {
    val sources by viewModel.sources.collectAsState()
    val repositories by viewModel.repositories.collectAsState()
    val state by viewModel.uiState.collectAsState()
    val isLanRunning by viewModel.isLanServerRunning.collectAsState()
    val isLanEnabled by viewModel.isLanServerEnabled.collectAsState()
    val lanServerState by viewModel.lanServerState.collectAsState()
    val lanUrl by viewModel.lanServerUrl.collectAsState()
    val lanStatus by viewModel.lanLastStatus.collectAsState()
    val lanPin by viewModel.lanPairingPin.collectAsState()
    val cloudState by viewModel.cloudSyncState.collectAsState()
    val primaryMovieId by viewModel.primaryMovieSourceId.collectAsState()
    val primaryTvId by viewModel.primaryTvSourceId.collectAsState()
    val primaryAnimeId by viewModel.primaryAnimeSourceId.collectAsState()

    val appContext = LocalContext.current.applicationContext
    LaunchedEffect(viewModel, appContext) {
        (appContext as? AtrisApplication)?.container?.cloudSyncManager?.let {
            viewModel.attachCloudSyncManager(it)
        }
    }

    var activeTab by remember {
        mutableStateOf(
            if (sources.isEmpty() && repositories.isNotEmpty()) ResourceTab.REPOSITORIES
            else ResourceTab.INSTALLED
        )
    }
    var hasAutoSwitchedToRepos by remember { mutableStateOf(false) }
    LaunchedEffect(sources, repositories) {
        if (!hasAutoSwitchedToRepos && sources.isEmpty() && repositories.isNotEmpty()) {
            activeTab = ResourceTab.REPOSITORIES
            hasAutoSwitchedToRepos = true
        }
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(activeTab, viewModel, lifecycleOwner) {
        if (activeTab == ResourceTab.LAN_SYNC &&
            lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        ) {
            viewModel.setLanSetupVisible(true)
        } else {
            viewModel.setLanSetupVisible(false)
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> {
                    if (activeTab == ResourceTab.LAN_SYNC) {
                        viewModel.setLanSetupVisible(true)
                    }
                }
                Lifecycle.Event.ON_STOP -> viewModel.setLanSetupVisible(false)
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            viewModel.setLanSetupVisible(false)
        }
    }
    var showAddDialog by remember { mutableStateOf(false) }
    var addDialogRepoOnly by remember { mutableStateOf(false) }
    var selectedFilter by remember { mutableStateOf(ResourceCategoryFilter.ALL) }
    var confirmingRemoveRepoUrl by remember { mutableStateOf<String?>(null) }

    val totalRepoUpdates = remember(repositories) {
        repositories.sumOf { it.updateCount }
    }

    val updateTargetById = remember(repositories) {
        buildMap<String, SourceUpdateTarget> {
            for (view in repositories) {
                for (item in view.sources) {
                    if (item.installState == RepoSourceInstallState.UPDATE_AVAILABLE) {
                        put(item.id, SourceUpdateTarget(view.repository.url, item))
                    }
                }
            }
        }
    }

    val isOfficialRepoAdded = remember(repositories) {
        repositories.any { it.repository.url.trim() == OFFICIAL_REPO_URL }
    }

    val filteredSources = remember(sources, selectedFilter, updateTargetById) {
        val base = when (selectedFilter) {
            ResourceCategoryFilter.ALL -> sources
            ResourceCategoryFilter.MOVIE -> sources.filter { MediaType.MOVIE in it.supportedTypes }
            ResourceCategoryFilter.TV -> sources.filter { MediaType.TV in it.supportedTypes }
            ResourceCategoryFilter.ANIME -> sources.filter { MediaType.ANIME in it.supportedTypes }
        }
        base.sortedByDescending { if (it.id in updateTargetById) 1 else 0 }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(AtrisColors.Background),
        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 28.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp)
    ) {
        item(key = "header") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Text(
                        text = stringResource(R.string.resources_title),
                        style = MaterialTheme.typography.headlineMedium
                    )
                    Text(
                        text = stringResource(R.string.resources_subtitle),
                        style = MaterialTheme.typography.bodyMedium
                    )
                }

                TvFocusButton(
                    text = stringResource(R.string.resources_add_url),
                    icon = Icons.Default.Add,
                    isPrimary = true,
                    onClick = {
                        viewModel.clearAddMessages()
                        addDialogRepoOnly = false
                        showAddDialog = true
                    }
                )
            }
        }

        // Top Tabs (Installed / Repositories / LAN Sync)
        item(key = "resource_tabs") {
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                contentPadding = PaddingValues(horizontal = 4.dp)
            ) {
                item(key = "tab_installed") {
                    TvFilterChip(
                        label = stringResource(R.string.resources_tab_installed, sources.size),
                        selected = activeTab == ResourceTab.INSTALLED,
                        onClick = { activeTab = ResourceTab.INSTALLED }
                    )
                }
                item(key = "tab_repos") {
                    val repoLabel = if (totalRepoUpdates > 0) {
                        "${stringResource(R.string.resources_tab_repos)} ($totalRepoUpdates)"
                    } else {
                        stringResource(R.string.resources_tab_repos)
                    }
                    TvFilterChip(
                        label = repoLabel,
                        selected = activeTab == ResourceTab.REPOSITORIES,
                        onClick = { activeTab = ResourceTab.REPOSITORIES }
                    )
                }
                item(key = "tab_lan") {
                    TvFilterChip(
                        label = stringResource(R.string.resources_tab_lan),
                        selected = activeTab == ResourceTab.LAN_SYNC,
                        onClick = { activeTab = ResourceTab.LAN_SYNC }
                    )
                }
            }
        }

        // Highlighted Update Available Banner across all Resources tabs
        if (totalRepoUpdates > 0) {
            item(key = "updates_banner") {
                SourceUpdatesBanner(
                    updateCount = totalRepoUpdates,
                    isUpdatingAll = state.isUpdatingAllAcrossRepos,
                    onUpdateAll = { viewModel.updateAllAcrossRepos() }
                )
            }
        }

        state.repoError?.let { err ->
            item(key = "repo_error") {
                Text(
                    text = err,
                    color = AtrisColors.Error,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium
                )
            }
        }

        when (activeTab) {
            ResourceTab.INSTALLED -> {
                item(key = "category_filters") {
                    LazyRow(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        contentPadding = PaddingValues(horizontal = 4.dp)
                    ) {
                        item(key = "filter_all") {
                            TvFilterChip(
                                label = stringResource(R.string.resources_filter_all),
                                selected = selectedFilter == ResourceCategoryFilter.ALL,
                                onClick = { selectedFilter = ResourceCategoryFilter.ALL }
                            )
                        }
                        item(key = "filter_movie") {
                            TvFilterChip(
                                label = stringResource(R.string.resources_filter_movies),
                                selected = selectedFilter == ResourceCategoryFilter.MOVIE,
                                onClick = { selectedFilter = ResourceCategoryFilter.MOVIE }
                            )
                        }
                        item(key = "filter_tv") {
                            TvFilterChip(
                                label = stringResource(R.string.resources_filter_series),
                                selected = selectedFilter == ResourceCategoryFilter.TV,
                                onClick = { selectedFilter = ResourceCategoryFilter.TV }
                            )
                        }
                        item(key = "filter_anime") {
                            TvFilterChip(
                                label = stringResource(R.string.resources_filter_anime),
                                selected = selectedFilter == ResourceCategoryFilter.ANIME,
                                onClick = { selectedFilter = ResourceCategoryFilter.ANIME }
                            )
                        }
                    }
                }

                items(filteredSources, key = { it.id }) { source ->
                    val updateTarget = updateTargetById[source.id]
                    val busyKey = updateTarget?.let { "${it.repoUrl}::${it.catalogItem.id}" }
                    SourceItemCard(
                        source = source,
                        isPrimaryMovie = source.id == primaryMovieId && MediaType.MOVIE in source.supportedTypes,
                        isPrimaryTv = source.id == primaryTvId && MediaType.TV in source.supportedTypes,
                        isPrimaryAnime = source.id == primaryAnimeId && MediaType.ANIME in source.supportedTypes,
                        isTesting = source.id in state.testingSourceIds,
                        healthResult = state.healthResults[source.id],
                        updateVersion = updateTarget?.catalogItem?.version,
                        isUpdating = busyKey != null && busyKey in state.busyCatalogKeys,
                        onUpdate = if (updateTarget != null) {
                            {
                                viewModel.installOrUpdateCatalogSource(
                                    updateTarget.repoUrl,
                                    updateTarget.catalogItem.id
                                )
                            }
                        } else {
                            null
                        },
                        onToggleEnabled = { viewModel.setSourceEnabled(source.id, !source.enabled) },
                        onTest = { viewModel.testSource(source.id) },
                        onRemove = { viewModel.removeSource(source.id) }
                    )
                }
            }

            ResourceTab.REPOSITORIES -> {
                item(key = "repo_controls") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(AtrisColors.Surface)
                            .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(14.dp))
                            .padding(18.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        TvFocusButton(
                            text = stringResource(
                                if (isOfficialRepoAdded) {
                                    R.string.resources_official_repo_added
                                } else {
                                    R.string.resources_official_repo_add
                                }
                            ),
                            icon = if (isOfficialRepoAdded) Icons.Default.CheckCircle else Icons.Default.Folder,
                            isPrimary = !isOfficialRepoAdded,
                            enabled = !isOfficialRepoAdded && !state.isAdding,
                            onClick = { viewModel.addRepositoryUrl(OFFICIAL_REPO_URL) }
                        )

                        if (repositories.isNotEmpty()) {
                            TvFocusButton(
                                text = stringResource(
                                    if (state.isRefreshingAllRepos) {
                                        R.string.resources_refreshing_repos
                                    } else {
                                        R.string.resources_refresh_repos
                                    }
                                ),
                                icon = Icons.Default.Refresh,
                                enabled = !state.isRefreshingAllRepos,
                                onClick = { viewModel.refreshAllRepositories() }
                            )
                        }

                        TvFocusButton(
                            text = stringResource(R.string.resources_add_url),
                            icon = Icons.Default.Add,
                            onClick = {
                                viewModel.clearAddMessages()
                                addDialogRepoOnly = true
                                showAddDialog = true
                            }
                        )
                    }
                }

                if (repositories.isEmpty()) {
                    item(key = "empty_repos") {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .background(AtrisColors.Surface)
                                .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(14.dp))
                                .padding(28.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text(
                                text = stringResource(R.string.resources_no_repos_title),
                                style = MaterialTheme.typography.titleLarge
                            )
                            Text(
                                text = stringResource(R.string.resources_no_repos_hint),
                                style = MaterialTheme.typography.bodyMedium
                            )
                        }
                    }
                } else {
                    repositories.forEach { repoView ->
                        item(key = "repo_header_${repoView.repository.url}") {
                            RepositoryHeaderCard(
                                view = repoView,
                                isRefreshing = repoView.repository.url in state.refreshingRepoUrls,
                                isUpdatingAll = repoView.repository.url in state.updatingAllRepoUrls,
                                isInstallingAll = repoView.repository.url in state.installingAllRepoUrls,
                                isConfirmingRemove = confirmingRemoveRepoUrl == repoView.repository.url,
                                onRefresh = { viewModel.refreshRepository(repoView.repository.url) },
                                onUpdateAll = { viewModel.updateAllFromRepo(repoView.repository.url) },
                                onInstallAll = { viewModel.installAllFromRepo(repoView.repository.url) },
                                onRequestRemove = {
                                    confirmingRemoveRepoUrl =
                                        if (confirmingRemoveRepoUrl == repoView.repository.url) null
                                        else repoView.repository.url
                                },
                                onConfirmRemoveKeep = {
                                    confirmingRemoveRepoUrl = null
                                    viewModel.removeRepository(repoView.repository.url, false)
                                },
                                onConfirmRemoveWithSources = {
                                    confirmingRemoveRepoUrl = null
                                    viewModel.removeRepository(repoView.repository.url, true)
                                }
                            )
                        }

                        items(
                            items = repoView.sources,
                            key = { "cat_${repoView.repository.url}_${it.id}" }
                        ) { catalogItem ->
                            val key = "${repoView.repository.url}::${catalogItem.id}"
                            RepoCatalogSourceCard(
                                item = catalogItem,
                                isBusy = key in state.busyCatalogKeys,
                                onInstallOrUpdate = {
                                    viewModel.installOrUpdateCatalogSource(
                                        repoView.repository.url,
                                        catalogItem.id
                                    )
                                },
                                onRemove = { viewModel.removeSource(catalogItem.id) }
                            )
                        }
                    }
                }
            }

            ResourceTab.LAN_SYNC -> {
                item(key = "lan_server") {
                    LanPasteCard(
                        isRunning = isLanRunning,
                        isEnabled = isLanEnabled,
                        serverState = lanServerState,
                        serverUrl = lanUrl,
                        pairingPin = lanPin,
                        lastStatus = lanStatus,
                        onToggle = { viewModel.toggleLanServer() },
                        onRegeneratePin = { viewModel.regenerateLanPin() }
                    )
                }

                item(key = "cloud_sync") {
                    CloudSyncCard(
                        state = cloudState,
                        onStartDeviceLogin = { viewModel.startCloudDeviceLogin() },
                        onCancelDeviceLogin = { viewModel.cancelCloudDeviceLogin() },
                        onSyncNow = { viewModel.syncCloudNow() },
                        onSignOut = { viewModel.signOutCloud() }
                    )
                }
            }
        }
    }

    if (showAddDialog) {
        AddSourceUrlDialog(
            isAdding = state.isAdding,
            error = state.addError,
            onDismiss = { showAddDialog = false },
            onSubmit = { url ->
                if (addDialogRepoOnly) {
                    viewModel.addRepositoryUrl(url) {
                        showAddDialog = false
                    }
                } else {
                    viewModel.addSourceUrl(url) {
                        showAddDialog = false
                    }
                }
            }
        )
    }
}

@Composable
private fun SourceUpdatesBanner(
    updateCount: Int,
    isUpdatingAll: Boolean,
    onUpdateAll: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(AtrisColors.Warning.copy(alpha = 0.12f))
            .border(1.5.dp, AtrisColors.Warning.copy(alpha = 0.50f), RoundedCornerShape(14.dp))
            .padding(18.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier.weight(1f).padding(end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Icon(
                imageVector = Icons.Default.ArrowUpward,
                contentDescription = null,
                tint = AtrisColors.Warning
            )
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = stringResource(R.string.resources_updates_banner_title, updateCount),
                    color = AtrisColors.TextPrimary,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    text = stringResource(R.string.resources_updates_banner_desc),
                    color = AtrisColors.TextSecondary,
                    fontSize = 13.sp
                )
            }
        }

        TvFocusButton(
            text = stringResource(
                if (isUpdatingAll) R.string.resources_updating else R.string.resources_update_all,
                updateCount
            ),
            icon = Icons.Default.ArrowUpward,
            isPrimary = true,
            enabled = !isUpdatingAll,
            onClick = onUpdateAll
        )
    }
}

@Composable
private fun RepositoryHeaderCard(
    view: SourceRepositoryView,
    isRefreshing: Boolean,
    isUpdatingAll: Boolean,
    isInstallingAll: Boolean,
    isConfirmingRemove: Boolean,
    onRefresh: () -> Unit,
    onUpdateAll: () -> Unit,
    onInstallAll: () -> Unit,
    onRequestRemove: () -> Unit,
    onConfirmRemoveKeep: () -> Unit,
    onConfirmRemoveWithSources: () -> Unit
) {
    val repo = view.repository
    val syncedText = remember(repo.lastSyncedAt) {
        if (repo.lastSyncedAt > 0L) {
            DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
                .format(Date(repo.lastSyncedAt))
        } else {
            null
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(AtrisColors.ElevatedCard)
            .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(14.dp))
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f).padding(end = 16.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = repo.name,
                        style = MaterialTheme.typography.titleLarge
                    )
                    repo.version?.let { ver ->
                        BadgePill(text = "v$ver", color = AtrisColors.AccentCyan)
                    }
                    if (view.updateCount > 0) {
                        BadgePill(
                            text = stringResource(R.string.resources_nav_updates_badge, view.updateCount),
                            color = AtrisColors.Warning
                        )
                    }
                }
                repo.description?.let { desc ->
                    Text(
                        text = desc,
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Text(
                    text = stringResource(
                        R.string.resources_repo_last_synced,
                        syncedText ?: stringResource(R.string.resources_repo_never_synced)
                    ),
                    color = AtrisColors.TextSecondary,
                    fontSize = 12.sp
                )
                repo.lastError?.let { err ->
                    Text(
                        text = err,
                        color = AtrisColors.Error,
                        fontSize = 12.sp
                    )
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                val uninstalledCount = remember(view.sources) {
                    view.sources.count { it.installState == RepoSourceInstallState.NOT_INSTALLED }
                }
                if (uninstalledCount > 0) {
                    TvFocusButton(
                        text = stringResource(
                            if (isInstallingAll) R.string.resources_installing_all else R.string.resources_install_all,
                            uninstalledCount
                        ),
                        icon = Icons.Default.Download,
                        isPrimary = true,
                        enabled = !isInstallingAll,
                        onClick = onInstallAll
                    )
                }
                if (view.updateCount > 0) {
                    TvFocusButton(
                        text = stringResource(
                            if (isUpdatingAll) R.string.resources_updating else R.string.resources_update_all,
                            view.updateCount
                        ),
                        icon = Icons.Default.ArrowUpward,
                        isPrimary = true,
                        enabled = !isUpdatingAll,
                        onClick = onUpdateAll
                    )
                }
                TvFocusButton(
                    text = stringResource(
                        if (isRefreshing) R.string.resources_refreshing_repos else R.string.resources_refresh_repo
                    ),
                    icon = Icons.Default.Refresh,
                    enabled = !isRefreshing,
                    onClick = onRefresh
                )
                TvFocusButton(
                    text = stringResource(R.string.resources_remove_repo),
                    icon = Icons.Default.Delete,
                    onClick = onRequestRemove
                )
            }
        }

        if (isConfirmingRemove) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TvFocusButton(
                    text = stringResource(R.string.resources_remove_repo_keep),
                    onClick = onConfirmRemoveKeep
                )
                TvFocusButton(
                    text = stringResource(R.string.resources_remove_repo_all),
                    onClick = onConfirmRemoveWithSources
                )
                TvFocusButton(
                    text = stringResource(R.string.action_cancel),
                    onClick = onRequestRemove
                )
            }
        }
    }
}

@Composable
private fun RepoCatalogSourceCard(
    item: RepoCatalogSource,
    isBusy: Boolean,
    onInstallOrUpdate: () -> Unit,
    onRemove: () -> Unit
) {
    val isUpdate = item.installState == RepoSourceInstallState.UPDATE_AVAILABLE
    val isInstalled = item.installState == RepoSourceInstallState.INSTALLED

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(
                if (isUpdate) AtrisColors.Warning.copy(alpha = 0.06f) else AtrisColors.Surface
            )
            .border(
                width = if (isUpdate) 1.5.dp else 1.dp,
                color = if (isUpdate) AtrisColors.Warning.copy(alpha = 0.48f) else AtrisColors.CardBorder,
                shape = RoundedCornerShape(14.dp)
            )
            .padding(16.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f).padding(end = 16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = item.name,
                    style = MaterialTheme.typography.titleMedium
                )
                BadgePill(
                    text = if (isUpdate && item.installedVersion != null) {
                        "v${item.installedVersion} → v${item.version}"
                    } else {
                        "v${item.version}"
                    },
                    color = if (isUpdate) AtrisColors.Warning else AtrisColors.AccentCyan
                )
                if (isInstalled) {
                    BadgePill(
                        text = stringResource(R.string.resources_installed_badge),
                        color = AtrisColors.Success
                    )
                }
                item.supportedTypes.forEach { mediaType ->
                    BadgePill(text = mediaType.name, color = AtrisColors.TextSecondary)
                }
            }
            item.description?.let { desc ->
                Text(
                    text = desc,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (isUpdate) {
                TvFocusButton(
                    text = stringResource(
                        if (isBusy) R.string.resources_updating else R.string.resources_update_action
                    ),
                    icon = Icons.Default.ArrowUpward,
                    isPrimary = true,
                    enabled = !isBusy,
                    onClick = onInstallOrUpdate
                )
            } else if (!isInstalled) {
                TvFocusButton(
                    text = stringResource(
                        if (isBusy) R.string.resources_installing else R.string.resources_install_action
                    ),
                    icon = Icons.Default.Download,
                    isPrimary = true,
                    enabled = !isBusy,
                    onClick = onInstallOrUpdate
                )
            }

            if (isInstalled || isUpdate) {
                TvFocusButton(
                    text = stringResource(R.string.action_remove),
                    icon = Icons.Default.Delete,
                    enabled = !isBusy,
                    onClick = onRemove
                )
            }
        }
    }
}

@Composable
private fun LanPasteCard(
    isRunning: Boolean,
    isEnabled: Boolean,
    serverState: LanServerState,
    serverUrl: String?,
    pairingPin: String?,
    lastStatus: String?,
    onToggle: () -> Unit,
    onRegeneratePin: () -> Unit
) {
    val statusText = when {
        serverState == LanServerState.STARTING -> stringResource(R.string.resources_lan_starting)
        serverState == LanServerState.STOPPING -> stringResource(R.string.resources_lan_stopping)
        serverState == LanServerState.ERROR -> stringResource(R.string.resources_lan_error)
        isRunning && serverUrl != null -> stringResource(R.string.resources_lan_running, serverUrl)
        else -> stringResource(R.string.resources_lan_stopped)
    }
    val statusColor = when (serverState) {
        LanServerState.RUNNING -> AtrisColors.AccentCyan
        LanServerState.ERROR -> AtrisColors.Error
        LanServerState.STARTING, LanServerState.STOPPING -> AtrisColors.SecondaryIndigo
        LanServerState.STOPPED -> AtrisColors.TextSecondary
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(AtrisColors.Surface)
            .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(14.dp))
            .padding(18.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f).padding(end = 16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Wifi,
                    contentDescription = null,
                    tint = if (isRunning) AtrisColors.Success else AtrisColors.AccentCyan
                )
                Text(
                    text = stringResource(R.string.resources_lan_title),
                    style = MaterialTheme.typography.titleMedium
                )
            }
            Text(
                text = stringResource(R.string.resources_lan_desc),
                style = MaterialTheme.typography.bodyMedium
            )
            Text(
                text = statusText,
                color = statusColor,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold
            )
            if (isRunning && pairingPin != null) {
                Text(
                    text = stringResource(R.string.resources_lan_pin, pairingPin),
                    color = AtrisColors.Success,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.5.sp
                )
                Text(
                    text = stringResource(R.string.resources_lan_pin_hint),
                    color = AtrisColors.TextSecondary,
                    fontSize = 13.sp
                )
            }
            lastStatus?.let { msg ->
                Text(
                    text = msg,
                    color = AtrisColors.SecondaryIndigo,
                    fontSize = 13.sp
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (isRunning) {
                TvFocusButton(
                    text = stringResource(R.string.resources_lan_new_pin),
                    icon = Icons.Default.Refresh,
                    onClick = onRegeneratePin
                )
            }
            TvFocusButton(
                text = stringResource(
                    if (isEnabled) R.string.resources_lan_stop else R.string.resources_lan_start
                ),
                isPrimary = !isEnabled,
                onClick = onToggle
            )
        }
    }
}

@Composable
private fun CloudSyncCard(
    state: CloudSyncState,
    onStartDeviceLogin: () -> Unit,
    onCancelDeviceLogin: () -> Unit,
    onSyncNow: () -> Unit,
    onSignOut: () -> Unit
) {
    val lastSyncedText = remember(state.lastSyncedAt) {
        if (state.lastSyncedAt > 0L) {
            DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
                .format(Date(state.lastSyncedAt))
        } else {
            null
        }
    }

    val countdownText = remember(state.remainingSeconds) {
        val mins = state.remainingSeconds / 60
        val secs = state.remainingSeconds % 60
        "%d:%02d".format(mins, secs)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(AtrisColors.Surface)
            .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(14.dp))
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f).padding(end = 16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.Cloud,
                        contentDescription = null,
                        tint = if (state.isSignedIn) AtrisColors.Success else AtrisColors.AccentCyan
                    )
                    Text(
                        text = "Cloud Sync (Optional)",
                        style = MaterialTheme.typography.titleMedium
                    )
                    BadgePill(
                        text = if (state.isSignedIn) "Connected" else "Optional",
                        color = if (state.isSignedIn) AtrisColors.Success else AtrisColors.TextSecondary
                    )
                }

                Text(
                    text = if (state.isSignedIn) {
                        "Signed in as ${state.email ?: "Account"}. Sync watch progress, watchlist, and sources across devices."
                    } else {
                        "Keep Local LAN Sync as your primary offline method, or optionally link a cloud account using a 6-digit code from another device."
                    },
                    style = MaterialTheme.typography.bodyMedium
                )

                if (state.isSignedIn && lastSyncedText != null) {
                    Text(
                        text = "Last synced: $lastSyncedText",
                        color = AtrisColors.AccentCyan,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium
                    )
                }

                state.statusMessage?.let { msg ->
                    Text(
                        text = msg,
                        color = AtrisColors.SecondaryIndigo,
                        fontSize = 13.sp
                    )
                }

                state.error?.let { err ->
                    Text(
                        text = err,
                        color = AtrisColors.Error,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium
                    )
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (state.isSignedIn) {
                    TvFocusButton(
                        text = if (state.isSyncing) "Syncing..." else "Sync Now",
                        icon = Icons.Default.Refresh,
                        isPrimary = true,
                        enabled = !state.isSyncing,
                        onClick = onSyncNow
                    )
                    TvFocusButton(
                        text = "Sign Out",
                        icon = Icons.Default.Close,
                        enabled = !state.isSyncing,
                        onClick = onSignOut
                    )
                } else if (state.isDeviceLoginPending) {
                    TvFocusButton(
                        text = "Cancel",
                        icon = Icons.Default.Close,
                        onClick = onCancelDeviceLogin
                    )
                } else {
                    TvFocusButton(
                        text = "Link via 6-Digit Code",
                        icon = Icons.Default.Link,
                        isPrimary = true,
                        onClick = onStartDeviceLogin
                    )
                }
            }
        }

        if (!state.isSignedIn && state.isDeviceLoginPending && !state.deviceLoginCode.isNullOrBlank()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(AtrisColors.ElevatedCard)
                    .border(1.5.dp, AtrisColors.AccentCyan.copy(alpha = 0.55f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 20.dp, vertical = 14.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        text = "Enter this code on Desktop or Mobile (Cloud Sync -> Approve TV)",
                        style = MaterialTheme.typography.bodyMedium
                    )
                    Text(
                        text = state.deviceLoginCode,
                        color = AtrisColors.Success,
                        fontSize = 32.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 6.sp
                    )
                }
                Column(
                    horizontalAlignment = Alignment.End,
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Text(
                        text = "Waiting for approval...",
                        color = AtrisColors.AccentCyan,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        text = "Expires in $countdownText",
                        color = AtrisColors.TextSecondary,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold
                    )
                }
            }
        }
    }
}

@Composable
private fun SourceItemCard(
    source: InstalledSource,
    isPrimaryMovie: Boolean,
    isPrimaryTv: Boolean,
    isPrimaryAnime: Boolean,
    isTesting: Boolean,
    healthResult: SourceHealthResult?,
    updateVersion: String?,
    isUpdating: Boolean,
    onUpdate: (() -> Unit)?,
    onToggleEnabled: () -> Unit,
    onTest: () -> Unit,
    onRemove: () -> Unit
) {
    val hasUpdate = updateVersion != null && onUpdate != null
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(
                if (hasUpdate) AtrisColors.Warning.copy(alpha = 0.06f) else AtrisColors.Surface
            )
            .border(
                width = if (hasUpdate) 1.5.dp else 1.dp,
                color = if (hasUpdate) AtrisColors.Warning.copy(alpha = 0.48f) else AtrisColors.CardBorder,
                shape = RoundedCornerShape(14.dp)
            )
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f).padding(end = 12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = source.name,
                        style = MaterialTheme.typography.titleLarge
                    )
                    BadgePill(
                        text = source.driverType.name,
                        color = AtrisColors.SecondaryIndigo
                    )
                    if (source.isBuiltIn) {
                        BadgePill(
                            text = stringResource(R.string.resources_builtin),
                            color = AtrisColors.AccentCyan
                        )
                    }
                    if (isPrimaryMovie) {
                        BadgePill(
                            text = stringResource(R.string.resources_primary_movie),
                            color = AtrisColors.Success
                        )
                    }
                    if (isPrimaryTv) {
                        BadgePill(
                            text = stringResource(R.string.resources_primary_tv),
                            color = AtrisColors.Success
                        )
                    }
                    if (isPrimaryAnime) {
                        BadgePill(
                            text = stringResource(R.string.resources_primary_anime),
                            color = AtrisColors.Success
                        )
                    }
                    if (hasUpdate) {
                        BadgePill(
                            text = "v${source.version} → v$updateVersion",
                            color = AtrisColors.Warning
                        )
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    source.supportedTypes.forEach { mediaType ->
                        BadgePill(
                            text = mediaType.name,
                            color = AtrisColors.TextSecondary
                        )
                    }
                }
                Text(
                    text = "${source.baseUrl} • v${source.version}",
                    style = MaterialTheme.typography.bodyMedium
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (updateVersion != null && onUpdate != null) {
                    TvFocusButton(
                        text = if (isUpdating) {
                            stringResource(R.string.resources_updating)
                        } else {
                            stringResource(R.string.resources_update_to_version, updateVersion)
                        },
                        icon = Icons.Default.ArrowUpward,
                        isPrimary = true,
                        enabled = !isUpdating,
                        onClick = onUpdate
                    )
                }
                TvFocusButton(
                    text = stringResource(
                        if (source.enabled) R.string.resources_enabled else R.string.resources_disabled
                    ),
                    icon = Icons.Default.CheckCircle,
                    isPrimary = source.enabled && !hasUpdate,
                    onClick = onToggleEnabled
                )
                TvFocusButton(
                    text = stringResource(
                        if (isTesting) R.string.resources_testing else R.string.resources_test
                    ),
                    icon = Icons.Default.Speed,
                    enabled = !isTesting,
                    onClick = onTest
                )
                if (!source.isBuiltIn) {
                    TvFocusButton(
                        text = stringResource(R.string.action_remove),
                        icon = Icons.Default.Delete,
                        onClick = onRemove
                    )
                }
            }
        }

        healthResult?.let { res ->
            val msg = if (res.ok) {
                stringResource(R.string.resources_test_ok, res.latencyMs, res.itemCount)
            } else {
                stringResource(R.string.resources_test_fail, res.error ?: "Unknown")
            }
            Text(
                text = msg,
                color = if (res.ok) AtrisColors.Success else AtrisColors.Error,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium
            )
        }
    }
}

@Composable
private fun BadgePill(text: String, color: Color) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(color.copy(alpha = 0.16f))
            .padding(horizontal = 8.dp, vertical = 3.dp)
    ) {
        Text(
            text = text,
            color = color,
            fontSize = 12.sp,
            fontWeight = FontWeight.Bold
        )
    }
}

@Composable
private fun AddSourceUrlDialog(
    isAdding: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onSubmit: (String) -> Unit
) {
    var urlInput by remember { mutableStateOf("") }
    val inputFocusRequester = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        runCatching { inputFocusRequester.requestFocus() }
    }

    Dialog(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .widthIn(min = 420.dp, max = 560.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(AtrisColors.Surface)
                .border(1.dp, AtrisColors.CardBorder, RoundedCornerShape(16.dp))
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Icon(
                    imageVector = Icons.Default.Link,
                    contentDescription = null,
                    tint = AtrisColors.AccentCyan
                )
                Text(
                    text = stringResource(R.string.resources_add_dialog_title),
                    style = MaterialTheme.typography.titleLarge
                )
            }

            OutlinedTextField(
                value = urlInput,
                onValueChange = { urlInput = it },
                placeholder = {
                    Text(
                        text = stringResource(R.string.resources_add_dialog_hint),
                        color = AtrisColors.TextSecondary
                    )
                },
                singleLine = true,
                shape = RoundedCornerShape(10.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = AtrisColors.AccentCyan,
                    unfocusedBorderColor = AtrisColors.CardBorder,
                    focusedTextColor = AtrisColors.TextPrimary,
                    unfocusedTextColor = AtrisColors.TextPrimary,
                    focusedContainerColor = AtrisColors.Background,
                    unfocusedContainerColor = AtrisColors.Background
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .focusRequester(inputFocusRequester)
            )

            error?.let {
                Text(
                    text = it,
                    color = AtrisColors.Error,
                    fontSize = 13.sp
                )
            }

            if (isAdding) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    CircularProgressIndicator(color = AtrisColors.AccentCyan)
                    Text(
                        text = stringResource(R.string.resources_adding),
                        style = MaterialTheme.typography.bodyMedium
                    )
                }
            }

            Spacer(modifier = Modifier.height(4.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End
            ) {
                TvFocusButton(
                    text = stringResource(R.string.action_cancel),
                    onClick = onDismiss
                )
                Spacer(modifier = Modifier.padding(horizontal = 6.dp))
                TvFocusButton(
                    text = stringResource(R.string.action_add),
                    isPrimary = true,
                    enabled = !isAdding && urlInput.isNotBlank(),
                    onClick = { onSubmit(urlInput) }
                )
            }
        }
    }
}
