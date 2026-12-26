package com.atrishub.atrisstream

import android.app.Application
import android.content.ComponentCallbacks2
import android.os.StrictMode
import coil.ImageLoader
import coil.ImageLoaderFactory
import com.atrishub.atrisstream.di.AppContainer
import kotlinx.coroutines.launch

/**
 * Application class initializing [AppContainer], Coil [ImageLoader], and built-in sources.
 */
class AtrisApplication : Application(), ImageLoaderFactory {

    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        if (BuildConfig.DEBUG) {
            StrictMode.setThreadPolicy(
                StrictMode.ThreadPolicy.Builder()
                    .detectDiskReads()
                    .detectDiskWrites()
                    .detectNetwork()
                    .penaltyLog()
                    .build()
            )
        }
        container = AppContainer(this)
        container.tvHomeSyncManager.startObserving()
        container.appScope.launch {
            container.sourceManager.initialize()
        }
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (!::container.isInitialized) return
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW || level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
            if (container.isImageLoaderInitialized) {
                container.imageLoader.memoryCache?.clear()
            }
            if (container.isNetworkClientInitialized) {
                container.appScope.launch {
                    container.networkClient.baseClient.connectionPool.evictAll()
                }
            }
            container.sourceManager.trimMemory()
        } else if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE) {
            if (container.isImageLoaderInitialized) {
                container.imageLoader.memoryCache?.trimMemory(level)
            }
            container.sourceManager.trimMemory()
        }
    }

    override fun newImageLoader(): ImageLoader = container.imageLoader
}
