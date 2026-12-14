import fs from "node:fs";
import path from "node:path";

function resolveDesktopDir() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, "src-tauri", "gen", "android"))) {
    return cwd;
  }
  const nested = path.join(cwd, "desktop");
  if (fs.existsSync(path.join(nested, "src-tauri", "gen", "android"))) {
    return nested;
  }
  throw new Error(`Generated Android project not found under ${cwd}/src-tauri/gen/android. Run 'tauri android init' first.`);
}

function patchManifest(manifestPath) {
  let xml = fs.readFileSync(manifestPath, "utf8");
  let changed = false;

  if (!xml.includes("android.permission.INTERNET")) {
    const anchor = xml.includes("<application") ? "<application" : "</manifest>";
    xml = xml.replace(anchor, `    <uses-permission android:name="android.permission.INTERNET" />\n\n    ${anchor}`);
    changed = true;
  }

  if (!xml.includes("android.permission.CHANGE_WIFI_MULTICAST_STATE")) {
    const anchor = xml.includes("<application") ? "<application" : "</manifest>";
    xml = xml.replace(anchor, `    <uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />\n    ${anchor}`);
    changed = true;
  }

  if (!xml.includes("android.permission.REQUEST_INSTALL_PACKAGES")) {
    const anchor = xml.includes("<application") ? "<application" : "</manifest>";
    xml = xml.replace(anchor, `    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n    ${anchor}`);
    changed = true;
  }

  if (!xml.includes("atris_update_paths") && xml.includes("</application>")) {
    const providerBlock =
      `        <provider\n` +
      `            android:name="androidx.core.content.FileProvider"\n` +
      `            android:authorities="\${applicationId}.fileprovider"\n` +
      `            android:exported="false"\n` +
      `            android:grantUriPermissions="true">\n` +
      `            <meta-data\n` +
      `                android:name="android.support.FILE_PROVIDER_PATHS"\n` +
      `                android:resource="@xml/atris_update_paths" />\n` +
      `        </provider>\n`;
    xml = xml.replace("</application>", `${providerBlock}    </application>`);
    changed = true;
  }

  // Local stream proxy (127.0.0.1) and LAN TV sync require cleartext HTTP support.
  if (!xml.includes("android:usesCleartextTraffic")) {
    xml = xml.replace("<application", '<application android:usesCleartextTraffic="true"');
    changed = true;
  }

  // Default to portrait app-wide and handle orientation/size changes without recreating MainActivity.
  if (!xml.includes("android:screenOrientation")) {
    xml = xml.replace("<activity", '<activity\n            android:screenOrientation="portrait"');
    changed = true;
  }

  if (!xml.includes("android:configChanges")) {
    xml = xml.replace(
      "<activity",
      '<activity\n            android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden"'
    );
    changed = true;
  } else if (!xml.includes("smallestScreenSize")) {
    xml = xml.replace(
      /android:configChanges="([^"]*)"/,
      (_m, existing) => `android:configChanges="${existing}|smallestScreenSize"`
    );
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(manifestPath, xml, "utf8");
    console.log(`Patched ${manifestPath}`);
  } else {
    console.log(`AndroidManifest.xml already up to date (${manifestPath}).`);
  }
}

function findMainActivity(javaRootDir) {
  if (!fs.existsSync(javaRootDir)) {
    return null;
  }
  for (const entry of fs.readdirSync(javaRootDir, { withFileTypes: true })) {
    const fullPath = path.join(javaRootDir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivity(fullPath);
      if (found) return found;
    } else if (entry.isFile() && entry.name === "MainActivity.kt") {
      return fullPath;
    }
  }
  return null;
}

function patchMainActivity(genAndroidDir) {
  const javaRootDir = path.join(genAndroidDir, "app", "src", "main", "java");
  const mainActivityPath = findMainActivity(javaRootDir);
  if (!mainActivityPath) {
    throw new Error(`MainActivity.kt not found under ${javaRootDir}`);
  }

  let kt = fs.readFileSync(mainActivityPath, "utf8");
  if (
    kt.includes("AtrisOrientationBridge") &&
    kt.includes("__atrisOrientation") &&
    kt.includes("AtrisAndroidBridge") &&
    kt.includes("__atrisAndroid") &&
    kt.includes("atris-orientation-change") &&
    kt.includes("OrientationEventListener") &&
    kt.includes("downloadAndInstallApk") &&
    kt.includes("mediaPlaybackRequiresUserGesture")
  ) {
    console.log(`MainActivity.kt already up to date (${mainActivityPath}).`);
    return;
  }

  const requiredImports = [
    "import android.content.Intent",
    "import android.content.pm.ActivityInfo",
    "import android.content.res.Configuration",
    "import android.hardware.SensorManager",
    "import android.net.Uri",
    "import android.os.Build",
    "import android.os.Bundle",
    "import android.provider.Settings",
    "import android.view.OrientationEventListener",
    "import android.view.WindowManager",
    "import android.webkit.JavascriptInterface",
    "import android.webkit.WebView",
    "import androidx.activity.OnBackPressedCallback",
    "import androidx.annotation.Keep",
    "import androidx.core.content.FileProvider",
    "import androidx.core.view.WindowCompat",
    "import androidx.core.view.WindowInsetsCompat",
    "import androidx.core.view.WindowInsetsControllerCompat",
    "import java.io.File",
    "import java.io.FileOutputStream",
    "import java.net.HttpURLConnection",
    "import java.net.URL",
    "import java.security.MessageDigest",
    "import java.util.concurrent.atomic.AtomicBoolean",
  ];

  const missingImports = requiredImports.filter((imp) => !kt.includes(imp));
  if (missingImports.length > 0) {
    const packageRe = /^(package\s+[^\r\n]+)$/m;
    if (packageRe.test(kt)) {
      kt = kt.replace(packageRe, `$1\n\n${missingImports.join("\n")}`);
    } else {
      kt = `${missingImports.join("\n")}\n\n${kt}`;
    }
  }

  const hasExistingOnCreate = /override\s+fun\s+onCreate\s*\(/.test(kt);

  const onCreateOverride = hasExistingOnCreate
    ? ""
    : `
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        initAtrisActivity()
    }
`;

  const bridgeInjection = `
    private var atrisWebView: WebView? = null
    private var atrisBackCallbackRegistered = false
    private var currentOrientationMode: String = "portrait"
    private var orientationListener: OrientationEventListener? = null
    private val atrisUpdateInProgress = AtomicBoolean(false)
    @Volatile
    private var atrisPendingApkFile: File? = null
${onCreateOverride}
    private fun initAtrisActivity() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val lp = window.attributes
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = lp
        }
        orientationListener = object : OrientationEventListener(this, SensorManager.SENSOR_DELAY_NORMAL) {
            override fun onOrientationChanged(orientation: Int) {
                if (orientation == ORIENTATION_UNKNOWN || currentOrientationMode != "player_auto") {
                    return
                }
                val isLandscapeAngle = (orientation in 70..110) || (orientation in 250..290)
                val isPortraitAngle = (orientation <= 20) || (orientation >= 340)
                if (!isLandscapeAngle && !isPortraitAngle) {
                    return
                }
                val currentlyLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
                if (isLandscapeAngle && !currentlyLandscape) {
                    requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                } else if (isPortraitAngle && currentlyLandscape) {
                    requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                }
            }
        }
    }

    override fun onPause() {
        orientationListener?.disable()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        if (currentOrientationMode == "player_auto") {
            orientationListener?.enable()
        }
    }

    override fun onDestroy() {
        orientationListener?.disable()
        orientationListener = null
        super.onDestroy()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val isLandscape = newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE
        applyImmersiveSystemBars(isLandscape)
        atrisWebView?.post {
            atrisWebView?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('atris-orientation-change',{detail:{landscape:$isLandscape}}));",
                null
            )
        }
    }

    internal fun applyImmersiveSystemBars(isLandscape: Boolean) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (isLandscape) {
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        atrisWebView = webView
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.addJavascriptInterface(AtrisOrientationBridge(this), "__atrisOrientation")
        webView.addJavascriptInterface(AtrisAndroidBridge(this), "__atrisAndroid")
        webView.setDownloadListener { url, _, _, _, _ ->
            if (!url.isNullOrBlank()) {
                openExternalUrlInSystemBrowser(url)
            }
        }
        if (!atrisBackCallbackRegistered) {
            atrisBackCallbackRegistered = true
            onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val wv = atrisWebView
                    if (wv != null) {
                        wv.evaluateJavascript(
                            "(function(){try{return window.__atrisHandleAndroidBack ? String(window.__atrisHandleAndroidBack()) : 'exit';}catch(e){return 'exit';}})()"
                        ) { result ->
                            if (result == null || result.contains("exit")) {
                                moveTaskToBack(true)
                            }
                        }
                    } else {
                        moveTaskToBack(true)
                    }
                }
            })
        }
    }

    internal fun openExternalUrlInSystemBrowser(url: String) {
        runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                startActivity(intent)
            } catch (_: Exception) {
                // Ignore if no browser/handler is available
            }
        }
    }

    internal fun dispatchAndroidUpdateEvent(
        stage: String,
        downloadedBytes: Long,
        totalBytes: Long,
        percent: Double,
        error: String? = null
    ) {
        val payload = org.json.JSONObject().apply {
            put("stage", stage)
            put("downloadedBytes", downloadedBytes)
            if (totalBytes > 0L) {
                put("totalBytes", totalBytes)
            } else {
                put("totalBytes", org.json.JSONObject.NULL)
            }
            put("percent", percent.coerceIn(0.0, 100.0))
            if (error != null) {
                put("error", error)
            } else {
                put("error", org.json.JSONObject.NULL)
            }
        }.toString()
        atrisWebView?.post {
            atrisWebView?.evaluateJavascript(
                "window.__atrisAndroidUpdateProgress && window.__atrisAndroidUpdateProgress($payload);",
                null
            )
        }
    }

    internal fun openUnknownSourcesSettings() {
        runOnUiThread {
            try {
                val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName")
                    )
                } else {
                    Intent(Settings.ACTION_SECURITY_SETTINGS)
                }
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                startActivity(intent)
            } catch (_: Exception) {
                try {
                    val fallback = Intent(Settings.ACTION_SECURITY_SETTINGS)
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(fallback)
                } catch (_: Exception) {
                    // Ignore
                }
            }
        }
    }

    internal fun launchPendingApkInstall() {
        val apkFile = atrisPendingApkFile
        if (apkFile == null || !apkFile.exists()) {
            dispatchAndroidUpdateEvent("error", 0L, 0L, 0.0, "Downloaded APK file is missing.")
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
            dispatchAndroidUpdateEvent("permission_required", apkFile.length(), apkFile.length(), 100.0, null)
            return
        }
        runOnUiThread {
            try {
                val contentUri = FileProvider.getUriForFile(
                    this,
                    "$packageName.fileprovider",
                    apkFile
                )
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(contentUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(installIntent)
                dispatchAndroidUpdateEvent("done", apkFile.length(), apkFile.length(), 100.0, null)
            } catch (e: Exception) {
                dispatchAndroidUpdateEvent("error", apkFile.length(), apkFile.length(), 100.0, e.message ?: "Failed to launch APK installer")
            }
        }
    }

    internal fun startApkDownloadAndInstall(url: String, expectedSha256: String?, fileName: String) {
        val trimmedUrl = url.trim()
        if (!trimmedUrl.startsWith("https://")) {
            dispatchAndroidUpdateEvent("error", 0L, 0L, 0.0, "Only HTTPS update URLs are allowed.")
            return
        }
        if (!atrisUpdateInProgress.compareAndSet(false, true)) {
            return
        }
        val safeName = fileName.trim()
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
            .ifBlank { "AtrisStream-update.apk" }
            .let { if (it.endsWith(".apk", ignoreCase = true)) it else "$it.apk" }

        Thread {
            var tmpFile: File? = null
            try {
                val updatesDir = File(cacheDir, "updates").apply { mkdirs() }
                updatesDir.listFiles()?.forEach { old ->
                    if (old.isFile) old.delete()
                }
                val finalFile = File(updatesDir, safeName)
                tmpFile = File(updatesDir, "$safeName.tmp")

                var currentUrl = trimmedUrl
                var conn: HttpURLConnection? = null
                for (hop in 0..5) {
                    val c = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 20_000
                        readTimeout = 30_000
                        instanceFollowRedirects = true
                        setRequestProperty("User-Agent", "AtrisStream-AndroidMobile")
                    }
                    val code = c.responseCode
                    if (code in 301..308 && code != 304) {
                        val loc = c.getHeaderField("Location")
                        c.disconnect()
                        if (loc.isNullOrBlank()) throw IllegalStateException("Redirect without Location header")
                        currentUrl = URL(URL(currentUrl), loc).toString()
                        continue
                    }
                    if (code !in 200..299) {
                        c.disconnect()
                        throw IllegalStateException("HTTP $code while downloading update")
                    }
                    conn = c
                    break
                }
                val activeConn = conn ?: throw IllegalStateException("Too many redirects while downloading update")
                val totalBytes = activeConn.contentLengthLong
                val digest = MessageDigest.getInstance("SHA-256")
                var downloaded = 0L
                var lastReportAt = 0L

                dispatchAndroidUpdateEvent("downloading", 0L, totalBytes, 0.0, null)

                activeConn.inputStream.use { input ->
                    FileOutputStream(tmpFile).use { output ->
                        val buffer = ByteArray(32 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            downloaded += read
                            val now = System.currentTimeMillis()
                            if (now - lastReportAt >= 180L) {
                                lastReportAt = now
                                val pct = if (totalBytes > 0L) (downloaded * 100.0) / totalBytes else 0.0
                                dispatchAndroidUpdateEvent("downloading", downloaded, totalBytes, pct, null)
                            }
                        }
                        output.flush()
                    }
                }
                activeConn.disconnect()

                val expected = expectedSha256?.trim()?.lowercase().orEmpty()
                if (expected.isNotEmpty()) {
                    dispatchAndroidUpdateEvent("verifying", downloaded, totalBytes.coerceAtLeast(downloaded), 100.0, null)
                    val actual = digest.digest().joinToString("") { "%02x".format(it) }
                    if (actual != expected) {
                        tmpFile.delete()
                        throw IllegalStateException("SHA-256 mismatch (expected $expected, got $actual)")
                    }
                }

                if (finalFile.exists()) finalFile.delete()
                if (!tmpFile.renameTo(finalFile)) {
                    throw IllegalStateException("Failed to finalize downloaded APK")
                }
                atrisPendingApkFile = finalFile
                dispatchAndroidUpdateEvent("installing", downloaded, totalBytes.coerceAtLeast(downloaded), 100.0, null)
                launchPendingApkInstall()
            } catch (e: Exception) {
                tmpFile?.delete()
                dispatchAndroidUpdateEvent("error", 0L, 0L, 0.0, e.message ?: "Update download failed")
            } finally {
                atrisUpdateInProgress.set(false)
            }
        }.apply {
            isDaemon = true
            start()
        }
    }

    @Keep
    public class AtrisAndroidBridge(private val activity: MainActivity) {
        @Keep
        @JavascriptInterface
        fun openExternalUrl(url: String) {
            if (url.isNotBlank()) {
                activity.openExternalUrlInSystemBrowser(url)
            }
        }

        @Keep
        @JavascriptInterface
        fun moveTaskToBack() {
            activity.runOnUiThread {
                activity.moveTaskToBack(true)
            }
        }

        @Keep
        @JavascriptInterface
        fun downloadAndInstallApk(url: String, expectedSha256: String, fileName: String) {
            activity.startApkDownloadAndInstall(url, expectedSha256, fileName)
        }

        @Keep
        @JavascriptInterface
        fun installPendingApk() {
            activity.launchPendingApkInstall()
        }

        @Keep
        @JavascriptInterface
        fun openUnknownSourcesSettings() {
            activity.openUnknownSourcesSettings()
        }
    }

    @Keep
    public class AtrisOrientationBridge(private val activity: MainActivity) {
        @Keep
        @JavascriptInterface
        fun setMode(mode: String) {
            activity.runOnUiThread {
                activity.currentOrientationMode = mode
                when (mode) {
                    "portrait" -> {
                        activity.orientationListener?.disable()
                        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                        activity.applyImmersiveSystemBars(false)
                    }
                    "player_auto" -> {
                        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
                        activity.orientationListener?.enable()
                        val isLandscape = activity.resources.configuration.orientation ==
                            Configuration.ORIENTATION_LANDSCAPE
                        activity.applyImmersiveSystemBars(isLandscape)
                    }
                    "landscape" -> {
                        activity.orientationListener?.disable()
                        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                        activity.applyImmersiveSystemBars(true)
                    }
                }
            }
        }
    }`;

  if (hasExistingOnCreate) {
    const superOnCreateRe = /(super\.onCreate\s*\([^)]*\))/;
    if (!superOnCreateRe.test(kt)) {
      throw new Error(`Existing onCreate found in ${mainActivityPath} without super.onCreate(...)`);
    }
    kt = kt.replace(superOnCreateRe, `$1\n        initAtrisActivity()`);
  }

  const openClassRe = /(class\s+MainActivity\s*:\s*TauriActivity\s*\(\s*\)\s*\{)/;
  const emptyClassRe = /(class\s+MainActivity\s*:\s*TauriActivity\s*\(\s*\))/;
  if (openClassRe.test(kt)) {
    kt = kt.replace(openClassRe, `$1${bridgeInjection}`);
  } else if (emptyClassRe.test(kt)) {
    kt = kt.replace(emptyClassRe, `$1 {${bridgeInjection}\n}`);
  } else {
    throw new Error(`Could not locate MainActivity class declaration in ${mainActivityPath}`);
  }

  fs.writeFileSync(mainActivityPath, kt, "utf8");
  console.log(`Patched ${mainActivityPath}`);
}

function patchTauriProperties(propsPath, versionName, versionCode) {
  if (!versionName && !versionCode) {
    return;
  }
  let content = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, "utf8") : "";
  const lines = content ? content.split(/\r?\n/) : [];
  const entries = new Map();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq !== -1) {
      entries.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
  }

  if (versionName) entries.set("tauri.android.versionName", versionName);
  if (versionCode) entries.set("tauri.android.versionCode", String(versionCode));

  const out = Array.from(entries.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("\n") + "\n";
  fs.writeFileSync(propsPath, out, "utf8");
  console.log(`Updated ${propsPath} (versionName=${versionName || "<unchanged>"}, versionCode=${versionCode || "<unchanged>"})`);
}

function patchReleaseSigning(genAndroidDir, buildGradlePath) {
  const storeFile = process.env.ANDROID_KEYSTORE_PATH?.trim();
  const storePassword = process.env.ANDROID_KEYSTORE_PASSWORD?.trim();
  const keyAlias = process.env.ANDROID_KEY_ALIAS?.trim();
  const keyPassword = process.env.ANDROID_KEY_PASSWORD?.trim();

  if (!storeFile && !storePassword && !keyAlias && !keyPassword) {
    console.log("No Android release signing environment variables set; skipping release signing config.");
    return;
  }
  if (!storeFile || !storePassword || !keyAlias || !keyPassword) {
    throw new Error("Incomplete Android signing configuration: ANDROID_KEYSTORE_PATH, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, and ANDROID_KEY_PASSWORD must all be set.");
  }
  if (!fs.existsSync(storeFile)) {
    throw new Error(`Android keystore file does not exist: ${storeFile}`);
  }

  const keystorePropsPath = path.join(genAndroidDir, "keystore.properties");
  const propsContent = [
    `keyAlias=${keyAlias}`,
    `password=${keyPassword}`,
    `storePassword=${storePassword}`,
    `storeFile=${storeFile.replace(/\\/g, "/")}`,
    "",
  ].join("\n");
  fs.writeFileSync(keystorePropsPath, propsContent, "utf8");
  console.log(`Wrote ${keystorePropsPath}`);

  let gradle = fs.readFileSync(buildGradlePath, "utf8");
  if (gradle.includes('signingConfigs.getByName("release")')) {
    console.log(`Release signing already configured in ${buildGradlePath}.`);
    return;
  }

  const imports =
    "import java.io.FileInputStream as AtrisSigningFileInputStream\n" +
    "import java.util.Properties as AtrisSigningProperties\n";

  const signingBlock = `
    signingConfigs {
        create("release") {
            val properties = AtrisSigningProperties()
            properties.load(AtrisSigningFileInputStream(rootProject.file("keystore.properties")))
            keyAlias = properties["keyAlias"] as String
            keyPassword = properties["password"] as String
            storeFile = file(properties["storeFile"] as String)
            storePassword = properties["storePassword"] as String
        }
    }
`;

  if (!/\n\s*buildTypes\s*\{/.test(gradle)) {
    throw new Error(`Android buildTypes block missing in ${buildGradlePath}`);
  }

  gradle = `${imports}${gradle}`.replace(/(\n\s*buildTypes\s*\{)/, `${signingBlock}$1`);
  if (/getByName\("release"\)\s*\{/.test(gradle)) {
    gradle = gradle.replace(/(getByName\("release"\)\s*\{)/, '$1\n            signingConfig = signingConfigs.getByName("release")');
  } else if (/\n\s*release\s*\{/.test(gradle)) {
    gradle = gradle.replace(/(\n\s*release\s*\{)/, '$1\n            signingConfig = signingConfigs.getByName("release")');
  } else {
    throw new Error(`Android release build type missing in ${buildGradlePath}`);
  }

  fs.writeFileSync(buildGradlePath, gradle, "utf8");
  console.log(`Configured release signing in ${buildGradlePath}`);
}

function patchProguardRules(proguardPath) {
  if (!fs.existsSync(proguardPath)) {
    return;
  }
  const existing = fs.readFileSync(proguardPath, "utf8");
  const marker = "# AtrisStream JavascriptInterface keep rules";
  if (existing.includes(marker)) {
    console.log(`proguard-rules.pro already up to date (${proguardPath}).`);
    return;
  }
  const rules = [
    "",
    marker,
    "-keepattributes *Annotation*",
    "-keepclassmembers class * {",
    "    @android.webkit.JavascriptInterface <methods>;",
    "}",
    "-keep class *MainActivity$AtrisOrientationBridge { *; }",
    "-keep class *MainActivity$AtrisAndroidBridge { *; }",
    "",
  ].join("\n");
  fs.writeFileSync(proguardPath, `${existing.trimEnd()}\n${rules}`, "utf8");
  console.log(`Patched ${proguardPath}`);
}

function writeUpdateFileProviderPaths(genAndroidDir) {
  const xmlDir = path.join(genAndroidDir, "app", "src", "main", "res", "xml");
  fs.mkdirSync(xmlDir, { recursive: true });
  const pathsFile = path.join(xmlDir, "atris_update_paths.xml");
  const xml = `<?xml version="1.0" encoding="utf-8"?>\n<paths>\n    <cache-path name="updates" path="updates/" />\n</paths>\n`;
  if (!fs.existsSync(pathsFile) || fs.readFileSync(pathsFile, "utf8") !== xml) {
    fs.writeFileSync(pathsFile, xml, "utf8");
    console.log(`Wrote ${pathsFile}`);
  }
}

function patchBuildGradleLint(buildGradlePath) {
  let gradle = fs.readFileSync(buildGradlePath, "utf8");
  if (gradle.includes("checkReleaseBuilds = false")) {
    return;
  }
  const lintBlock = `\n    lint {\n        checkReleaseBuilds = false\n        abortOnError = false\n    }\n`;
  if (/(\n\s*buildTypes\s*\{)/.test(gradle)) {
    gradle = gradle.replace(/(\n\s*buildTypes\s*\{)/, `${lintBlock}$1`);
    fs.writeFileSync(buildGradlePath, gradle, "utf8");
    console.log(`Disabled release lintVital in ${buildGradlePath} to avoid transient Maven Central 429.`);
  }
}

function main() {
  const desktopDir = resolveDesktopDir();
  const genAndroidDir = path.join(desktopDir, "src-tauri", "gen", "android");
  const manifestPath = path.join(genAndroidDir, "app", "src", "main", "AndroidManifest.xml");
  const propsPath = path.join(genAndroidDir, "app", "tauri.properties");
  const buildGradlePath = path.join(genAndroidDir, "app", "build.gradle.kts");
  const proguardPath = path.join(genAndroidDir, "app", "proguard-rules.pro");

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing AndroidManifest.xml at ${manifestPath}`);
  }
  if (!fs.existsSync(buildGradlePath)) {
    throw new Error(`Missing build.gradle.kts at ${buildGradlePath}`);
  }

  writeUpdateFileProviderPaths(genAndroidDir);
  patchManifest(manifestPath);
  patchMainActivity(genAndroidDir);
  patchProguardRules(proguardPath);
  patchBuildGradleLint(buildGradlePath);

  const versionName = process.env.ANDROID_VERSION_NAME?.trim() || "";
  const versionCode = process.env.ANDROID_VERSION_CODE?.trim() || "";
  patchTauriProperties(propsPath, versionName, versionCode);

  patchReleaseSigning(genAndroidDir, buildGradlePath);
}

main();
