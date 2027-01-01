import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import { compareSemver } from "./semver";
import {
  AppPreferences,
  CanonicalMedia,
  ExternalIds,
  InstalledSource,
  MediaSourceLink,
  MediaType,
  PairedDevice,
  SourceRepository,
  SourceSwitchResult,
  WatchlistItem,
  WatchProgress,
} from "./types";

interface PersistedState {
  revision?: string;
  version: number;
  sources: InstalledSource[];
  repositories: Array<{
    repository: SourceRepository;
    cachedIndexJson?: string | null;
  }>;
  watchProgress: WatchProgress[];
  watchlist: WatchlistItem[];
  canonicalMedia: CanonicalMedia[];
  mediaSourceLinks: MediaSourceLink[];
  pairedDevices: PairedDevice[];
  syncServerPin: string;
  authorizedSyncTokens: string[];
  preferences: AppPreferences;
  defaultRepoSeeded?: boolean;
}

const DEFAULT_PREFERENCES: AppPreferences = {
  language: "tr",
  accentTheme: "cyan",
  preferredQuality: "1080p",
  preferredSubtitleLang: "tr",
  subtitleAppearance: {
    fontSizeSp: 24,
    textColorArgb: 0xffffffff,
    backgroundColorArgb: 0x80000000,
    edgeType: 1,
  },
  primaryMovieSourceId: null,
  primaryTvSourceId: null,
  primaryAnimeSourceId: null,
  trackSeriesNewEpisodes: true,
  lastPastedSourceUrl: null,
  categoryOrder: null,
  defaultCategory: null,
  hasSeenCategoryOrderHint: false,
};

function generatePin(): string {
  const num = crypto.randomInt ? crypto.randomInt(100000, 1000000) : Math.floor(100000 + Math.random() * 900000);
  return String(num);
}

export function resolveDefaultDataDir(): string {
  if (process.env.ATRIS_WEBOS_DATA_DIR && process.env.ATRIS_WEBOS_DATA_DIR.trim()) {
    return process.env.ATRIS_WEBOS_DATA_DIR.trim();
  }
  const home = os.homedir();
  if (!home) throw new Error("STORAGE_UNAVAILABLE");
  return path.join(home, ".atrisstream-webos");
}

function watchProgressKey(p: Pick<WatchProgress, "sourceId" | "mediaId" | "seasonNumber" | "episodeNumber">): string {
  return `${p.sourceId}::${p.mediaId}::${p.seasonNumber ?? ""}::${p.episodeNumber ?? ""}`;
}

function deriveCanonicalId(
  mediaType: MediaType,
  title: string,
  ext?: ExternalIds | null,
  fallbackSourceId?: string,
  fallbackMediaId?: string
): string {
  if (ext?.anilistId) return `anilist:${ext.anilistId}`;
  if (ext?.malId) return `mal:${ext.malId}`;
  if (ext?.tmdbId) return `tmdb:${mediaType.toLowerCase()}:${ext.tmdbId}`;
  if (ext?.imdbId) return `imdb:${ext.imdbId.trim().toLowerCase()}`;
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug ? `title:${mediaType.toLowerCase()}:${slug}` : `src:${fallbackSourceId}:${fallbackMediaId}`;
}

export class ServiceStorage {
  private readonly filePath: string;
  private state: PersistedState;
  private get checkpointPath() { return this.filePath + ".progress"; }

  constructor(dataDir?: string) {
    const dir = dataDir || resolveDefaultDataDir();
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, "atrisstream-tv-state.json");
    this.state = this.loadFromDisk();
  }

  private createEmptyState(): PersistedState {
    return {
      version: 1,
      sources: [],
      repositories: [],
      watchProgress: [],
      watchlist: [],
      canonicalMedia: [],
      mediaSourceLinks: [],
      pairedDevices: [],
      syncServerPin: generatePin(),
      authorizedSyncTokens: [],
      preferences: {
        ...DEFAULT_PREFERENCES,
        subtitleAppearance: { ...DEFAULT_PREFERENCES.subtitleAppearance },
      },
      defaultRepoSeeded: false,
    };
  }

  private loadFromDisk(): PersistedState {
    try {
      if (!fs.existsSync(this.filePath)) {
        return this.createEmptyState();
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      // Never replay a checkpoint over a newer snapshot (including deletions).
      if (parsed.revision && fs.existsSync(this.checkpointPath)) {
        const delta = JSON.parse(fs.readFileSync(this.checkpointPath, "utf8"));
        if (delta.revision === parsed.revision && Array.isArray(delta.watchProgress)) {
          parsed.watchProgress = delta.watchProgress;
        }
      }
      const base = this.createEmptyState();
      return {
        version: 1,
        revision: parsed.revision,
        sources: Array.isArray(parsed.sources) ? parsed.sources : [],
        repositories: Array.isArray(parsed.repositories) ? parsed.repositories : [],
        watchProgress: Array.isArray(parsed.watchProgress) ? parsed.watchProgress : [],
        watchlist: Array.isArray(parsed.watchlist) ? parsed.watchlist : [],
        canonicalMedia: Array.isArray(parsed.canonicalMedia) ? parsed.canonicalMedia : [],
        mediaSourceLinks: Array.isArray(parsed.mediaSourceLinks) ? parsed.mediaSourceLinks : [],
        pairedDevices: Array.isArray(parsed.pairedDevices) ? parsed.pairedDevices : [],
        syncServerPin:
          typeof parsed.syncServerPin === "string" && /^\d{6}$/.test(parsed.syncServerPin)
            ? parsed.syncServerPin
            : base.syncServerPin,
        authorizedSyncTokens: Array.isArray(parsed.authorizedSyncTokens)
          ? parsed.authorizedSyncTokens.slice(-32)
          : [],
        preferences: {
          ...base.preferences,
          ...(parsed.preferences || {}),
          subtitleAppearance: {
            ...base.preferences.subtitleAppearance,
            ...(parsed.preferences?.subtitleAppearance || {}),
          },
        },
        defaultRepoSeeded: Boolean(parsed.defaultRepoSeeded),
      };
    } catch {
      throw new Error("STORAGE_UNAVAILABLE");
    }
  }

  private flush(checkpoint = false): void {
    const small = checkpoint && !!this.state.revision;
    const destination = small ? this.checkpointPath : this.filePath;
    const tmpPath = `${destination}.${process.pid}.tmp`;
    try {
      if (!small) this.state.revision = crypto.randomBytes(12).toString("hex");
      const data = small ? { revision: this.state.revision, watchProgress: this.state.watchProgress } : this.state;
      fs.writeFileSync(tmpPath, JSON.stringify(data), "utf8");
      fs.renameSync(tmpPath, destination);
      if (!small && fs.existsSync(this.checkpointPath)) {
        try { fs.unlinkSync(this.checkpointPath); } catch { /* Superseded by revision */ }
      }
    } catch {
      this.state = this.loadFromDisk();
      throw new Error("STORAGE_UNAVAILABLE");
    }
  }

  isDefaultRepoSeeded(): boolean {
    return Boolean(this.state.defaultRepoSeeded);
  }

  setDefaultRepoSeeded(seeded: boolean): void {
    this.state.defaultRepoSeeded = seeded;
    this.flush();
  }

  getAllSources(): InstalledSource[] {
    return this.state.sources.slice();
  }

  getEnabledSources(): InstalledSource[] {
    return this.state.sources.filter((s) => s.enabled);
  }

  getSourceById(id: string): InstalledSource | undefined {
    return this.state.sources.find((s) => s.id === id);
  }

  upsertSource(source: InstalledSource): void {
    const idx = this.state.sources.findIndex((s) => s.id === source.id);
    if (idx >= 0) {
      this.state.sources[idx] = source;
    } else {
      this.state.sources.push(source);
    }
    this.flush();
  }

  setSourceEnabled(id: string, enabled: boolean): void {
    const src = this.state.sources.find((s) => s.id === id);
    if (src) {
      src.enabled = enabled;
      this.flush();
    }
  }

  removeSource(id: string): boolean {
    const before = this.state.sources.length;
    this.state.sources = this.state.sources.filter((s) => s.id !== id);
    if (this.state.sources.length !== before) {
      this.flush();
      return true;
    }
    return false;
  }

  getRepositories(): Array<{ repository: SourceRepository; cachedIndexJson?: string | null }> {
    return this.state.repositories.map((r) => ({
      repository: { ...r.repository },
      cachedIndexJson: r.cachedIndexJson,
    }));
  }

  getRepositoryByUrl(url: string): { repository: SourceRepository; cachedIndexJson?: string | null } | undefined {
    const entry = this.state.repositories.find((r) => r.repository.url === url);
    if (!entry) return undefined;
    return {
      repository: { ...entry.repository },
      cachedIndexJson: entry.cachedIndexJson,
    };
  }

  upsertRepository(repository: SourceRepository, cachedIndexJson?: string | null): void {
    const idx = this.state.repositories.findIndex((r) => r.repository.url === repository.url);
    const record = {
      repository,
      cachedIndexJson: cachedIndexJson !== undefined ? cachedIndexJson : undefined,
    };
    if (idx >= 0) {
      this.state.repositories[idx] = {
        repository,
        cachedIndexJson:
          cachedIndexJson !== undefined
            ? cachedIndexJson
            : this.state.repositories[idx].cachedIndexJson,
      };
    } else {
      this.state.repositories.push(record);
    }
    this.flush();
  }

  removeRepository(url: string, removeInstalledSources: boolean): boolean {
    const before = this.state.repositories.length;
    this.state.repositories = this.state.repositories.filter((r) => r.repository.url !== url);
    if (removeInstalledSources) {
      this.state.sources = this.state.sources.filter((s) => s.repoUrl !== url);
    }
    if (this.state.repositories.length !== before || removeInstalledSources) {
      this.flush();
      return true;
    }
    return false;
  }

  getAllWatchProgress(): WatchProgress[] {
    return this.state.watchProgress.slice();
  }

  getContinueWatching(limit = 20): WatchProgress[] {
    const byMedia = new Map<string, WatchProgress>();
    const sorted = this.state.watchProgress
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt);
    for (let i = 0; i < sorted.length; i += 1) {
      const p = sorted[i];
      if (p.isCompleted) continue;
      const key = `${p.sourceId}::${p.mediaId}`;
      if (!byMedia.has(key)) {
        byMedia.set(key, p);
      }
      if (byMedia.size >= limit) break;
    }
    return Array.from(byMedia.values());
  }

  getLatestProgress(sourceId: string, mediaId: string): WatchProgress | null {
    const list = this.state.watchProgress
      .filter((p) => p.sourceId === sourceId && p.mediaId === mediaId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return list[0] || null;
  }

  getProgressForMedia(sourceId: string, mediaId: string): WatchProgress[] {
    return this.state.watchProgress.filter(
      (p) => p.sourceId === sourceId && p.mediaId === mediaId
    );
  }

  upsertWatchProgress(progress: WatchProgress, checkpoint = false): void {
    const key = watchProgressKey(progress);
    const idx = this.state.watchProgress.findIndex((p) => watchProgressKey(p) === key);
    if (idx >= 0) {
      this.state.watchProgress[idx] = progress;
    } else {
      this.state.watchProgress.push(progress);
    }
    if (progress.isCompleted && progress.episodeNumber != null) {
      const wl = this.state.watchlist.find(
        (w) => w.sourceId === progress.sourceId && w.mediaId === progress.mediaId
      );
      if (wl) {
        wl.lastWatchedSeason = progress.seasonNumber ?? 1;
        wl.lastWatchedEpisode = progress.episodeNumber;
        if (wl.latestAvailableEpisode && progress.episodeNumber >= wl.latestAvailableEpisode) {
          wl.hasNewEpisode = false;
          wl.unwatchedAheadCount = 0;
        }
      }
    }
    if (this.state.watchProgress.length > 600) {
      this.state.watchProgress.sort((a, b) => b.updatedAt - a.updatedAt);
      this.state.watchProgress = this.state.watchProgress.slice(0, 600);
    }
    this.flush(checkpoint && !progress.isCompleted);
  }

  markWatchProgressCompleted(
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ): void {
    const existing = this.state.watchProgress.find(
      (p) =>
        p.sourceId === sourceId &&
        p.mediaId === mediaId &&
        (p.seasonNumber ?? null) === (seasonNumber ?? null) &&
        (p.episodeNumber ?? null) === (episodeNumber ?? null)
    );
    if (existing) {
      existing.isCompleted = true;
      existing.updatedAt = Date.now();
      this.flush();
    }
  }

  setEpisodeCompleted(params: {
    sourceId: string;
    mediaId: string;
    mediaType: MediaType;
    title: string;
    posterUrl?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    completed: boolean;
  }): void {
    const existing = this.state.watchProgress.find(
      (p) =>
        p.sourceId === params.sourceId &&
        p.mediaId === params.mediaId &&
        (p.seasonNumber ?? null) === (params.seasonNumber ?? null) &&
        (p.episodeNumber ?? null) === (params.episodeNumber ?? null)
    );
    if (existing) {
      existing.isCompleted = params.completed;
      if (!params.completed) existing.positionMs = 0;
      existing.updatedAt = Date.now();
    } else if (params.completed) {
      this.state.watchProgress.push({
        sourceId: params.sourceId,
        mediaId: params.mediaId,
        type: params.mediaType,
        title: params.title,
        posterUrl: params.posterUrl || null,
        seasonNumber: params.seasonNumber ?? null,
        episodeNumber: params.episodeNumber ?? null,
        positionMs: 1,
        durationMs: 1,
        updatedAt: Date.now(),
        isCompleted: true,
      });
    }
    this.flush();
  }

  deleteWatchProgress(
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ): void {
    const key = watchProgressKey({ sourceId, mediaId, seasonNumber, episodeNumber });
    const next = this.state.watchProgress.filter((p) => watchProgressKey(p) !== key);
    if (next.length !== this.state.watchProgress.length) {
      this.state.watchProgress = next;
      this.flush();
    }
  }

  removeFromContinueWatching(sourceId: string, mediaId: string): void {
    const canonicalId =
      this.state.mediaSourceLinks.find(
        (l) => l.sourceId === sourceId && l.mediaId === mediaId
      )?.canonicalId ||
      this.state.watchProgress.find(
        (p) => p.sourceId === sourceId && p.mediaId === mediaId && Boolean(p.canonicalId)
      )?.canonicalId ||
      null;
    const next = this.state.watchProgress.filter(
      (p) =>
        p.isCompleted ||
        !(
          (p.sourceId === sourceId && p.mediaId === mediaId) ||
          (canonicalId !== null && p.canonicalId === canonicalId)
        )
    );
    if (next.length !== this.state.watchProgress.length) {
      this.state.watchProgress = next;
      this.flush();
    }
  }

  getWatchlist(): WatchlistItem[] {
    return this.state.watchlist.slice().sort((a, b) => {
      const aNew = a.hasNewEpisode ? 1 : 0;
      const bNew = b.hasNewEpisode ? 1 : 0;
      if (aNew !== bNew) return bNew - aNew;
      return b.addedAt - a.addedAt;
    });
  }

  isSavedToWatchlist(sourceId: string, mediaId: string): boolean {
    return this.state.watchlist.some(
      (w) => w.sourceId === sourceId && w.mediaId === mediaId
    );
  }

  toggleWatchlist(item: WatchlistItem): boolean {
    let idx = this.state.watchlist.findIndex(
      (w) => w.sourceId === item.sourceId && w.mediaId === item.mediaId
    );
    if (idx < 0 && item.sourceId === "anilist" && item.externalIds?.anilistId) {
      idx = this.state.watchlist.findIndex(
        (w) => w.type === "ANIME" && w.externalIds?.anilistId === item.externalIds?.anilistId
      );
    }
    if (idx >= 0) {
      this.state.watchlist.splice(idx, 1);
      this.flush();
      return false;
    }
    this.state.watchlist.push(item);
    this.flush();
    return true;
  }

  upsertWatchlistItem(item: WatchlistItem): void {
    const idx = this.state.watchlist.findIndex(
      (w) => w.sourceId === item.sourceId && w.mediaId === item.mediaId
    );
    if (idx >= 0) {
      this.state.watchlist[idx] = item;
    } else {
      this.state.watchlist.push(item);
    }
    this.flush();
  }

  getCanonicalMedia(): CanonicalMedia[] {
    return this.state.canonicalMedia.slice();
  }

  getMediaSourceLinks(sourceId?: string, mediaId?: string): MediaSourceLink[] {
    if (!sourceId || !mediaId) {
      return this.state.mediaSourceLinks.slice();
    }
    const direct = this.state.mediaSourceLinks.find(
      (l) => l.sourceId === sourceId && l.mediaId === mediaId
    );
    if (!direct) return [];
    return this.state.mediaSourceLinks.filter(
      (l) => l.canonicalId === direct.canonicalId
    );
  }

  switchMediaSource(params: {
    fromSourceId: string;
    fromMediaId: string;
    toSourceId: string;
    toMediaId: string;
    mediaType: MediaType;
    toTitle: string;
    toPosterUrl?: string | null;
    externalIds?: ExternalIds | null;
  }): SourceSwitchResult {
    const now = Date.now();
    const existingFromLink = this.state.mediaSourceLinks.find(
      (l) => l.sourceId === params.fromSourceId && l.mediaId === params.fromMediaId
    );
    const canonicalId =
      existingFromLink?.canonicalId ||
      deriveCanonicalId(
        params.mediaType,
        params.toTitle,
        params.externalIds,
        params.toSourceId,
        params.toMediaId
      );

    // Ensure CanonicalMedia + both MediaSourceLinks
    const cmIdx = this.state.canonicalMedia.findIndex((c) => c.canonicalId === canonicalId);
    const cmRecord: CanonicalMedia = {
      canonicalId,
      mediaType: params.mediaType,
      primaryTitle: params.toTitle,
      posterUrl: params.toPosterUrl || null,
      anilistId: params.externalIds?.anilistId ?? null,
      malId: params.externalIds?.malId ?? null,
      tmdbId: params.externalIds?.tmdbId ?? null,
      imdbId: params.externalIds?.imdbId ?? null,
      livechartId: params.externalIds?.livechartId ?? null,
      preferredSourceId: params.toSourceId,
      preferredMediaId: params.toMediaId,
      updatedAt: now,
    };
    if (cmIdx >= 0) this.state.canonicalMedia[cmIdx] = cmRecord;
    else this.state.canonicalMedia.push(cmRecord);

    const upsertLink = (srcId: string, mId: string, title?: string | null) => {
      const idx = this.state.mediaSourceLinks.findIndex(
        (l) => l.sourceId === srcId && l.mediaId === mId
      );
      const rec: MediaSourceLink = {
        sourceId: srcId,
        mediaId: mId,
        canonicalId,
        mediaType: params.mediaType,
        sourceTitle: title || null,
        matchKind: "manual",
        episodeOffset: 0,
        linkedAt: now,
      };
      if (idx >= 0) this.state.mediaSourceLinks[idx] = rec;
      else this.state.mediaSourceLinks.push(rec);
    };
    upsertLink(params.fromSourceId, params.fromMediaId, params.toTitle);
    upsertLink(params.toSourceId, params.toMediaId, params.toTitle);

    // Migrate WatchProgress cleanly
    const fromProg = this.state.watchProgress.filter(
      (p) => p.sourceId === params.fromSourceId && p.mediaId === params.fromMediaId
    );
    let migratedProgressCount = 0;
    for (let i = 0; i < fromProg.length; i += 1) {
      const p = fromProg[i];
      const copied: WatchProgress = {
        ...p,
        sourceId: params.toSourceId,
        mediaId: params.toMediaId,
        title: params.toTitle,
        posterUrl: params.toPosterUrl || p.posterUrl || null,
        canonicalId,
      };
      const key = watchProgressKey(copied);
      const existingIdx = this.state.watchProgress.findIndex((x) => watchProgressKey(x) === key);
      if (existingIdx < 0) {
        this.state.watchProgress.push(copied);
        migratedProgressCount += 1;
      } else if (copied.updatedAt > this.state.watchProgress[existingIdx].updatedAt) {
        this.state.watchProgress[existingIdx] = copied;
        migratedProgressCount += 1;
      }
    }

    // Update Watchlist entry if present
    let watchlistUpdated = false;
    const wlIdx = this.state.watchlist.findIndex(
      (w) => w.sourceId === params.fromSourceId && w.mediaId === params.fromMediaId
    );
    if (wlIdx >= 0) {
      this.state.watchlist[wlIdx] = {
        ...this.state.watchlist[wlIdx],
        sourceId: params.toSourceId,
        mediaId: params.toMediaId,
        title: params.toTitle,
        posterUrl: params.toPosterUrl || this.state.watchlist[wlIdx].posterUrl || null,
        canonicalId,
      };
      watchlistUpdated = true;
    }

    this.flush();
    return {
      canonicalId,
      newSourceId: params.toSourceId,
      newMediaId: params.toMediaId,
      migratedProgressCount,
      watchlistUpdated,
    };
  }

  getPreferences(): AppPreferences {
    return {
      ...this.state.preferences,
      subtitleAppearance: { ...this.state.preferences.subtitleAppearance },
      categoryOrder: Array.isArray(this.state.preferences.categoryOrder)
        ? [...this.state.preferences.categoryOrder]
        : null,
    };
  }

  savePreferences(prefs: Partial<AppPreferences>): AppPreferences {
    this.state.preferences = {
      ...this.state.preferences,
      ...prefs,
      subtitleAppearance: {
        ...this.state.preferences.subtitleAppearance,
        ...(prefs.subtitleAppearance || {}),
      },
    };
    this.flush();
    return this.getPreferences();
  }

  getSyncPin(): string {
    return this.state.syncServerPin;
  }

  regenerateSyncPin(): string {
    this.state.syncServerPin = generatePin();
    this.flush();
    return this.state.syncServerPin;
  }

  isAuthorizedSyncToken(token: string | undefined): boolean {
    if (!token) return false;
    return this.state.authorizedSyncTokens.indexOf(token) >= 0;
  }

  issueSyncToken(): string {
    const token = crypto.randomBytes(24).toString("hex");
    this.state.authorizedSyncTokens.push(token);
    if (this.state.authorizedSyncTokens.length > 32) {
      this.state.authorizedSyncTokens = this.state.authorizedSyncTokens.slice(-32);
    }
    this.flush();
    return token;
  }

  getPairedDevices(): PairedDevice[] {
    return this.state.pairedDevices.slice();
  }

  upsertPairedDevice(device: PairedDevice): void {
    const idx = this.state.pairedDevices.findIndex((d) => d.id === device.id);
    if (idx >= 0) {
      this.state.pairedDevices[idx] = device;
    } else {
      this.state.pairedDevices.push(device);
    }
    this.flush();
  }

  removePairedDevice(id: string): void {
    this.state.pairedDevices = this.state.pairedDevices.filter((d) => d.id !== id);
    this.flush();
  }

  mergeIncomingSync(incoming: {
    sources: InstalledSource[];
    watchProgress: WatchProgress[];
    watchlist: WatchlistItem[];
    repositories: SourceRepository[];
    canonicalMedia: CanonicalMedia[];
    mediaSourceLinks: MediaSourceLink[];
  }): { pushedSources: number; pulledSources: number; mergedProgress: number; mergedWatchlist: number } {
    let pulledSources = 0;
    let mergedProgress = 0;
    let mergedWatchlist = 0;

    for (let i = 0; i < incoming.sources.length; i += 1) {
      const rem = incoming.sources[i];
      if (!rem.id) continue;
      if (rem.isBuiltIn && rem.driverType === "BUILTIN") continue;
      const loc = this.state.sources.find((s) => s.id === rem.id);
      if (!loc) {
        this.state.sources.push(rem);
        pulledSources += 1;
      } else if (
        compareSemver(rem.version, loc.version) > 0 ||
        (compareSemver(rem.version, loc.version) === 0 && rem.addedAt > loc.addedAt)
      ) {
        const idx = this.state.sources.findIndex((s) => s.id === rem.id);
        this.state.sources[idx] = {
          ...rem,
          rawConfig: rem.rawConfig || loc.rawConfig || null,
          sha256: rem.sha256 || loc.sha256 || null,
        };
        pulledSources += 1;
      }
    }

    for (let i = 0; i < incoming.repositories.length; i += 1) {
      const remRepo = incoming.repositories[i];
      if (!remRepo.url) continue;
      const existing = this.state.repositories.find((r) => r.repository.url === remRepo.url);
      if (!existing) {
        this.state.repositories.push({ repository: remRepo });
      } else if (remRepo.lastSyncedAt > existing.repository.lastSyncedAt) {
        existing.repository = {
          ...existing.repository,
          ...remRepo,
        };
      }
    }

    for (let i = 0; i < incoming.canonicalMedia.length; i += 1) {
      const cm = incoming.canonicalMedia[i];
      if (!cm.canonicalId) continue;
      const loc = this.state.canonicalMedia.find((c) => c.canonicalId === cm.canonicalId);
      if (!loc || cm.updatedAt > loc.updatedAt) {
        const idx = this.state.canonicalMedia.findIndex((c) => c.canonicalId === cm.canonicalId);
        if (idx >= 0) this.state.canonicalMedia[idx] = cm;
        else this.state.canonicalMedia.push(cm);
      }
    }
    for (let i = 0; i < incoming.mediaSourceLinks.length; i += 1) {
      const link = incoming.mediaSourceLinks[i];
      if (!link.sourceId || !link.mediaId) continue;
      const locIdx = this.state.mediaSourceLinks.findIndex(
        (l) => l.sourceId === link.sourceId && l.mediaId === link.mediaId
      );
      if (locIdx < 0 || link.linkedAt > this.state.mediaSourceLinks[locIdx].linkedAt) {
        if (locIdx >= 0) this.state.mediaSourceLinks[locIdx] = link;
        else this.state.mediaSourceLinks.push(link);
      }
    }

    for (let i = 0; i < incoming.watchProgress.length; i += 1) {
      const rem = incoming.watchProgress[i];
      if (!rem.sourceId || !rem.mediaId) continue;
      const key = watchProgressKey(rem);
      const locIdx = this.state.watchProgress.findIndex((p) => watchProgressKey(p) === key);
      if (locIdx < 0) {
        this.state.watchProgress.push(rem);
        mergedProgress += 1;
      } else {
        const loc = this.state.watchProgress[locIdx];
        const shouldTake =
          rem.updatedAt > loc.updatedAt ||
          (rem.updatedAt === loc.updatedAt && rem.isCompleted && !loc.isCompleted);
        if (shouldTake) {
          this.state.watchProgress[locIdx] = rem;
          mergedProgress += 1;
        }
      }
    }

    for (let i = 0; i < incoming.watchlist.length; i += 1) {
      const rem = incoming.watchlist[i];
      if (!rem.sourceId || !rem.mediaId) continue;
      const locIdx = this.state.watchlist.findIndex(
        (w) => w.sourceId === rem.sourceId && w.mediaId === rem.mediaId
      );
      if (locIdx < 0) {
        this.state.watchlist.push(rem);
        mergedWatchlist += 1;
      } else if (rem.addedAt > this.state.watchlist[locIdx].addedAt) {
        this.state.watchlist[locIdx] = rem;
        mergedWatchlist += 1;
      }
    }

    this.flush();
    return {
      pushedSources: this.state.sources.length,
      pulledSources,
      mergedProgress,
      mergedWatchlist,
    };
  }
}
