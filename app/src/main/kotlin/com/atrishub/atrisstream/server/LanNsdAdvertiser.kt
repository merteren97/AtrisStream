package com.atrishub.atrisstream.server

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.util.Log
import com.atrishub.atrisstream.BuildConfig
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Registers the TV's LAN sync HTTP server via Android's [NsdManager] so
 * AtrisStream Desktop can discover it automatically over local Wi-Fi.
 *
 * All NSD operations are serialized off the main thread via a [Mutex], wait
 * briefly for unregistration before re-registering, and retry transient
 * failures with exponential backoff.
 */
class LanNsdAdvertiser(
    private val context: Context,
    private val onStatus: ((registered: Boolean, errorCode: Int?) -> Unit)? = null
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()

    @Volatile
    private var desiredPort: Int? = null
    private var nsdManager: NsdManager? = null
    private var registrationListener: NsdManager.RegistrationListener? = null
    private var pendingUnregister: CompletableDeferred<Unit>? = null
    private var retryJob: Job? = null

    fun register(port: Int) {
        desiredPort = port
        retryJob?.cancel()
        scope.launch {
            mutex.withLock {
                if (desiredPort != port) return@withLock
                unregisterLocked()
                registerLocked(port, attempt = 0)
            }
        }
    }

    fun reregister(port: Int) {
        desiredPort = port
        retryJob?.cancel()
        scope.launch {
            mutex.withLock {
                if (desiredPort != port) return@withLock
                unregisterLocked()
                registerLocked(port, attempt = 0)
            }
        }
    }

    fun unregister() {
        desiredPort = null
        retryJob?.cancel()
        retryJob = null
        scope.launch {
            mutex.withLock {
                unregisterLocked()
            }
        }
    }

    private suspend fun unregisterLocked() {
        val listener = registrationListener ?: return
        val manager = nsdManager
        val deferred = pendingUnregister ?: CompletableDeferred()
        registrationListener = null
        nsdManager = null
        pendingUnregister = null

        runCatching {
            manager?.unregisterService(listener)
        }.onFailure { err ->
            Log.w(TAG, "unregisterService failed: ${err.message}")
            deferred.complete(Unit)
        }

        val completed = withTimeoutOrNull(UNREGISTER_TIMEOUT_MS) {
            deferred.await()
            true
        } ?: false
        if (!completed) {
            Log.w(TAG, "Timed out waiting for NSD unregistration")
        }
        onStatus?.invoke(false, null)
    }

    private fun registerLocked(port: Int, attempt: Int) {
        runCatching {
            val manager = context.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return
            val modelName = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android TV"
            val pkg = context.packageName
            val servicePrefix = if (pkg.endsWith(".debug")) "AtrisStream-Debug" else "AtrisStream"
            val serviceInfo = NsdServiceInfo().apply {
                serviceName = "$servicePrefix-$modelName"
                serviceType = SERVICE_TYPE
                setPort(port)
                runCatching {
                    setAttribute("packageId", pkg)
                    setAttribute("version", BuildConfig.VERSION_NAME)
                    setAttribute("platform", "android_tv")
                }
            }
            val unregDeferred = CompletableDeferred<Unit>()
            val listener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(info: NsdServiceInfo) {
                    Log.i(TAG, "Registered NSD service on port $port")
                    onStatus?.invoke(true, null)
                }

                override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                    Log.w(TAG, "NSD registration failed (code=$errorCode, attempt=$attempt)")
                    onStatus?.invoke(false, errorCode)
                    scheduleRetry(port, attempt)
                }

                override fun onServiceUnregistered(info: NsdServiceInfo) {
                    unregDeferred.complete(Unit)
                }

                override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                    Log.w(TAG, "NSD unregistration failed (code=$errorCode)")
                    unregDeferred.complete(Unit)
                }
            }
            nsdManager = manager
            registrationListener = listener
            pendingUnregister = unregDeferred
            manager.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, listener)
        }.onFailure { err ->
            Log.w(TAG, "registerService threw: ${err.message}")
            onStatus?.invoke(false, -1)
            scheduleRetry(port, attempt)
        }
    }

    private fun scheduleRetry(port: Int, attempt: Int) {
        if (attempt >= MAX_REGISTER_RETRIES) return
        if (desiredPort != port) return
        val delayMs = BASE_RETRY_DELAY_MS shl attempt
        retryJob?.cancel()
        retryJob = scope.launch {
            delay(delayMs)
            mutex.withLock {
                if (desiredPort != port) return@withLock
                registrationListener = null
                nsdManager = null
                pendingUnregister = null
                registerLocked(port, attempt + 1)
            }
        }
    }

    companion object {
        const val SERVICE_TYPE = "_atrisstream._tcp."
        private const val TAG = "AtrisLanNsd"
        private const val UNREGISTER_TIMEOUT_MS = 2_000L
        private const val BASE_RETRY_DELAY_MS = 1_000L
        private const val MAX_REGISTER_RETRIES = 3
    }
}
