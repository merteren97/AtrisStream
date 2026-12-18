<div align="center">

<img src="desktop/src-tauri/icons/128x128.png" alt="AtrisStream Logo" width="104" height="104" />

# AtrisStream

**Open-Source Multi-Platform Streaming Player & Hybrid Dynamic Source Engine (`v0.2.29`)**

[![Android TV CI](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml)
[![Desktop CI](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml)
[![Mobile CI](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml)
[![Release](https://github.com/merteren97/AtrisStream/actions/workflows/release.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/release.yml)
[![GitHub Release](https://img.shields.io/github/v/release/merteren97/AtrisStream?color=0ea5e9)](https://github.com/merteren97/AtrisStream/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Android%20TV%20%7C%20LG%20webOS%20%7C%20Desktop%20%7C%20Android%20%7C%20iOS-06b6d4.svg)](#platforms--downloads)

**English** | [Türkçe (README-TR.md)](README-TR.md)

> Sponsored & Supported by **[AtrisHub](https://atrishub.com)** — Explore more developer tools, products, and projects at **[https://atrishub.com](https://atrishub.com)**.

</div>

---

**AtrisStream** is a cross-platform streaming media player for **Android TV / Google TV**, **LG webOS TV**, **Desktop (Windows, macOS, Linux)**, **Android Mobile**, and **iOS** — built around a **V4 Prism** interface, a **Hybrid Dynamic Source Engine** (*Resources / Kaynaklar*) with SHA-256 verified QuickJS plugins and declarative JSON manifests, an embedded local stream proxy (`atris-proxy`), and **LAN Device / TV Sync**.

---

## Platforms & Downloads

Prebuilt artifacts for all 5 platforms are automatically built via GitHub Actions and published on [**GitHub Releases**](https://github.com/merteren97/AtrisStream/releases) alongside `SHA256SUMS.txt`, `update-manifest.json`, and `altstore-source.json`:

| Platform | Tech Stack | Playback Engine | Release Artifact |
| :--- | :--- | :--- | :--- |
| **Android TV / Google TV** | Kotlin, Jetpack Compose, Room | Media3 ExoPlayer (`OkHttpDataSource`) | `AtrisStream-AndroidTV-*.apk` |
| **LG webOS TV** | React 19, Vite 6, Spatial D-Pad Nav, TypeScript Node 12 Luna/HTTP Service | `hls.js` + Local Stream Proxy | `*.ipk` |
| **Desktop (Win / macOS / Linux)** | Tauri 2, Rust (6-crate workspace), React 19, Tailwind v4 | Embedded `libmpv` + `atris-proxy` / `hls.js` fallback | `.exe`, `.msi`, `.dmg`, `.AppImage`, `.deb` |
| **Android Mobile** | Tauri 2 Mobile, shared Rust core & React 19 touch UI | Local `atris-proxy` + `hls.js` / WebView `<video>` | `AtrisStream-AndroidMobile-*.apk` & `.aab` |
| **iOS (iPhone / iPad)** | Tauri 2 Mobile, shared Rust core & React 19 touch UI | `atris-proxy` HLS `.m3u8`/`.ts` bridge + native AVPlayer `<video playsInline>` | `AtrisStream-iOS-*-unsigned.ipa` + `altstore-source.json` |

> **iOS Sideloading (LiveContainer / AltStore / SideStore):** iOS builds are distributed as verified **unsigned `.ipa`** packages on GitHub Releases together with an auto-generated `altstore-source.json` feed and native `openURL` deep-link bridge (`livecontainer://`, `sidestore://`, `altstore://`) for one-tap installation and updates.

---

## Key Highlights (`v0.2.29`)

### V4 Prism Design & 6 Dynamic Accent Themes
- Unified **V4 Prism** visual language across **Android TV**, **LG webOS TV**, **Desktop**, and **Mobile**.
- **6 Dynamic Accent Themes**: **Electric Cyan**, **Crimson Pulse**, **Violet Aurora**, **Sunset Coral**, **Emerald Neon**, and **Obsidian Gold**.
- Full **bilingual UI** (**English / Türkçe**) with instant switching and dynamic category ordering (`Movie` -> `TV` -> `Anime`).

### Hybrid Dynamic Source Engine (`AtrisStream-Sources`)
- **Official Repository**: [`https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json`](https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json) — auto-seeded on Desktop on first launch and 1-click importable on all platforms.
- **7 Native-Streaming Providers** (`schemaVersion: 2`, `driverType: JS_PLUGIN`, `playbackMode: native`):

| ID | Name | Version | Types | Languages | Highlights |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `racz` | **Racz** | `v1.0.0` | Movie, TV, Anime | `tr`, `en` | Pure-JS `mvm1` cipher, HLS/MP4 + external subtitles |
| `cno` | **CNO Anime** | `v1.0.0` | Anime | `en` | `/hls/.../master.m3u8` with embedded multi-audio & subtitles |
| `tranimeizle` | **TRAnimeİzle** | `v1.1.1` | Anime | `tr` | 6 browse presets, `__NUXT_DATA__` parsing, cookie-bound HLS |
| `hdfull720pizle` | **720pizle** | `v1.0.0` | Movie, TV | `tr` | Pure-JS MD5 / AES-256-CBC extraction + external SRT subtitles |
| `movy` | **Movy.sx (TR)** | `v1.0.1` | Movie, TV, Anime | `tr`, `en` | Turkish `İ`-safe `__NEXT_DATA__`, `mvm1` cipher, external subtitles |
| `reanime` | **ReAnime** | `v1.0.0` | Anime | `en`, `ja` | Pure-JS `TinyWasmVm` + PBKDF2/AES-256-CBC FlixCloud HLS |
| `animex` | **AnimeX** | `v1.0.0` | Anime | `en`, `ja` | SvelteKit devalue + AniList GraphQL + FlixCloud HLS & subtitles |

- **Integrity & Updates**: `SHA-256` verification, `minAppVersion` compatibility checks, cross-platform update badges (`vX -> vY`), and **Update / Update All** actions.
- **Extensible Formats**: Supports both **Declarative JSON Manifests** (`JSON_MANIFEST`) and **Sandboxed QuickJS Plugins** (`app.cash.quickjs` on Android TV, `rquickjs` in Rust for Desktop/Mobile, and Node 12 service on webOS).

### Multi-Engine Video Playback & `atris-proxy`
- **Media3 ExoPlayer** on Android TV and **Embedded `libmpv`** on Desktop (with opaque loading/error backdrop to prevent transparent frame bleed-through), plus `hls.js` WebView fallback.
- **Native iOS AVPlayer Bridge**: `atris-proxy` serves normalized `/proxy-asset/playlist.m3u8` and `/proxy-asset/segment.ts` paths with `video/mp2t` MIME normalization for seamless `<video playsInline>` playback and automatic recovery after iOS background suspension.
- **Stream & Subtitle Processing**: Custom HTTP headers (`Referer`, `Origin`, `User-Agent`, cookies), FlixCloud XOR playlist decoding (`x-atris-playlist-xor-key`), disguised HLS playlist sniffing, and on-the-fly `.srt` / `.ass` -> WebVTT conversion.

### Android TV Home Integration & Ergonomics
- **Watch Next & Watchlist Channels**: Syncs *Continue Watching* to Android TV / Google TV **Watch Next** (`TvContractCompat.WatchNextPrograms`) and *Watchlist* to a **Home Screen Channel** (`PreviewPrograms`).
- **Deep-Link Playback**: Opens titles directly from the TV launcher via `atrisstream://open?...`.
- **Memory Trimming**: `AtrisApplication.onTrimMemory` evicts Coil caches, OkHttp connection pools, and cached QuickJS providers (`MAX_CACHED_JS_PROVIDERS = 3`).

### LAN Device / TV Sync
- **Zero-Config Discovery**: Advertises and discovers devices on the local network via mDNS (`_atrisstream._tcp`).
- **6-Digit PIN Pairing**: Securely sync installed sources, repository feeds, watchlists, and watch progress using the unified `CanonicalMedia` wire schema.
- **LAN TV APK Push**: Push Android TV APK updates directly from Desktop or Mobile to paired TV devices.

### Desktop & Mobile UX
- **Desktop**: Collapsible sidebar, keyboard shortcuts (`Ctrl+K` search, `Space` play/pause, `F` fullscreen, `M` mute, arrow keys seek/volume), browse filter & scroll-position preservation, and silent auto-updater.
- **Mobile**: Touch-first shell with safe-area notch / Dynamic Island insets, Android hardware back button & landscape rotation support, double-tap `-10s` / `+10s` seek zones, screen lock, `MediaSession` controls, in-app Android APK updater, and LiveContainer / AltStore / SideStore native `openURL` deep-link bridge.

---

## Screenshots

### Desktop (`1280x780`)

| Home & Discover | Media Details & Episodes |
| :---: | :---: |
| ![Desktop Home](docs/screenshots/desktop-home.png) | ![Desktop Details](docs/screenshots/desktop-details.png) |

| Resources, Repositories & LAN Sync |
| :---: |
| ![Desktop Resources](docs/screenshots/desktop-resources.png) |

### Mobile (`390x844` — iOS & Android)

| Home & Discover | Media Details & Episodes | Resources & Sync |
| :---: | :---: | :---: |
| <img src="docs/screenshots/mobile-home.png" alt="Mobile Home" width="250" /> | <img src="docs/screenshots/mobile-details.png" alt="Mobile Details" width="250" /> | <img src="docs/screenshots/mobile-resources.png" alt="Mobile Resources" width="250" /> |

### Android TV / Google TV (`1920x1080`)

| Home & Discover | Media Details & Episodes |
| :---: | :---: |
| ![Android TV Home](docs/screenshots/home.png) | ![Android TV Details](docs/screenshots/details.png) |

| Player, Quality & Subtitles | Resources / Kaynaklar |
| :---: | :---: |
| ![Android TV Player](docs/screenshots/player.png) | ![Android TV Resources](docs/screenshots/resources.png) |

### LG webOS TV (`1920x1080`)

| Home & Discover | Media Details & Episodes |
| :---: | :---: |
| ![webOS Home](docs/screenshots/webos-home.png) | ![webOS Details](docs/screenshots/webos-details.png) |

| Resources / Kaynaklar |
| :---: |
| ![webOS Resources](docs/screenshots/webos-resources.png) |

---

## Architecture

```text
AtrisStream/
├── app/                         # Android TV UI (Compose), TV Home Sync, Deep Links, LAN Paste & Updater
├── core/
│   ├── model/                   # Shared Kotlin domain models & MediaProvider contract
│   ├── network/                 # OkHttp client, cookie/header helpers, HTTP utilities
│   ├── database/                # Room (WatchProgress, Watchlist, InstalledSource, Repositories) & DataStore
│   └── source-engine/           # JSON_MANIFEST, QuickJS (app.cash.quickjs), SourceManager & SHA-256 check
├── feature/
│   └── player/                  # Media3 ExoPlayer wrapper, track selection, TV player overlay
├── desktop/                     # Unified Desktop (Win/macOS/Linux) & Mobile (iOS/Android) Tauri 2 app
│   ├── src/                     # React 19 + Vite + Tailwind v4 + Zustand + TanStack Query UI
│   ├── scripts/ci/              # Android/iOS CI patching, Darwin CLI binding & altstore-source.json generator
│   └── src-tauri/
│       ├── tauri.conf.json      # Desktop Tauri 2 config (com.atrishub.atrisstream.desktop)
│       ├── tauri.mobile.conf.json # Mobile Tauri 2 config (com.atrishub.atrisstream.mobile)
│       └── crates/
│           ├── atris-core/      # Shared Rust domain models
│           ├── atris-storage/   # Bundled SQLite persistence (rusqlite)
│           ├── atris-sources/   # JSON manifests, rquickjs engine, auto-seeded repo & SHA-256 verification
│           ├── atris-proxy/     # Local axum HTTP/HLS proxy, iOS AVPlayer bridge, XOR & SRT/ASS -> VTT
│           └── atris-sync/      # mDNS (_atrisstream._tcp) discovery, 6-digit PIN & LAN APK push
├── webos/                       # LG webOS TV app (com.atrishub.atrisstream.webos, 1920x1080)
│   ├── appinfo.json             # webOS app manifest (v0.2.29)
│   ├── src/                     # React 19 + Vite 6 + Zustand + hls.js + D-pad spatialNav.ts
│   ├── service-src/             # TypeScript Node 12 Luna Bus / HTTP RPC service (51 methods)
│   ├── service-tests/           # Node service unit tests (node --test service-tests/*.test.mjs)
│   └── scripts/                 # Dev runner & .ipk packaging scripts
├── .github/workflows/           # android-ci.yml, desktop-ci.yml, mobile-ci.yml, release.yml
└── docs/
    ├── screenshots/             # Multi-platform screenshots (13 captures)
    └── source-templates/        # Sample JSON manifest, JS plugin, and repo index templates
```

---

## Dynamic Resources / Kaynaklar Format

Users can add external sources or repository indexes directly from the **Resources / Kaynaklar** screen on any platform:

- **JSON Manifest Template**: [`docs/source-templates/sample-json-source.json`](docs/source-templates/sample-json-source.json)
- **QuickJS Plugin Template**: [`docs/source-templates/sample-js-plugin.js`](docs/source-templates/sample-js-plugin.js)
- **Repository Index Template**: [`docs/source-templates/sample-repo.json`](docs/source-templates/sample-repo.json)

---

## Build & Test Instructions

### Android TV (Gradle / Kotlin)
Prerequisites: **JDK 21** and **Android SDK** (`compileSdk = 35`, `minSdk = 24`, `targetSdk = 35`).

```bash
./gradlew test
./gradlew assembleDebug
```

### Desktop (Windows / macOS / Linux)
Prerequisites: **Node.js 22+**, **Rust stable**, and Tauri 2 OS prerequisites.

```bash
cd desktop
npm ci
npm run build
cargo test --workspace --manifest-path src-tauri/Cargo.toml
npx tauri build
```

### LG webOS TV
Prerequisites: **Node.js 22+** (service bundles to Node 12 CJS via `esbuild`; `@webos-tools/cli` `ares-package` for `.ipk` packaging).

```bash
cd webos
npm ci
npm run build
npm run test:service
npm run package:ipk
```

### Mobile (Android & iOS via GitHub Actions)
Mobile builds run via [`.github/workflows/mobile-ci.yml`](.github/workflows/mobile-ci.yml) and [`.github/workflows/release.yml`](.github/workflows/release.yml):
- **Android Mobile (`ubuntu-24.04`)**: Automatically builds an `aarch64` debug APK on `desktop/**` changes, and signed release `.apk` + `.aab` on releases.
- **iOS Mobile (`macos-15`)**: Trigger via `workflow_dispatch` (`build_ios=true`), PR label `build-ios`, or GitHub Releases to produce a verified unsigned `.ipa` + `altstore-source.json`.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on code contributions and creating external source plugins.

---

## License

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.

Powered & supported by **[AtrisHub](https://atrishub.com)** (`https://atrishub.com`).
