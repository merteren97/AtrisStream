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

  if (changed) {
    fs.writeFileSync(manifestPath, xml, "utf8");
    console.log(`Patched ${manifestPath}`);
  } else {
    console.log(`AndroidManifest.xml already up to date (${manifestPath}).`);
  }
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

  const versionName = process.env.ANDROID_VERSION_NAME?.trim() || "";
  const versionCode = process.env.ANDROID_VERSION_CODE?.trim() || "";
  patchTauriProperties(propsPath, versionName, versionCode);

  patchReleaseSigning(genAndroidDir, buildGradlePath);
}

main();
