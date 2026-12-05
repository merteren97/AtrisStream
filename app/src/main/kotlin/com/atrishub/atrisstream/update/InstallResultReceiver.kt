package com.atrishub.atrisstream.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.atrishub.atrisstream.AtrisApplication

/**
 * Receives [android.content.pm.PackageInstaller] session callbacks and routes them to [AppUpdateManager].
 */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        (context.applicationContext as? AtrisApplication)
            ?.container
            ?.updateManager
            ?.onInstallSessionResult(intent)
    }
}
