package com.atrishub.atrisstream.di

import android.app.ActivityManager
import android.content.Context
import coil.ImageLoader
import coil.decode.BitmapFactoryDecoder
import coil.disk.DiskCache
import coil.memory.MemoryCache
import com.atrishub.atrisstream.core.database.AtrisDatabase
import com.atrishub.atrisstream.core.database.preferences.UserPreferencesRepository
import com.atrishub.atrisstream.core.database.repository.AtrisRepository
import com.atrishub.atrisstream.core.network.AtrisNetworkClient
import com.atrishub.atrisstream.core.sourceengine.SourceManager
import com.atrishub.atrisstream.server.LanPasteServer
import com.atrishub.atrisstream.sync.CloudSyncManager
import com.atrishub.atrisstream.tvhome.TvHomeSyncManager
import com.atrishub.atrisstream.update.AppUpdateManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * Manual constructor-based dependency container for AtrisStream.
 */
class AppContainer(context: Context) {
    private val appContext = context.applicationContext

    val appScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val isLowRamDevice: Boolean = run {
        val am = appContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        if (am == null) {
            false
        } else {
            val memInfo = ActivityManager.MemoryInfo()
            am.getMemoryInfo(memInfo)
            am.isLowRamDevice ||
                am.memoryClass <= 192 ||
                (memInfo.totalMem in 1L..2_147_483_648L)
        }
    }

    private val networkClientLazy = lazy {
        AtrisNetworkClient(
            cacheDir = appContext.cacheDir.resolve("http_cache"),
            cacheSizeBytes = if (isLowRamDevice) 8L * 1024 * 1024 else 14L * 1024 * 1024
        )
    }

    val networkClient: AtrisNetworkClient by networkClientLazy

    val isNetworkClientInitialized: Boolean
        get() = networkClientLazy.isInitialized()

    val database: AtrisDatabase = AtrisDatabase.getInstance(appContext)

    val repository: AtrisRepository = AtrisRepository(database)

    val preferencesRepository: UserPreferencesRepository = UserPreferencesRepository(appContext)

    val sourceManager: SourceManager by lazy {
        SourceManager(
            networkClient = networkClient,
            repository = repository,
            preferencesRepository = preferencesRepository,
            isLowRamDevice = isLowRamDevice
        )
    }

    private val imageLoaderLazy = lazy {
        ImageLoader.Builder(appContext)
            .okHttpClient(networkClient.baseClient)
            .components {
                add(BitmapFactoryDecoder.Factory(maxParallelism = if (isLowRamDevice) 2 else 4))
            }
            .memoryCache {
                MemoryCache.Builder(appContext)
                    .maxSizePercent(if (isLowRamDevice) 0.09 else 0.12)
                    .build()
            }
            .diskCache {
                DiskCache.Builder()
                    .directory(appContext.cacheDir.resolve("image_cache"))
                    .maxSizeBytes(if (isLowRamDevice) 48L * 1024 * 1024 else 64L * 1024 * 1024)
                    .build()
            }
            .allowRgb565(true)
            .crossfade(false)
            .build()
    }

    val imageLoader: ImageLoader by imageLoaderLazy

    val isImageLoaderInitialized: Boolean
        get() = imageLoaderLazy.isInitialized()

    val updateManager: AppUpdateManager by lazy {
        AppUpdateManager(
            context = appContext,
            okHttpClient = networkClient.baseClient
        )
    }

    private val lanPasteServerLazy = lazy {
        LanPasteServer(
            sourceManager = sourceManager,
            repository = repository,
            database = database,
            context = appContext,
            appUpdateManager = updateManager,
            preferencesRepository = preferencesRepository,
            isLowRamDevice = isLowRamDevice
        )
    }

    val lanPasteServer: LanPasteServer by lanPasteServerLazy

    val isLanPasteServerInitialized: Boolean
        get() = lanPasteServerLazy.isInitialized()

    val cloudSyncManager: CloudSyncManager by lazy {
        CloudSyncManager(
            context = appContext,
            okHttpClient = networkClient.baseClient,
            repository = repository,
            appScope = appScope,
            sourceManager = sourceManager
        )
    }

    val tvHomeSyncManager: TvHomeSyncManager by lazy {
        TvHomeSyncManager(
            context = appContext,
            repository = repository,
            preferencesRepository = preferencesRepository,
            appScope = appScope
        )
    }
}
