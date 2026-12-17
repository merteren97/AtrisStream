package com.atrishub.atrisstream

import android.content.Intent
import android.os.Bundle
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

    override fun onStart() {
        super.onStart()
        (application as AtrisApplication).container.lanPasteServer.startIfEnabled()
    }

    override fun onStop() {
        (application as AtrisApplication).container.lanPasteServer.stop()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
