package com.atrishub.atrisstream

import android.content.Intent
import android.os.Bundle
import android.os.StrictMode
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.atrishub.atrisstream.BuildConfig
import com.atrishub.atrisstream.tvhome.TvDeepLink
import com.atrishub.atrisstream.tvhome.TvDeepLinkTarget
import com.atrishub.atrisstream.ui.AtrisApp
import com.atrishub.atrisstream.ui.theme.AtrisStreamTheme
import com.atrishub.atrisstream.update.UpdateUiState
import com.atrishub.atrisstream.util.LocaleHelper
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/**
 * Main entry point for AtrisStream on Android TV / Google TV.
 */
class MainActivity : ComponentActivity() {
    private val pendingDeepLink = MutableStateFlow<TvDeepLinkTarget?>(null)
    private val startLanRunnable = Runnable {
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
            (application as AtrisApplication).container.lanPasteServer.startIfEnabled()
        }
    }

    override fun onStart() {
        super.onStart()
        window.decorView.removeCallbacks(startLanRunnable)
        window.decorView.post(startLanRunnable)
    }

    override fun onStop() {
        window.decorView.removeCallbacks(startLanRunnable)
        (application as AtrisApplication).container.lanPasteServer.requestStop(debounceMs = 1500L)
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
        val container = (application as AtrisApplication).container
        pendingDeepLink.value = TvDeepLink.parseUri(intent?.dataString)

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                container.updateManager.state.collect { updateState ->
                    if (updateState is UpdateUiState.AwaitingUserConfirmation) {
                        container.updateManager.consumePendingConfirmation(this@MainActivity)
                    }
                }
            }
        }

        setContent {
            val appLanguage by container.preferencesRepository.appLanguage.collectAsState(initial = "system")
            val accentTheme by container.preferencesRepository.accentTheme.collectAsState(initial = "cyan")
            val deepLinkTarget by pendingDeepLink.collectAsState()
            val localizedContext = remember(appLanguage, this) {
                LocaleHelper.localizedContext(this, appLanguage)
            }

            CompositionLocalProvider(LocalContext provides localizedContext) {
                AtrisStreamTheme(accentThemeId = accentTheme) {
                    AtrisApp(
                        container = container,
                        pendingDeepLink = deepLinkTarget,
                        onDeepLinkConsumed = { pendingDeepLink.value = null }
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        TvDeepLink.parseUri(intent.dataString)?.let { target ->
            pendingDeepLink.value = target
        }
    }
}
