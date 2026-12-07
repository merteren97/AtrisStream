import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      i++;
    } else {
      args[key] = "true";
    }
  }
  return args;
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  const version = (args.version || process.env.VERSION || "").replace(/^v/, "").trim();
  if (!version) {
    throw new Error("Missing --version or VERSION environment variable.");
  }

  const tag = (args.tag || process.env.TAG || `v${version}`).trim();
  const repo = (args.repo || process.env.REPO || process.env.GITHUB_REPOSITORY || "merteren97/AtrisStream").trim();
  const publishedAt = (args.date || process.env.PUBLISHED_AT || new Date().toISOString()).trim();
  const releaseNotes = (args["release-notes"] ?? process.env.RELEASE_NOTES ?? `AtrisStream iOS ${tag}`).trim();
  const bundleId = (args["bundle-id"] || "com.atrishub.atrisstream.mobile").trim();
  const minOs = (args["min-os"] || "15.0").trim();
  const outputPath = path.resolve(args.output || process.env.OUTPUT_PATH || "altstore-source.json");
  const iconUrl = (
    args["icon-url"] ||
    process.env.ICON_URL ||
    `https://raw.githubusercontent.com/${repo}/${tag}/desktop/src-tauri/icons/icon-mobile-1024.png`
  ).trim();

  const ipaPath = args.ipa || process.env.IPA_PATH || "";
  let ipaFileName = args["ipa-name"] || process.env.IPA_FILE_NAME || `AtrisStream-iOS-${tag}-unsigned.ipa`;
  let size = args.size ? Number(args.size) : 0;
  let sha256 = (args.sha256 || "").trim().toLowerCase();

  if (ipaPath) {
    const resolvedIpa = path.resolve(ipaPath);
    if (!fs.existsSync(resolvedIpa)) {
      throw new Error(`IPA file not found: ${resolvedIpa}`);
    }
    ipaFileName = path.basename(resolvedIpa);
    size = fs.statSync(resolvedIpa).size;
    sha256 = sha256File(resolvedIpa);
  }

  const downloadURL = (
    args["download-url"] ||
    process.env.IPA_DOWNLOAD_URL ||
    `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(ipaFileName)}`
  ).trim();

  const versionEntry = {
    version,
    date: publishedAt,
    localizedDescription: releaseNotes || `AtrisStream ${tag} unsigned IPA for AltStore / SideStore.`,
    downloadURL,
    size,
    minOSVersion: minOs,
  };
  if (sha256) {
    versionEntry.sha256 = sha256;
  }

  const source = {
    name: "AtrisStream",
    identifier: "com.atrishub.atrisstream.altstore",
    subtitle: "Official AtrisStream iOS Builds",
    description: "Unsigned iOS IPA releases for AtrisStream Mobile (AltStore / SideStore).",
    iconURL: iconUrl,
    website: `https://github.com/${repo}`,
    apps: [
      {
        name: "AtrisStream",
        bundleIdentifier: bundleId,
        developerName: "MCorp / AtrisHub",
        subtitle: "Dynamic-Source Streaming Player",
        localizedDescription:
          "Stream movies, TV series, and anime on iOS with built-in providers, declarative JSON manifests, QuickJS plugins, and custom subtitle controls.",
        iconURL: iconUrl,
        tintColor: "#6366f1",
        category: "entertainment",
        versions: [versionEntry],
        appPermissions: {
          entitlements: [],
          privacy: {},
        },
      },
    ],
    news: [],
  };

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(source, null, 2)}\n`, "utf8");
  console.log(`Generated AltStore source JSON -> ${outputPath}`);
}

main();
