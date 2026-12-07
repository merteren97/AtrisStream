# AtrisStream

[![Android TV CI](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/android-ci.yml)
[![Desktop CI](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/desktop-ci.yml)
[![Mobile CI](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml/badge.svg)](https://github.com/merteren97/AtrisStream/actions/workflows/mobile-ci.yml)
[![Lisans: MIT](https://img.shields.io/badge/Lisans-MIT-blue.svg)](LICENSE)
[![Platformlar](https://img.shields.io/badge/Platformlar-Android%20TV%20%7C%20Masa%C3%BCst%C3%BC%20%7C%20Android%20%7C%20iOS-0ea5e9.svg)](#platformlar-ve-i%CC%87ndirmeler)

**AtrisStream**; **Android TV / Google TV**, **Masaüstü (Windows, macOS, Linux)**, **Android Mobil** ve **iOS** için geliştirilmiş, dahili sağlayıcıları, bildirimsel JSON manifestlerini, izole QuickJS JavaScript eklentilerini ve yerel ağ TV senkronizasyonunu destekleyen **Hibrit Dinamik Kaynak Motoru** ("Kaynaklar / Resources") tabanlı açık kaynaklı çok platformlu yayın oynatıcısıdır.

🇬🇧 [For English documentation, see README.md](README.md)

> **[AtrisHub](https://atrishub.com) tarafından desteklenmektedir** — Daha fazla geliştirici aracı, ürün ve proje için **[https://atrishub.com](https://atrishub.com)** adresini ziyaret edin.

---

## Platformlar ve İndirmeler

Tüm platformlar için hazır kurulum paketleri GitHub Actions üzerinden otomatik derlenir ve [**GitHub Releases**](https://github.com/merteren97/AtrisStream/releases) sayfasında yayınlanır:

| Platform | Teknoloji Yığını | Oynatıcı Motoru | Sürüm Paketi |
| :--- | :--- | :--- | :--- |
| **Android TV / Google TV** | Kotlin, Jetpack Compose, Room | Media3 ExoPlayer (`OkHttpDataSource`) | `AtrisStream-AndroidTV-*.apk` |
| **Masaüstü (Win / macOS / Linux)** | Tauri 2, Rust (5 crate), React 19, Tailwind v4 | Gömülü `libmpv` + Yerel `atris-proxy` / `hls.js` | `.exe`, `.msi`, `.dmg`, `.AppImage`, `.deb` |
| **Android Mobil** | Tauri 2 Mobile, ortak Rust çekirdeği & React 19 UI | Yerel `atris-proxy` + `hls.js` / WebView `<video>` | `AtrisStream-AndroidMobile-*.apk` & `.aab` |
| **iOS (iPhone / iPad)** | Tauri 2 Mobile, ortak Rust çekirdeği & React 19 UI | Yerel `atris-proxy` + native AVPlayer `<video playsInline>` | `AtrisStream-iOS-*-unsigned.ipa` + `altstore-source.json` |

> **iOS Kurulumu (AltStore / SideStore / Sideloadly):** AtrisStream dinamik QuickJS kaynak eklentilerini desteklediği için iOS sürümleri doğrudan GitHub Releases üzerinde doğrulanmış **imzasız (unsigned) `.ipa`** olarak ve AltStore / SideStore üzerinden tek dokunuşla güncelleme alabilmek için otomatik üretilen `altstore-source.json` beslemesiyle dağıtılır.

---

## Özellikler

- **Çok Platformlu Birleşik Deneyim**:
  - **Android TV / Google TV**: D-pad kumanda navigasyonu, Leanback başlatıcı ve TV ekranı ergonomisine özel arayüz.
  - **Masaüstü**: Çerçevesiz koyu tema arayüzü, daraltılabilir kenar çubuğu, klavye kısayolları (`Ctrl+K`, `Space`, `F`, `M`, yön tuşları) ve otomatik güncelleme.
  - **Mobil (iOS & Android)**: Safe-area (çentik / Dynamic Island) uyumlu dokunmatik kabuk, alt sekme çubuğu, kategori filtre hapları, Android donanım geri tuşu desteği ve mobil alt çekmeceler (Bottom Sheet).
- **Çoklu Video Motoru ve Yerel Akış Proxy'si**:
  - **Media3 ExoPlayer (Android TV)** ve **Gömülü `libmpv` (Masaüstü)** ile donanım hızlandırma, HLS (`.m3u8`), DASH (`.mpd`), MP4/MKV ve özel HTTP başlıkları (`Referer`, `Origin`, `User-Agent`, çerezler).
  - **Gömülü Rust Akış Proxy'si (`atris-proxy`)**: Masaüstü ve Mobilde `127.0.0.1` üzerinde çalışarak özel başlıkları enjekte eder, HLS manifest/segment/anahtar adreslerini yeniden yazar, `.srt`/`.ass` altyazılarını WebVTT'ye çevirir ve iOS arka plan dönüşlerinde soketi otomatik kurtarır.
  - **Dokunmatik Mobil Oynatıcı**: iOS satır içi (`playsInline`) oynatma, sol/sağ çift dokunuşla `-10 sn` / `+10 sn` sarma, ekran kilidi, yatay yön kilidi, MediaSession kilit ekranı bilgisi ve dokunmatik sunucu/kalite/altyazı/hız menüleri.
- **Hibrit Dinamik Kaynak Motoru ("Kaynaklar / Resources")**:
  - **Dahili Sağlayıcılar**: `Movy.sx`, `ReAnime` ve `AnimeX` varsayılan olarak yerleşik gelir (Film, Dizi, Anime).
  - **Bildirimsel JSON Manifestleri**: Kod yazmadan CSS seçicileri / JSON yol eşlemeleriyle yeni siteler ekleyin.
  - **QuickJS Korumalı JS Eklentileri**: Karmaşık siteler için izole JavaScript eklentileri (Android TV'de `app.cash.quickjs`, Rust/Masaüstü/Mobilde `rquickjs`).
  - **Depo Katalogları**: `repo.json` depolarına abone olun, kaynaklara göz atın, kurun ve topluca güncelleyin.
- **Yerel Ağ TV Senkronizasyonu ve İzleme Listesi Takibi**:
  - Yerel ağdaki Android TV cihazlarını mDNS (`_atrisstream._tcp`) ile keşfedin veya **6 haneli PIN** ile eşleştirerek kaynakları, depoları, izleme listesini, izleme geçmişini senkronize edin ya da TV'ye APK güncellemesi gönderin.
  - Yerel veri saklama (Android TV'de Room, Masaüstü/Mobilde gömülü SQLite / `rusqlite`) ile kaldığın yerden devam et, izleme listesinde yeni bölüm takibi ve özelleştirilebilir altyazı görünümü.

---

## Ekran Görüntüleri

### Masaüstü (Windows / macOS / Linux)

| Ana Sayfa & Keşfet | Detaylar & Bölümler |
| :---: | :---: |
| ![Masaüstü Ana Sayfa](docs/screenshots/desktop-home.png) | ![Masaüstü Detaylar](docs/screenshots/desktop-details.png) |

| Kaynaklar, Dahili Sağlayıcılar & TV Senkronizasyonu |
| :---: |
| ![Masaüstü Kaynaklar](docs/screenshots/desktop-resources.png) |

### Mobil (iOS & Android)

| Keşfet & Kategori Hapları | Detaylar & Kaldığın Yerden Devam | Kaynaklar & TV Senkronizasyonu |
| :---: | :---: | :---: |
| <img src="docs/screenshots/mobile-home.png" alt="Mobil Ana Sayfa" width="260" /> | <img src="docs/screenshots/mobile-details.png" alt="Mobil Detaylar" width="260" /> | <img src="docs/screenshots/mobile-resources.png" alt="Mobil Kaynaklar" width="260" /> |

### Android TV / Google TV

| Ana Sayfa & Keşfet | Detaylar & Bölümler |
| :---: | :---: |
| ![TV Ana Sayfa](docs/screenshots/home.png) | ![TV Detaylar](docs/screenshots/details.png) |

| Oynatıcı, Kalite & Altyazılar | Kaynaklar / Resources & LAN Yapıştırıcı |
| :---: | :---: |
| ![TV Video Oynatıcı](docs/screenshots/player.png) | ![TV Kaynaklar Yönetimi](docs/screenshots/resources.png) |

---

## Mimari

AtrisStream, modüler bir Kotlin/Gradle Android TV uygulaması ile Masaüstü, Android Mobil ve iOS'u birlikte hedefleyen birleşik bir Tauri 2 + Rust + React 19 uygulamasını tek repoda birleştirir:

```text
AtrisStream/
├── app/                         # Android TV arayüzü, navigasyon, AppContainer DI, LAN Yapıştırıcı & Güncelleyici
├── core/
│   ├── model/                   # Ortak Kotlin alan modelleri ve MediaProvider arayüzü
│   ├── network/                 # OkHttp istemcisi, çerez/başlık yardımcıları, HTTP araçları
│   ├── database/                # Room (WatchProgress, Watchlist, InstalledSource, Depolar) ve DataStore
│   └── source-engine/           # Movy, ReAnime, AnimeX, JsonManifest, QuickJS, SourceManager
├── feature/
│   └── player/                  # Media3 ExoPlayer sarmalayıcı, kalite/altyazı seçimi, TV oynatıcı arayüzü
├── desktop/                     # Birleşik Masaüstü (Win/macOS/Linux) ve Mobil (iOS/Android) Tauri 2 uygulaması
│   ├── src/                     # React 19 + Vite + Tailwind v4 + Zustand + TanStack Query duyarlı arayüz
│   ├── scripts/ci/              # Android/iOS CI yama betikleri, Darwin CLI bağlama & AltStore besleme üretici
│   └── src-tauri/
│       ├── tauri.conf.json      # Masaüstü Tauri 2 yapılandırması
│       ├── tauri.mobile.conf.json # Mobil Tauri 2 overlay yapılandırması (com.atrishub.atrisstream.mobile)
│       ├── capabilities/        # Platforma göre ayrılmış masaüstü ve mobil Tauri izinleri
│       └── crates/
│           ├── atris-core/      # Ortak Rust alan modelleri
│           ├── atris-storage/   # Gömülü SQLite kalıcılığı (rusqlite)
│           ├── atris-sources/   # Movy, ReAnime, AnimeX, JSON manifest, rquickjs (rustls-tls)
│           ├── atris-proxy/     # Yerel axum HTTP/HLS proxy, özel başlıklar, SRT/ASS -> VTT
│           └── atris-sync/      # mDNS TV keşfi ve 6 haneli PIN ile yerel ağ senkronizasyonu
├── .github/workflows/           # android-ci.yml, desktop-ci.yml, mobile-ci.yml, release.yml
└── docs/
    ├── screenshots/             # Android TV, Masaüstü ve Mobil ekran görüntüleri
    └── source-templates/        # Örnek JSON manifest, JS eklentisi ve depo indeksi şablonları
```

---

## Dinamik Kaynaklar / Resources Formatı

Kullanıcılar herhangi bir platformda uygulama içindeki **Kaynaklar / Resources** ekranından doğrudan harici kaynaklar veya kaynak depoları ekleyebilirler:

- **JSON Manifest Şablonu**: [`docs/source-templates/sample-json-source.json`](docs/source-templates/sample-json-source.json)
- **QuickJS Eklenti Şablonu**: [`docs/source-templates/sample-js-plugin.js`](docs/source-templates/sample-js-plugin.js)
- **Depo İndeksi Şablonu**: [`docs/source-templates/sample-repo.json`](docs/source-templates/sample-repo.json)

---

## Derleme Talimatları

### Android TV (Gradle / Kotlin)
Gereksinimler: **JDK 21** ve **Android SDK** (`compileSdk = 35`, `minSdk = 24`, `targetSdk = 35`).

```bash
./gradlew test
./gradlew assembleDebug
```

### Masaüstü (Windows / macOS / Linux)
Gereksinimler: **Node.js 22+**, **Rust stable** ve Tauri 2 işletim sistemi bağımlılıkları.

```bash
cd desktop
npm ci
npm run build
cargo test --workspace --manifest-path src-tauri/Cargo.toml
npx tauri build
```

### Mobil (GitHub Actions Üzerinden Android & iOS)
Mobil derlemeler doğrudan GitHub Actions üzerinde [`.github/workflows/mobile-ci.yml`](.github/workflows/mobile-ci.yml) ve [`.github/workflows/release.yml`](.github/workflows/release.yml) ile çalışır:
- **Android Mobil (`ubuntu-24.04`)**: `desktop/**` değişikliklerinde otomatik `aarch64` debug APK; sürümlerde imzalı release APK + Google Play AAB üretir.
- **iOS Mobil (`macos-15`)**: `workflow_dispatch` (`build_ios=true`), `build-ios` PR etiketi veya GitHub Releases üzerinden doğrulanmış imzasız `.ipa` + `altstore-source.json` üretir.

---

## Katkıda Bulunma

Katkılarınızı bekliyoruz! Kod katkıları ve harici kaynak eklentisi geliştirme kuralları için [CONTRIBUTING.md](CONTRIBUTING.md) dosyasını inceleyebilirsiniz.

---

## Lisans

Bu proje **MIT Lisansı** altında lisanslanmıştır — ayrıntılar için [LICENSE](LICENSE) dosyasına bakın.

**[AtrisHub](https://atrishub.com)** (`https://atrishub.com`) tarafından desteklenmektedir.
