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
      '<activity\n            android:configChanges="orientation|screenSize|screenLayout|keyboardHidden"'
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
    kt.includes("__atrisAndroid")
  ) {
    console.log(`MainActivity.kt already up to date (${mainActivityPath}).`);
    return;
  }

  const requiredImports = [
    "import android.content.Intent",
    "import android.content.pm.ActivityInfo",
    "import android.net.Uri",
    "import android.webkit.JavascriptInterface",
    "import android.webkit.WebView",
    "import androidx.activity.OnBackPressedCallback",
    "import androidx.core.view.WindowCompat",
    "import androidx.core.view.WindowInsetsCompat",
    "import androidx.core.view.WindowInsetsControllerCompat",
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

  const bridgeInjection = `
    private var atrisWebView: WebView? = null
    private var atrisBackCallbackRegistered = false

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        atrisWebView = webView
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

    private class AtrisAndroidBridge(private val activity: MainActivity) {
        @JavascriptInterface
        fun openExternalUrl(url: String) {
            if (url.isNotBlank()) {
                activity.openExternalUrlInSystemBrowser(url)
            }
        }

        @JavascriptInterface
        fun moveTaskToBack() {
            activity.runOnUiThread {
                activity.moveTaskToBack(true)
            }
        }
    }

    private class AtrisOrientationBridge(private val activity: MainActivity) {
        @JavascriptInterface
        fun setMode(mode: String) {
            activity.runOnUiThread {
                val window = activity.window
                val controller = WindowCompat.getInsetsController(window, window.decorView)
                when (mode) {
                    "portrait" -> {
                        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                        controller.show(WindowInsetsCompat.Type.systemBars())
                    }
                    "player_auto" -> {
                        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_USER
                        val isLandscape = activity.resources.configuration.orientation ==
                            android.content.res.Configuration.ORIENTATION_LANDSCAPE
                        if (isLandscape) {
                            controller.systemBarsBehavior =
                                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                            controller.hide(WindowInsetsCompat.Type.systemBars())
                        } else {
                            controller.show(WindowInsetsCompat.Type.systemBars())
                        }
                    }
                    "landscape" -> {
                        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                        controller.systemBarsBehavior =
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                        controller.hide(WindowInsetsCompat.Type.systemBars())
                    }
                }
            }
        }
    }`;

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

function main() {
  const desktopDir = resolveDesktopDir();
  const genAndroidDir = path.join(desktopDir, "src-tauri", "gen", "android");
  const manifestPath = path.join(genAndroidDir, "app", "src", "main", "AndroidManifest.xml");
  const propsPath = path.join(genAndroidDir, "app", "tauri.properties");
  const buildGradlePath = path.join(genAndroidDir, "app", "build.gradle.kts");

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing AndroidManifest.xml at ${manifestPath}`);
  }
  if (!fs.existsSync(buildGradlePath)) {
    throw new Error(`Missing build.gradle.kts at ${buildGradlePath}`);
  }

  patchManifest(manifestPath);
  patchMainActivity(genAndroidDir);

  const versionName = process.env.ANDROID_VERSION_NAME?.trim() || "";
  const versionCode = process.env.ANDROID_VERSION_CODE?.trim() || "";
  patchTauriProperties(propsPath, versionName, versionCode);

  patchReleaseSigning(genAndroidDir, buildGradlePath);
}

main();
