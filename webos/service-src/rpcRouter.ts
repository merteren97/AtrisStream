import { APP_VERSION } from "./version";
import { fetchSeasonalAnime, fetchWeeklyAnimeSchedule } from "./animeSchedule";
import { CloudSyncManager } from "./cloudSync";
import { LanSyncManager } from "./lanSync";
import { SourceEngine } from "./sourceEngine";
import { ServiceStorage } from "./storage";
import { LocalStreamProxy } from "./streamProxy";
import { searchExternalSubtitles } from "./subtitles";
import {
  AnimeSeason,
  AppPreferences,
  BrowseFilter,
  ExternalIds,
  ExternalSubtitleQuery,
  MediaType,
  SubtitleFormat,
  WatchlistItem,
  WatchProgress,
} from "./types";

export class ServiceRuntime {
  readonly storage: ServiceStorage;
  readonly proxy: LocalStreamProxy;
  readonly sourceEngine: SourceEngine;
  readonly lanSync: LanSyncManager;
  readonly cloudSync: CloudSyncManager;

  constructor(dataDir?: string) {
    this.storage = new ServiceStorage(dataDir);
    this.proxy = new LocalStreamProxy();
    this.sourceEngine = new SourceEngine(this.storage);
    this.lanSync = new LanSyncManager(this.storage);
    this.cloudSync = new CloudSyncManager(this.storage);
  }

  private lanStart?: Promise<unknown>;
  private syncPort = 8787;

  private ensureLan() {
    if (!this.lanStart) {
      this.lanStart = this.lanSync.startServer(this.syncPort)
        .catch(() => { throw new Error("LAN_UNAVAILABLE"); })
        .finally(() => { this.lanStart = undefined; });
    }
    return this.lanStart;
  }

  async initialize(syncPort = 8787): Promise<void> {
    this.syncPort = syncPort;
    await Promise.all([this.proxy.ensureStarted(), this.ensureLan()]);
  }

  async shutdown(): Promise<void> {
    await this.sourceEngine.plugins.close();
    await this.proxy.stop();
    await this.lanSync.stopServer();
  }

  async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "setSessionActivity":
        return this.proxy.getPort();
      case "ping":
        return {
          ok: true,
          version: APP_VERSION,
          proxyPort: this.proxy.getPort(),
          syncServer: this.lanSync.getServerInfo(),
        };

      // Sources & Repositories
      case "getLibrarySnapshot": {
        this.sourceEngine.prepareDefaultRepository();
        const sources = this.storage.getAllSources().map(({ rawConfig, ...metadata }) => metadata);
        return {
          sources, prefs: this.storage.getPreferences(),
          repos: this.sourceEngine.getSourceRepositories(),
          paired: this.storage.getPairedDevices().length > 0,
          needsIndex: this.storage.getRepositories().some(r => !r.cachedIndexJson),
        };
      }
      case "getHomeHistory":
        return {
          progress: this.storage.getContinueWatching(15),
          episodes: this.storage.getWatchlist().filter(item => item.hasNewEpisode),
        };
      case "getSources":
        return this.storage.getAllSources();
      case "addSourceFromUrl":
        return this.sourceEngine.addSourceFromUrl(String(params.url || ""));
      case "installSampleOpenCatalog":
        return this.sourceEngine.installSampleOpenCatalog();
      case "setSourceEnabled":
        this.storage.setSourceEnabled(String(params.id || ""), Boolean(params.enabled));
        return true;
      case "removeSource":
        return this.storage.removeSource(String(params.id || ""));
      case "testSource":
        return this.sourceEngine.testSource(String(params.id || ""));
      case "getSourceRepositories":
        this.sourceEngine.prepareDefaultRepository();
        return this.sourceEngine.getSourceRepositories();
      case "addSourceRepository":
        return this.sourceEngine.addSourceRepository(String(params.url || ""));
      case "refreshSourceRepository":
        return this.sourceEngine.refreshSourceRepository(String(params.url || ""));
      case "refreshAllSourceRepositories":
        return this.sourceEngine.refreshAllSourceRepositories();
      case "removeSourceRepository":
        return this.storage.removeRepository(
          String(params.url || ""),
          Boolean(params.removeInstalledSources)
        );
      case "installSourceFromRepo":
        return this.sourceEngine.installSourceFromRepo(
          String(params.repoUrl || ""),
          String(params.sourceId || "")
        );
      case "updateAllSourcesFromRepo":
        return this.sourceEngine.updateAllSourcesFromRepo(String(params.repoUrl || ""));

      // Catalog & Media
      case "getHome":
        return this.sourceEngine.getHome(
          typeof params.sourceId === "string" ? params.sourceId : null
        );
      case "getBrowsePresets":
        return this.sourceEngine.getBrowsePresets(
          String(params.sourceId || ""),
          String(params.mediaType || "MOVIE") as MediaType
        );
      case "browseMedia":
        return this.sourceEngine.browseMedia(
          String(params.sourceId || ""),
          String(params.mediaType || "MOVIE") as MediaType,
          Number(params.page || 1),
          (params.filter as BrowseFilter | null) || null
        );
      case "searchMedia":
        return this.sourceEngine.searchMedia(
          String(params.query || ""),
          Number(params.page || 1),
          typeof params.sourceId === "string" ? params.sourceId : null
        );
      case "getDetails":
        return this.sourceEngine.getDetails(
          String(params.sourceId || ""),
          String(params.mediaId || ""),
          String(params.mediaType || "MOVIE") as MediaType
        );
      case "getEpisodes":
        return this.sourceEngine.getEpisodes(
          String(params.sourceId || ""),
          String(params.mediaId || ""),
          Number(params.season || 1)
        );
      case "getStreams":
        return this.sourceEngine.getStreams(
          String(params.sourceId || ""),
          String(params.mediaId || ""),
          String(params.mediaType || "MOVIE") as MediaType,
          typeof params.season === "number" ? params.season : null,
          typeof params.episode === "number" ? params.episode : null
        );

      // Source Switching & Canonical Links
      case "searchSourceSwitchCandidates":
        return this.sourceEngine.searchSourceSwitchCandidates({
          currentSourceId: String(params.currentSourceId || ""),
          mediaType: String(params.mediaType || "MOVIE") as MediaType,
          title: String(params.title || ""),
          targetSourceId:
            typeof params.targetSourceId === "string" ? params.targetSourceId : null,
        });
      case "switchMediaSource":
        return this.storage.switchMediaSource({
          fromSourceId: String(params.fromSourceId || ""),
          fromMediaId: String(params.fromMediaId || ""),
          toSourceId: String(params.toSourceId || ""),
          toMediaId: String(params.toMediaId || ""),
          mediaType: String(params.mediaType || "MOVIE") as MediaType,
          toTitle: String(params.toTitle || ""),
          toPosterUrl: typeof params.toPosterUrl === "string" ? params.toPosterUrl : null,
          externalIds: (params.externalIds as ExternalIds | null) || null,
        });
      case "getMediaSourceLinks":
        return this.storage.getMediaSourceLinks(
          typeof params.sourceId === "string" ? params.sourceId : undefined,
          typeof params.mediaId === "string" ? params.mediaId : undefined
        );

      // Anime Schedule
      case "getSeasonalAnime":
        return fetchSeasonalAnime(
          this.storage,
          String(params.season || "WINTER") as AnimeSeason,
          Number(params.year || new Date().getFullYear())
        );
      case "getWeeklyAnimeSchedule":
        return fetchWeeklyAnimeSchedule(this.storage);

      // Watch Progress & Watchlist
      case "getContinueWatching":
        return this.storage.getContinueWatching(Number(params.limit || 20));
      case "getLatestProgress":
        return this.storage.getLatestProgress(
          String(params.sourceId || ""),
          String(params.mediaId || "")
        );
      case "getAllProgress":
        return this.storage.getProgressForMedia(
          String(params.sourceId || ""),
          String(params.mediaId || "")
        );
      case "saveWatchProgress":
        this.storage.upsertWatchProgress(params.progress as WatchProgress, params.checkpoint === true);
        return true;
      case "markWatchProgressCompleted":
        this.storage.markWatchProgressCompleted(
          String(params.sourceId || ""),
          String(params.mediaId || ""),
          typeof params.seasonNumber === "number" ? params.seasonNumber : null,
          typeof params.episodeNumber === "number" ? params.episodeNumber : null
        );
        return true;
      case "setEpisodeCompleted":
        this.storage.setEpisodeCompleted({
          sourceId: String(params.sourceId || ""),
          mediaId: String(params.mediaId || ""),
          mediaType: String(params.mediaType || "TV") as MediaType,
          title: String(params.title || ""),
          posterUrl: typeof params.posterUrl === "string" ? params.posterUrl : null,
          seasonNumber:
            typeof params.seasonNumber === "number" ? params.seasonNumber : null,
          episodeNumber:
            typeof params.episodeNumber === "number" ? params.episodeNumber : null,
          completed: Boolean(params.completed),
        });
        return true;
      case "deleteWatchProgress":
        this.storage.deleteWatchProgress(
          String(params.sourceId || ""),
          String(params.mediaId || ""),
          typeof params.seasonNumber === "number" ? params.seasonNumber : null,
          typeof params.episodeNumber === "number" ? params.episodeNumber : null
        );
        return true;
      case "removeFromContinueWatching":
        this.storage.removeFromContinueWatching(
          String(params.sourceId || ""),
          String(params.mediaId || "")
        );
        return true;
      case "getWatchlist":
        return this.storage.getWatchlist();
      case "isSavedToWatchlist":
        return this.storage.isSavedToWatchlist(
          String(params.sourceId || ""),
          String(params.mediaId || "")
        );
      case "toggleWatchlist":
        return this.storage.toggleWatchlist(params.item as WatchlistItem);
      case "refreshWatchlistEpisodes":
        return this.sourceEngine.refreshWatchlistEpisodes();

      // Preferences
      case "getPreferences":
        return this.storage.getPreferences();
      case "savePreferences":
        return this.storage.savePreferences((params.prefs || {}) as Partial<AppPreferences>);

      // Proxy & External Subtitles
      case "proxyEnsureAlive": {
        const port = await this.proxy.ensureStarted();
        return {
          alive: true,
          restarted: false,
          port,
          baseUrl: this.proxy.getBaseUrl(),
        };
      }
      case "registerProxyStream": {
        await this.proxy.ensureStarted();
        return this.proxy.registerStream(
          String(params.url || ""),
          (params.headers as Record<string, string>) || {}
        );
      }
      case "registerProxySubtitle": {
        await this.proxy.ensureStarted();
        return this.proxy.registerSubtitle(
          String(params.url || ""),
          (params.headers as Record<string, string>) || {},
          String(params.format || "VTT").toUpperCase() as SubtitleFormat
        );
      }
      case "registerInlineSubtitle": {
        await this.proxy.ensureStarted();
        return this.proxy.registerInlineSubtitle(
          String(params.content || ""),
          String(params.format || "VTT").toUpperCase() as SubtitleFormat
        );
      }
      case "searchExternalSubtitles":
        return searchExternalSubtitles(params as unknown as ExternalSubtitleQuery);

      // LAN Sync
      case "getSyncServerInfo":
        await this.ensureLan();
        return this.lanSync.getServerInfo();
      case "regenerateSyncPin":
        await this.ensureLan();
        return this.lanSync.regeneratePin();
      case "getPairedDevices":
        return this.storage.getPairedDevices();
      case "pairDevice":
        await this.ensureLan();
        if (typeof params.host !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(params.host) ||
            !Number.isInteger(params.port) || Number(params.port) < 1 || Number(params.port) > 65535 ||
            typeof params.pin !== "string" || !/^\d{4,8}$/.test(params.pin)) throw new Error("INVALID_ARGUMENTS");
        return this.lanSync.pairWithDevice(
          String(params.host || ""),
          Number(params.port || 8787),
          String(params.pin || "")
        );
      case "removePairedDevice":
        this.storage.removePairedDevice(String(params.id || ""));
        return true;
      case "syncWithDevice":
        return this.lanSync.syncWithDevice(String(params.deviceId || ""));
      case "syncAllPairedDevices":
        return this.lanSync.syncAllPairedDevices();

      // Cloud Sync (Supabase - optional)
      case "getCloudSyncStatus":
        return this.cloudSync.getStatus();
      case "cloudStartDeviceLogin":
        return this.cloudSync.startDeviceLogin(
          typeof params.deviceName === "string" ? params.deviceName : undefined
        );
      case "cloudPollDeviceLogin":
        return this.cloudSync.pollDeviceLogin(
          typeof params.code === "string" ? params.code : undefined
        );
      case "cloudSignIn":
        return this.cloudSync.signInWithPassword(
          String(params.email || ""),
          String(params.password || "")
        );
      case "cloudSignOut":
        return this.cloudSync.signOut();
      case "cloudSyncNow":
        return this.cloudSync.syncNow();

      default:
        throw new Error(`Unknown RPC method: ${method}`);
    }
  }
}
