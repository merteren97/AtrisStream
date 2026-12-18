<div align="center">

<img src="desktop/src-tauri/icons/128x128.png" alt="AtrisStream Logosu" width="104" height="104" />

# AtrisStream

**Açık Kaynaklı Çok Platformlu Medya Oynatıcı & Hibrit Dinamik Kaynak Motoru (`v0.2.28`)**

[![Android TV CI](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml)
[![Desktop CI](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml)
[![Mobile CI](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml)
[![Release](https://github.com/merteren97/AtrisStream/actions/workflows/release.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/release.yml)
[![GitHub Release](https://img.shields.io/github/v/release/merteren97/AtrisStream?color=0ea5e9)](https://github.com/merteren97/AtrisStream/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Android%20TV%20%7C%20LG%20webOS%20%7C%20Desktop%20%7C%20Android%20%7C%20iOS-06b6d4.svg)](#platformlar)

[English (README.md)](README.md) | **Türkçe**

> **[AtrisHub](https://atrishub.com)** tarafından desteklenmektedir — Diğer geliştirici araçlarını, ürünleri ve projeleri **[https://atrishub.com](https://atrishub.com)** adresinde keşfedin.

</div>

---

**AtrisStream**; **Android TV / Google TV**, **LG webOS TV**, **Masaüstü (Windows, macOS, Linux)**, **Android Mobil** ve **iOS** için geliştirilmiş açık kaynaklı, çok platformlu bir medya oynatıcıdır. **V4 Prism** arayüzü, SHA-256 doğrulamalı QuickJS eklentileri ve bildirimsel JSON manifestlerini destekleyen **Hibrit Dinamik Kaynak Motoru** (*Kaynaklar / Resources*), gömülü yerel akış vekil sunucusu (`atris-proxy`) ve **LAN Cihaz / TV Senkronizasyonu** ile güçlendirilmiştir.

---

<a id="platformlar"></a>

## Platformlar ve İndirmeler

Tüm 5 platform için derlenmiş kurulum paketleri GitHub Actions üzerinden otomatik olarak oluşturulur ve `SHA256SUMS.txt`, `update-manifest.json` ve `altstore-source.json` dosyalarıyla birlikte [**GitHub Releases**](https://github.com/merteren97/AtrisStream/releases) sayfasında yayınlanır:

| Platform | Teknoloji Yığını | Oynatma Motoru | Yayın Paketi |
| :--- | :--- | :--- | :--- |
| **Android TV / Google TV** | Kotlin, Jetpack Compose, Room | Media3 ExoPlayer (`OkHttpDataSource`) | `AtrisStream-AndroidTV-*.apk` |
| **LG webOS TV** | React 19, Vite 6, Spatial D-Pad Nav, TypeScript Node 12 Luna/HTTP Servisi | `hls.js` + Yerel Akış Proxy'si | `*.ipk` |
| **Masaüstü (Win / macOS / Linux)** | Tauri 2, Rust (6 crate çalışma alanı), React 19, Tailwind v4 | Gömülü `libmpv` + `atris-proxy` / `hls.js` yedeği | `.exe`, `.msi`, `.dmg`, `.AppImage`, `.deb` |
| **Android Mobil** | Tauri 2 Mobile, paylaşımlı Rust çekirdeği & React 19 dokunmatik arayüz | Yerel `atris-proxy` + `hls.js` / WebView `<video>` | `AtrisStream-AndroidMobile-*.apk` & `.aab` |
| **iOS (iPhone / iPad)** | Tauri 2 Mobile, paylaşımlı Rust çekirdeği & React 19 dokunmatik arayüz | `atris-proxy` HLS `.m3u8`/`.ts` köprüsü + yerel AVPlayer `<video playsInline>` | `AtrisStream-iOS-*-unsigned.ipa` & `altstore-source.json` |

> **iOS Yükleme (LiveContainer / AltStore / SideStore):** iOS sürümleri GitHub Releases üzerinden doğrulanmış **imzasız `.ipa`** paketleri olarak dağıtılır; tek dokunuşla kurulum ve güncelleme için otomatik oluşturulan `altstore-source.json` kaynağı ve yerel `openURL` derin bağlantı köprüsü (`livecontainer://`, `sidestore://`, `altstore://`) içerir.

---

## Öne Çıkan Özellikler (`v0.2.28`)

### V4 Prism Tasarımı ve 6 Dinamik Vurgu Teması
- **Android TV**, **LG webOS TV**, **Masaüstü** ve **Mobil** genelinde birleşik **V4 Prism** görsel dili.
- **6 Dinamik Vurgu Teması**: **Electric Cyan**, **Crimson Pulse**, **Violet Aurora**, **Sunset Coral**, **Emerald Neon** ve **Obsidian Gold**.
- Anlık dil değiştirme ve dinamik kategori sıralaması (`Film` -> `Dizi` -> `Anime`) ile tam **iki dilli arayüz** (**Türkçe / English**).

### Hibrit Dinamik Kaynak Motoru (`AtrisStream-Sources`)
- **Resmi Depo**: [`https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json`](https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json) — Masaüstünde ilk açılışta otomatik olarak eklenir ve tüm platformlarda tek tıkla içe aktarılabilir.
- **7 Yerel Akış Sağlayıcısı** (`schemaVersion: 2`, `driverType: JS_PLUGIN`, `playbackMode: native`):

| ID | Ad | Sürüm | Türler | Diller | Öne Çıkanlar |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `racz` | **Racz** | `v1.0.0` | Film, Dizi, Anime | `tr`, `en` | Saf JS `mvm1` şifreleme, HLS/MP4 + harici altyazılar |
| `cno` | **CNO Anime** | `v1.0.0` | Anime | `en` | Çoklu ses ve altyazı içeren `/hls/.../master.m3u8` |
| `tranimeizle` | **TRAnimeİzle** | `v1.1.1` | Anime | `tr` | 6 keşfet ön ayarı, `__NUXT_DATA__` ayrıştırma, çerez bağlı HLS |
| `hdfull720pizle` | **720pizle** | `v1.0.0` | Film, Dizi | `tr` | Saf JS MD5 / AES-256-CBC çözme + harici SRT altyazılar |
| `movy` | **Movy.sx (TR)** | `v1.0.1` | Film, Dizi, Anime | `tr`, `en` | Türkçe `İ` uyumlu `__NEXT_DATA__`, `mvm1` şifreleme, harici altyazı |
| `reanime` | **ReAnime** | `v1.0.0` | Anime | `en`, `ja` | Saf JS `TinyWasmVm` + PBKDF2/AES-256-CBC FlixCloud HLS |
| `animex` | **AnimeX** | `v1.0.0` | Anime | `en`, `ja` | SvelteKit devalue + AniList GraphQL + FlixCloud HLS ve altyazılar |

- **Bütünlük ve Güncellemeler**: `SHA-256` doğrulaması, `minAppVersion` uyumluluk denetimi, platformlar arası güncelleme rozetleri (`vX -> vY`) ve **Güncelle / Tümünü Güncelle** desteği.
- **Genişletilebilir Biçimler**: Hem **Bildirimsel JSON Manifestleri** (`JSON_MANIFEST`) hem de **İzole QuickJS Eklentileri** (`app.cash.quickjs` Android TV'de, `rquickjs` Rust ile Masaüstü/Mobilde, Node 12 servisi webOS'ta) desteklenir.

### Çoklu Video Oynatma Motoru ve `atris-proxy`
- Android TV'de **Media3 ExoPlayer**, Masaüstünde ise şeffaf kare sızıntısını önleyen opak yükleme/hata arka planlı **Gömülü `libmpv`** ve `hls.js` WebView yedeği.
- **Yerel iOS AVPlayer Köprüsü**: `atris-proxy`, sorunsuz `<video playsInline>` oynatımı ve iOS arka plan askıya alma sonrası otomatik toparlanma için `video/mp2t` MIME normalleştirmesiyle `/proxy-asset/playlist.m3u8` ve `/proxy-asset/segment.ts` yollarını sunar.
- **Akış ve Altyazı İşleme**: Özel HTTP başlıkları (`Referer`, `Origin`, `User-Agent`, çerezler), FlixCloud XOR oynatma listesi çözme (`x-atris-playlist-xor-key`), gizlenmiş HLS oynatma listesi algılama ve anlık `.srt` / `.ass` -> WebVTT dönüşümü.

### Android TV Ana Ekran Entegrasyonu ve Ergonomi
- **Sıradaki ve İzleme Listesi Kanalları**: *İzlemeye Devam Et* kayıtlarını Android TV / Google TV **Watch Next** (`TvContractCompat.WatchNextPrograms`) bölümüne ve *İzleme Listesini* **Ana Ekran Kanalına** (`PreviewPrograms`) senkronize eder.
- **Derin Bağlantı ile Oynatma**: TV başlatıcısından doğrudan `atrisstream://open?...` bağlantılarıyla içerik açar.
- **Bellek Optimizasyonu**: `AtrisApplication.onTrimMemory` ile Coil önbelleğini, OkHttp bağlantı havuzunu ve önbelleğe alınmış QuickJS sağlayıcılarını (`MAX_CACHED_JS_PROVIDERS = 3`) temizler.

### LAN Cihaz / TV Senkronizasyonu
- **Sıfır Yapılandırmalı Keşif**: Yerel ağdaki cihazları mDNS (`_atrisstream._tcp`) üzerinden yayınlar ve keşfeder.
- **6 Haneli PIN Eşleştirmesi**: Birleşik `CanonicalMedia` şeması üzerinden yüklü kaynakları, depo adreslerini, izleme listelerini ve izleme ilerlemesini güvenle senkronize eder.
- **LAN TV APK Gönderimi**: Masaüstü veya Mobilden eşleştirilmiş Android TV cihazlarına doğrudan APK güncellemesi gönderir.

### Masaüstü ve Mobil Kullanıcı Deneyimi
- **Masaüstü**: Daraltılabilir kenar çubuğu, klavye kısayolları (`Ctrl+K` arama, `Space` oynat/duraklat, `F` tam ekran, `M` sessiz, yön tuşları ileri/geri ve ses), keşfet filtre/kaydırma konumu koruma ve sessiz otomatik güncelleyici.
- **Mobil**: Çentik / Dynamic Island güvenli alan uyumu, Android donanım geri tuşu ve yatay ekran döndürme desteği, çift dokunuşla `-10s` / `+10s` sarma alanları, ekran kilidi, `MediaSession` denetimleri, uygulama içi Android APK güncelleyici ve LiveContainer / AltStore / SideStore yerel `openURL` derin bağlantı köprüsü.

---

## Ekran Görüntüleri

### Masaüstü (`1280x780`)

| Ana Sayfa ve Keşfet | İçerik Detayları ve Bölümler |
| :---: | :---: |
| ![Masaüstü Ana Sayfa](docs/screenshots/desktop-home.png) | ![Masaüstü Detaylar](docs/screenshots/desktop-details.png) |

| Kaynaklar, Depolar ve LAN Senkronizasyonu |
| :---: |
| ![Masaüstü Kaynaklar](docs/screenshots/desktop-resources.png) |

### Mobil (`390x844` — iOS & Android)

| Ana Sayfa ve Keşfet | İçerik Detayları ve Bölümler | Kaynaklar ve Senkronizasyon |
| :---: | :---: | :---: |
| <img src="docs/screenshots/mobile-home.png" alt="Mobil Ana Sayfa" width="250" /> | <img src="docs/screenshots/mobile-details.png" alt="Mobil Detaylar" width="250" /> | <img src="docs/screenshots/mobile-resources.png" alt="Mobil Kaynaklar" width="250" /> |

### Android TV / Google TV (`1920x1080`)

| Ana Sayfa ve Keşfet | İçerik Detayları ve Bölümler |
| :---: | :---: |
| ![Android TV Ana Sayfa](docs/screenshots/home.png) | ![Android TV Detaylar](docs/screenshots/details.png) |

| Oynatıcı, Kalite ve Altyazılar | Kaynaklar / Resources |
| :---: | :---: |
| ![Android TV Oynatıcı](docs/screenshots/player.png) | ![Android TV Kaynaklar](docs/screenshots/resources.png) |

### LG webOS TV (`1920x1080`)

| Ana Sayfa ve Keşfet | İçerik Detayları ve Bölümler |
| :---: | :---: |
| ![webOS Ana Sayfa](docs/screenshots/webos-home.png) | ![webOS Detaylar](docs/screenshots/webos-details.png) |

| Kaynaklar / Resources |
| :---: |
| ![webOS Kaynaklar](docs/screenshots/webos-resources.png) |

---

## Mimari

```text
AtrisStream/
├── app/                         # Android TV arayüzü (Compose), TV Ana Ekran Senkronizasyonu, LAN Paste & Güncelleyici
├── core/
│   ├── model/                   # Paylaşımlı Kotlin alan modelleri & MediaProvider sözleşmesi
│   ├── network/                 # OkHttp istemcisi, çerez/başlık yardımcıları, HTTP araçları
│   ├── database/                # Room (WatchProgress, Watchlist, InstalledSource, Repositories) & DataStore
│   └── source-engine/           # JSON_MANIFEST, QuickJS (app.cash.quickjs), SourceManager & SHA-256 doğrulama
├── feature/
│   └── player/                  # Media3 ExoPlayer sarmalayıcısı, parça seçimi, TV oynatıcı arayüzü
├── desktop/                     # Birleşik Masaüstü (Win/macOS/Linux) & Mobil (iOS/Android) Tauri 2 uygulaması
│   ├── src/                     # React 19 + Vite + Tailwind v4 + Zustand + TanStack Query arayüzü
│   ├── scripts/ci/              # Android/iOS CI yama betikleri, Darwin CLI bağlama & altstore-source.json üreticisi
│   └── src-tauri/
│       ├── tauri.conf.json      # Masaüstü Tauri 2 yapılandırması (com.atrishub.atrisstream.desktop)
│       ├── tauri.mobile.conf.json # Mobil Tauri 2 yapılandırması (com.atrishub.atrisstream.mobile)
│       └── crates/
│           ├── atris-core/      # Paylaşımlı Rust alan modelleri
│           ├── atris-storage/   # Gömülü SQLite kalıcılığı (rusqlite)
│           ├── atris-sources/   # JSON manifestler, rquickjs motoru, otomatik depo & SHA-256 doğrulama
│           ├── atris-proxy/     # Yerel axum HTTP/HLS proxy, iOS AVPlayer köprüsü, XOR & SRT/ASS -> VTT
│           └── atris-sync/      # mDNS (_atrisstream._tcp) keşfi, 6 haneli PIN & LAN APK gönderimi
├── webos/                       # LG webOS TV uygulaması (com.atrishub.atrisstream.webos, 1920x1080)
│   ├── appinfo.json             # webOS uygulama manifesti (v0.2.28)
│   ├── src/                     # React 19 + Vite 6 + Zustand + hls.js + D-pad spatialNav.ts
│   ├── service-src/             # TypeScript Node 12 Luna Bus / HTTP RPC servisi (51 metot)
│   ├── service-tests/           # Node servis birim testleri (node --test service-tests/*.test.mjs)
│   └── scripts/                 # Geliştirme çalıştırıcısı & .ipk paketleme betikleri
├── .github/workflows/           # android-ci.yml, desktop-ci.yml, mobile-ci.yml, release.yml
└── docs/
    ├── screenshots/             # Çok platformlu ekran görüntüleri (13 görsel)
    └── source-templates/        # Örnek JSON manifest, JS eklentisi ve depo dizini şablonları
```

---

## Dinamik Kaynaklar / Resources Biçimi

Kullanıcılar tüm platformlardaki **Kaynaklar / Resources** ekranından harici kaynakları veya depo dizinlerini doğrudan ekleyebilir:

- **JSON Manifest Şablonu**: [`docs/source-templates/sample-json-source.json`](docs/source-templates/sample-json-source.json)
- **QuickJS Eklenti Şablonu**: [`docs/source-templates/sample-js-plugin.js`](docs/source-templates/sample-js-plugin.js)
- **Depo Dizini Şablonu**: [`docs/source-templates/sample-repo.json`](docs/source-templates/sample-repo.json)

---

## Derleme ve Test Komutları

### Android TV (Gradle / Kotlin)
Gereksinimler: **JDK 21** ve **Android SDK** (`compileSdk = 35`, `minSdk = 24`, `targetSdk = 35`).

```bash
./gradlew test
./gradlew assembleDebug
```

### Masaüstü (Windows / macOS / Linux)
Gereksinimler: **Node.js 22+**, **Rust stable** ve Tauri 2 işletim sistemi önkoşulları.

```bash
cd desktop
npm ci
npm run build
cargo test --workspace --manifest-path src-tauri/Cargo.toml
npx tauri build
```

### LG webOS TV
Gereksinimler: **Node.js 22+** (servis `esbuild` ile Node 12 CJS hedeflenerek paketlenir; `.ipk` paketlemesi için `@webos-tools/cli` `ares-package`).

```bash
cd webos
npm ci
npm run build
npm run test:service
npm run package:ipk
```

### Mobil (GitHub Actions üzerinden Android & iOS)
Mobil derlemeler [`.github/workflows/mobile-ci.yml`](.github/workflows/mobile-ci.yml) ve [`.github/workflows/release.yml`](.github/workflows/release.yml) üzerinden çalışır:
- **Android Mobil (`ubuntu-24.04`)**: `desktop/**` değişikliklerinde otomatik olarak `aarch64` debug APK, sürümlerde ise imzalı `.apk` + `.aab` oluşturur.
- **iOS Mobil (`macos-15`)**: `workflow_dispatch` (`build_ios=true`), `build-ios` PR etiketi veya GitHub Releases ile doğrulanmış imzasız `.ipa` + `altstore-source.json` üretir.

---

## Katkıda Bulunma

Katkılarınızı bekliyoruz! Kod katkıları ve harici kaynak eklentisi geliştirme kuralları için lütfen [CONTRIBUTING.md](CONTRIBUTING.md) dosyasını inceleyin.

---

## Lisans

Bu proje **MIT Lisansı** altında lisanslanmıştır — ayrıntılar için [LICENSE](LICENSE) dosyasına bakın.

**[AtrisHub](https://atrishub.com)** (`https://atrishub.com`) tarafından desteklenmektedir.
