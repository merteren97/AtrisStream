import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function resolveDesktopDir() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, "src-tauri", "gen", "apple"))) {
    return cwd;
  }
  const nested = path.join(cwd, "desktop");
  if (fs.existsSync(path.join(nested, "src-tauri", "gen", "apple"))) {
    return nested;
  }
  throw new Error(`Generated Apple project not found under ${cwd}/src-tauri/gen/apple. Run 'tauri ios init' first.`);
}

function findInfoPlists(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "build" || entry.name === "Pods" || entry.name.endsWith(".xcodeproj")) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findInfoPlists(fullPath));
    } else if (entry.isFile() && (entry.name === "Info.plist" || entry.name.endsWith("-Info.plist"))) {
      results.push(fullPath);
    }
  }
  return results;
}

function setPlistString(xml, key, value) {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)([^<]*)(</string>)`);
  if (pattern.test(xml)) {
    return xml.replace(pattern, `$1${value}$3`);
  }
  return xml.replace("</dict>", `\t<key>${key}</key>\n\t<string>${value}</string>\n</dict>`);
}

function patchInfoPlist(plistPath, versionName, versionCode) {
  let xml = fs.readFileSync(plistPath, "utf8");
  if (!xml.includes("</dict>")) {
    throw new Error(`Invalid Info.plist (missing </dict>): ${plistPath}`);
  }

  let changed = false;

  // Allow localhost stream proxy (127.0.0.1) and cleartext media streams without disabling ATS globally.
  if (!xml.includes("NSAppTransportSecurity")) {
    const atsBlock =
      `\t<key>NSAppTransportSecurity</key>\n` +
      `\t<dict>\n` +
      `\t\t<key>NSAllowsLocalNetworking</key>\n` +
      `\t\t<true/>\n` +
      `\t\t<key>NSAllowsArbitraryLoadsInMedia</key>\n` +
      `\t\t<true/>\n` +
      `\t</dict>\n`;
    xml = xml.replace("</dict>", `${atsBlock}</dict>`);
    changed = true;
  }

  if (!xml.includes("NSLocalNetworkUsageDescription")) {
    const lanBlock =
      `\t<key>NSLocalNetworkUsageDescription</key>\n` +
      `\t<string>AtrisStream uses the local network to discover and sync sources or watchlists with AtrisStream on your TV.</string>\n`;
    xml = xml.replace("</dict>", `${lanBlock}</dict>`);
    changed = true;
  }

  if (!xml.includes("NSBonjourServices")) {
    const bonjourBlock =
      `\t<key>NSBonjourServices</key>\n` +
      `\t<array>\n` +
      `\t\t<string>_atrisstream._tcp</string>\n` +
      `\t</array>\n`;
    xml = xml.replace("</dict>", `${bonjourBlock}</dict>`);
    changed = true;
  }

  if (versionName) {
    const updated = setPlistString(xml, "CFBundleShortVersionString", versionName);
    if (updated !== xml) {
      xml = updated;
      changed = true;
    }
  }
  if (versionCode) {
    const updated = setPlistString(xml, "CFBundleVersion", String(versionCode));
    if (updated !== xml) {
      xml = updated;
      changed = true;
    }
  }

  if (changed) {
    fs.writeFileSync(plistPath, xml, "utf8");
    console.log(`Patched ${plistPath}`);
  } else {
    console.log(`Info.plist already up to date (${plistPath}).`);
  }
}

function patchProjectYml(projectYmlPath, versionName, versionCode) {
  if (!fs.existsSync(projectYmlPath)) {
    console.log(`No project.yml found at ${projectYmlPath}; skipping.`);
    return false;
  }

  let yml = fs.readFileSync(projectYmlPath, "utf8");
  const original = yml;

  // Ensure minimum iOS deployment target 15.0
  yml = yml.replace(/(IPHONEOS_DEPLOYMENT_TARGET:\s*["']?)([0-9.]+)(["']?)/g, "$115.0$3");

  // Ensure unsigned build settings in project.yml so xcodegen / xcodebuild do not require a team
  const unsignedSettings = [
    ["CODE_SIGNING_ALLOWED", '"NO"'],
    ["CODE_SIGNING_REQUIRED", '"NO"'],
    ["CODE_SIGN_IDENTITY", '""'],
    ["DEVELOPMENT_TEAM", '""'],
  ];

  for (const [key, val] of unsignedSettings) {
    const re = new RegExp(`^(\\s*${key}:).*$`, "m");
    if (re.test(yml)) {
      yml = yml.replace(re, `$1 ${val}`);
    } else if (/^([ \t]*)base:\s*$/m.test(yml)) {
      yml = yml.replace(/^([ \t]*)base:\s*$/m, (match, indent) => `${match}\n${indent}  ${key}: ${val}`);
    }
  }

  if (versionName) {
    yml = yml.replace(/(CFBundleShortVersionString:\s*["']?)([^"'\n]+)(["']?)/g, `$1${versionName}$3`);
  }
  if (versionCode) {
    yml = yml.replace(/(CFBundleVersion:\s*["']?)([^"'\n]+)(["']?)/g, `$1${versionCode}$3`);
  }

  if (yml !== original) {
    fs.writeFileSync(projectYmlPath, yml, "utf8");
    console.log(`Patched ${projectYmlPath} for unsigned iOS build.`);
    return true;
  }
  console.log(`project.yml already up to date (${projectYmlPath}).`);
  return false;
}

function regenerateXcodeprojIfPossible(genAppleDir) {
  try {
    execFileSync("which", ["xcodegen"], { stdio: "ignore" });
  } catch {
    console.log("xcodegen not found on PATH; relying on xcodebuild CLI flags for unsigned signing.");
    return;
  }
  console.log(`Regenerating Xcode project via xcodegen in ${genAppleDir}...`);
  execFileSync("xcodegen", ["generate"], { cwd: genAppleDir, stdio: "inherit" });
}

function main() {
  const desktopDir = resolveDesktopDir();
  const genAppleDir = path.join(desktopDir, "src-tauri", "gen", "apple");
  const versionName = process.env.IOS_VERSION_NAME?.trim() || "";
  const versionCode = process.env.IOS_VERSION_CODE?.trim() || "";

  const plists = findInfoPlists(genAppleDir);
  if (plists.length === 0) {
    throw new Error(`No Info.plist files found under ${genAppleDir}`);
  }
  for (const plist of plists) {
    patchInfoPlist(plist, versionName, versionCode);
  }

  const projectYmlPath = path.join(genAppleDir, "project.yml");
  const ymlChanged = patchProjectYml(projectYmlPath, versionName, versionCode);
  if (ymlChanged && process.platform === "darwin") {
    regenerateXcodeprojIfPossible(genAppleDir);
  }
}

main();
