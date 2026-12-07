# AtrisStream

[![Android TV CI](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml)
[![Desktop CI](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml)
[![Mobile CI](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Android%20TV%20%7C%20Desktop%20%7C%20Android%20%7C%20iOS-0ea5e9.svg)](#platforms--downloads)

**AtrisStream** is an open-source, multi-platform streaming player for **Android TV / Google TV**, **Desktop (Windows, macOS, Linux)**, **Android Mobile**, and **iOS** — powered by a **Hybrid Dynamic Source Engine** ("Resources / Kaynaklar") with built-in providers, declarative JSON manifests, sandboxed QuickJS JavaScript plugins, and LAN TV sync.

🇹🇷 [Türkçe Dokümantasyon için README-TR.md dosyasına göz atın](README-TR.md)

> **Sponsored & Supported by [AtrisHub](https://atrishub.com)** — Explore more developer tools, products, and projects at **[https://atrishub.com](https://atrishub.com)**.

---

## Platforms & Downloads

Prebuilt binaries for every platform are built automatically via GitHub Actions and published on [**GitHub Releases**](https://github.com/merteren97/AtrisStream/releases):

| Platform | Tech Stack | Playback Engine | Release Artifact |
| :--- | :--- | :--- | :--- |
| **Android TV / Google TV** | Kotlin, Jetpack Compose, Room | Media3 ExoPlayer (`OkHttpDataSource`) | `AtrisStream-AndroidTV-*.apk` |
| **Desktop (Win / macOS / Linux)** | Tauri 2, Rust (5 crates), React 19, Tailwind v4 | Embedded `libmpv` + Local `atris-proxy` / `hls.js` fallback | `.exe`, `.msi`, `.dmg`, `.AppImage`, `.deb` |
| **Android Mobile** | Tauri 2 Mobile, shared Rust core & React 19 UI | Local `atris-proxy` + `hls.js` / WebView `<video>` | `AtrisStream-AndroidMobile-*.apk` & `.aab` |
| **iOS (iPhone / iPad)** | Tauri 2 Mobile, shared Rust core & React 19 UI | Local `atris-proxy` + native AVPlayer `<video playsInline>` | `AtrisStream-iOS-*-unsigned.ipa` + `altstore-source.json` |

> **iOS Installation (AltStore / SideStore / Sideloadly):** Because AtrisStream supports dynamic QuickJS source plugins, iOS builds are distributed as verified **unsigned `.ipa`** packages directly on GitHub Releases along with an auto-generated `altstore-source.json` feed for one-tap updates via AltStore or SideStore.

---

## Features

- **Unified Multi-Platform Experience**:
  - **Android TV / Google TV**: Native 10-foot UI with D-pad navigation, Leanback launcher support, and remote-friendly overlays.
  - **Desktop**: Frameless dark UI with collapsible sidebar, keyboard shortcuts (`Ctrl+K`, `Space`, `F`, `M`, arrows), and auto-update support.
  - **Mobile (iOS & Android)**: Touch-first shell with safe-area notch/Dynamic Island support, bottom tab bar, category pills, Android hardware back navigation, and mobile-optimized sheets.
- **Multi-Engine Video Playback & Local Stream Proxy**:
  - **Media3 ExoPlayer (Android TV)** and **Embedded `libmpv` (Desktop)** with hardware decoding, HLS (`.m3u8`), DASH (`.mpd`), MP4/MKV, and custom HTTP headers (`Referer`, `Origin`, `User-Agent`, cookies).
  - **Embedded Rust Stream Proxy (`atris-proxy`)**: Runs locally on `127.0.0.1` for Desktop & Mobile, injecting custom headers, rewriting HLS manifests/segments/keys, converting `.srt`/`.ass` subtitles to WebVTT, and recovering automatically after iOS background suspension.
  - **Touch-First Mobile Player**: Inline iOS playback, double-tap `-10s`/`+10s` seek zones, screen lock toggle, landscape orientation lock, MediaSession lock-screen metadata, and bottom-sheet server/quality/subtitle/speed selectors.
- **Hybrid Dynamic Source Engine ("Resources / Kaynaklar")**:
  - **Built-in Providers**: Ships with `Movy.sx`, `ReAnime`, and `AnimeX` out of the box (Movies, TV Series, Anime).
  - **Declarative JSON Manifests**: Add new sites without writing code using CSS selectors / JSON path mappings.
  - **QuickJS Sandboxed JS Plugins**: Run isolated JavaScript plugins (`app.cash.quickjs` on Android TV, `rquickjs` on Rust/Desktop/Mobile).
  - **Repository Catalogs**: Subscribe to `repo.json` feeds to browse, install, and batch-update multiple sources.
- **LAN TV Sync & Watchlist Tracking**:
  - Discover Android TV devices on your local network via mDNS (`_atrisstream._tcp`) or pair with a **6-digit PIN** to sync sources, repositories, watchlists, watch progress, or push TV APK updates.
  - Local persistence (Room on Android TV, bundled SQLite via `rusqlite` on Desktop/Mobile) with resume playback, watchlist new-episode tracking, and customizable subtitle appearance.

---

## Screenshots

### Desktop (Windows / macOS / Linux)

| Home & Discover | Media Details & Episodes |
| :---: | :---: |
| ![Desktop Home](docs/screenshots/desktop-home.png) | ![Desktop Details](docs/screenshots/desktop-details.png) |

| Resources, Built-in Providers & TV Sync |
| :---: |
| ![Desktop Resources](docs/screenshots/desktop-resources.png) |

### Mobile (iOS & Android)

| Explore & Category Pills | Details & Resume Playback | Resources & TV Sync |
| :---: | :---: | :---: |
| <img src="docs/screenshots/mobile-home.png" alt="Mobile Home" width="260" /> | <img src="docs/screenshots/mobile-details.png" alt="Mobile Details" width="260" /> | <img src="docs/screenshots/mobile-resources.png" alt="Mobile Resources" width="260" /> |

### Android TV / Google TV

| Home & Discover | Media Details & Episodes |
| :---: | :---: |
| ![TV Home](docs/screenshots/home.png) | ![TV Details](docs/screenshots/details.png) |

| Player, Quality & Subtitles | Resources / Kaynaklar & LAN Paste |
| :---: | :---: |
| ![TV Video Player](docs/screenshots/player.png) | ![TV Resources Manager](docs/screenshots/resources.png) |

---

## Architecture

AtrisStream combines a modular Kotlin/Gradle Android TV app with a unified Tauri 2 + Rust + React 19 app targeting Desktop, Android Mobile, and iOS:

```text
AtrisStream/
├── app/                         # Android TV UI, navigation, AppContainer DI, LAN Paste & TV Updater
├── core/
│   ├── model/                   # Shared Kotlin domain models & MediaProvider contract
│   ├── network/                 # OkHttp client, cookie/header helpers, HTTP utilities
│   ├── database/                # Room (WatchProgress, Watchlist, InstalledSource, Repositories) & DataStore
│   └── source-engine/           # Movy, ReAnime, AnimeX, JsonManifest, QuickJS, SourceManager
├── feature/
│   └── player/                  # Media3 ExoPlayer wrapper, track selection, TV player overlay
├── desktop/                     # Unified Desktop (Win/macOS/Linux) & Mobile (iOS/Android) Tauri 2 app
│   ├── src/                     # React 19 + Vite + Tailwind v4 + Zustand + TanStack Query responsive UI
│   ├── scripts/ci/              # Android/iOS CI patching, Darwin CLI binding & AltStore source scripts
│   └── src-tauri/
│       ├── tauri.conf.json      # Desktop Tauri 2 config
│       ├── tauri.mobile.conf.json # Mobile Tauri 2 overlay config (com.atrishub.atrisstream.mobile)
│       ├── capabilities/        # Platform-scoped desktop & mobile Tauri capabilities
│       └── crates/
│           ├── atris-core/      # Shared Rust domain models
│           ├── atris-storage/   # Bundled SQLite persistence (rusqlite)
│           ├── atris-sources/   # Movy, ReAnime, AnimeX, JSON manifests, rquickjs (rustls-tls)
│           ├── atris-proxy/     # Local axum HTTP/HLS proxy, custom headers, SRT/ASS -> VTT
│           └── atris-sync/      # mDNS TV discovery & 6-digit PIN LAN sync
├── .github/workflows/           # android-ci.yml, desktop-ci.yml, mobile-ci.yml, release.yml
└── docs/
    ├── screenshots/             # Android TV, Desktop, and Mobile screenshots
    └── source-templates/        # Sample JSON manifest, JS plugin, and repo index templates
```

---

## Dynamic Resources / Kaynaklar Format

Users can add external sources or source repositories directly from the **Resources / Kaynaklar** screen on any platform:

- **JSON Manifest Template**: [`docs/source-templates/sample-json-source.json`](docs/source-templates/sample-json-source.json)
- **QuickJS Plugin Template**: [`docs/source-templates/sample-js-plugin.js`](docs/source-templates/sample-js-plugin.js)
- **Repository Index Template**: [`docs/source-templates/sample-repo.json`](docs/source-templates/sample-repo.json)

---

## Build Instructions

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

### Mobile (Android & iOS via GitHub Actions)
Mobile builds run directly on GitHub Actions via [`.github/workflows/mobile-ci.yml`](.github/workflows/mobile-ci.yml) and [`.github/workflows/release.yml`](.github/workflows/release.yml):
- **Android Mobile (`ubuntu-24.04`)**: Automatically builds `aarch64` debug APK on `desktop/**` changes, and signed release APK + Play Store AAB on releases.
- **iOS Mobile (`macos-15`)**: Trigger via `workflow_dispatch` (`build_ios=true`), PR label `build-ios`, or GitHub Releases to produce a verified unsigned `.ipa` + `altstore-source.json`.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on code contributions and creating external source plugins.

---

## License

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.

Powered & supported by **[AtrisHub](https://atrishub.com)** (`https://atrishub.com`).
