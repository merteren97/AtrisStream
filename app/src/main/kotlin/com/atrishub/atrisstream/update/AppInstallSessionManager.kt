package com.atrishub.atrisstream.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.io.FileInputStream

/**
 * Installs downloaded APK updates using Android's [PackageInstaller.Session] API
 * so install results and conflict codes are reported back to [InstallResultReceiver].
 */
object AppInstallSessionManager {

    fun installApk(context: Context, apkFile: File): Int {
        val appContext = context.applicationContext
        val packageInstaller = appContext.packageManager.packageInstaller

        // Abandon any stale sessions owned by this app before creating a new one.
        packageInstaller.mySessions.forEach { info ->
            runCatching { packageInstaller.abandonSession(info.sessionId) }
        }

        val params = PackageInstaller.SessionParams(
            PackageInstaller.SessionParams.MODE_FULL_INSTALL
        ).apply {
            setAppPackageName(appContext.packageName)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setInstallReason(PackageManager.INSTALL_REASON_USER)
            }
            setSize(apkFile.length())
        }

        val sessionId = packageInstaller.createSession(params)
        try {
            packageInstaller.openSession(sessionId).use { session ->
                session.openWrite("base.apk", 0L, apkFile.length()).use { out ->
                    FileInputStream(apkFile).use { input ->
                        input.copyTo(out)
                    }
                    session.fsync(out)
                }

                val callbackIntent = Intent(appContext, InstallResultReceiver::class.java)
                val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                } else {
                    PendingIntent.FLAG_UPDATE_CURRENT
                }
                val pendingIntent = PendingIntent.getBroadcast(
                    appContext,
                    sessionId,
                    callbackIntent,
                    flags
                )
                session.commit(pendingIntent.intentSender)
            }
            return sessionId
        } catch (t: Throwable) {
            runCatching { packageInstaller.abandonSession(sessionId) }
            throw t
        }
    }

    fun abandonSession(context: Context, sessionId: Int) {
        runCatching {
            context.applicationContext.packageManager.packageInstaller.abandonSession(sessionId)
        }
    }
}
