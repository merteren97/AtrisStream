import * as crypto from "crypto";
import { httpRequestRaw } from "./httpClient";
import { ServiceStorage } from "./storage";
import {
  CanonicalMedia,
  ExternalIds,
  InstalledSource,
  MediaSourceLink,
  MediaType,
  SourceDriverType,
  SourceRepository,
  WatchlistItem,
  WatchProgress,
} from "./types";

export const SUPABASE_URL = "https://unlvqopiblwmjeeosyoj.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_mZ9btJVWDve6r_AT6xBoDA_UHCF0a_t";

export interface CloudSession {
  email: string;
  userId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  lastSyncedAt: number;
}

export interface CloudSyncStatus {
  signedIn: boolean;
  email: string | null;
  userId: string | null;
  lastSyncedAt: number;
  pendingCode: string | null;
  pendingExpiresAt: number;
}

export interface CloudDeviceLoginStart {
  code: string;
  expiresAt: number;
}

export interface CloudDeviceLoginPoll {
  status: "pending" | "approved" | "expired";
  session?: CloudSyncStatus;
}

export interface CloudSyncSummary {
  pushedProgress: number;
  pushedWatchlist: number;
  pushedSources: number;
  pushedRepositories: number;
  pulledSources: number;
  mergedProgress: number;
  mergedWatchlist: number;
  lastSyncedAt: number;
}

const CLOUD_PREF_KEY = "cloudSyncSession";

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function parseExpiresAtMs(value: unknown, expiresIn?: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof expiresIn === "number" && Number.isFinite(expiresIn)) {
    return Date.now() + expiresIn * 1000;
  }
  return Date.now() + 3600 * 1000;
}

function buildProgressKey(p: WatchProgress): string {
  return `${p.sourceId}:${p.mediaId}:${p.seasonNumber ?? -1}:${p.episodeNumber ?? -1}`;
}

function buildWatchlistKey(w: WatchlistItem): string {
  return `${w.sourceId}:${w.mediaId}`;
}

function normalizeDriverType(raw: unknown): SourceDriverType {
  const s = String(raw || "JS_PLUGIN").toUpperCase();
  if (s === "JSON_MANIFEST") return "JSON_MANIFEST";
  if (s === "M3U_PLAYLIST") return "M3U_PLAYLIST";
  if (s === "BUILTIN") return "BUILTIN";
  return "JS_PLUGIN";
}

function normalizeMediaType(raw: unknown): MediaType {
  const s = String(raw || "MOVIE").toUpperCase();
  if (s === "TV") return "TV";
  if (s === "ANIME") return "ANIME";
  if (s === "LIVE") return "LIVE";
  return "MOVIE";
}

export class CloudSyncManager {
  private readonly storage: ServiceStorage;
  private pendingSecret: string | null = null;
  private pendingCode: string | null = null;
  private pendingExpiresAt = 0;

  constructor(storage: ServiceStorage) {
    this.storage = storage;
  }

  private readSession(): CloudSession | null {
    const prefs = this.storage.getPreferences() as unknown as Record<string, unknown>;
    const raw = prefs[CLOUD_PREF_KEY];
    if (!raw || typeof raw !== "object") return null;
    const obj = raw as Partial<CloudSession>;
    if (typeof obj.accessToken !== "string" || !obj.accessToken) return null;
    return {
      email: typeof obj.email === "string" ? obj.email : "",
      userId: typeof obj.userId === "string" ? obj.userId : "",
      accessToken: obj.accessToken,
      refreshToken: typeof obj.refreshToken === "string" ? obj.refreshToken : "",
      expiresAt: typeof obj.expiresAt === "number" ? obj.expiresAt : 0,
      lastSyncedAt: typeof obj.lastSyncedAt === "number" ? obj.lastSyncedAt : 0,
    };
  }

  private writeSession(session: CloudSession | null): void {
    this.storage.savePreferences({
      [CLOUD_PREF_KEY]: session,
    } as Record<string, unknown>);
  }

  private baseHeaders(bearerToken?: string): Record<string, string> {
    const headers: Record<string, string> = {
      apikey: SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
    };
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    } else {
      headers.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
    }
    return headers;
  }

  private async postJson(
    pathName: string,
    body: unknown,
    bearerToken?: string
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const res = await httpRequestRaw(`${SUPABASE_URL}${pathName}`, {
      method: "POST",
      headers: this.baseHeaders(bearerToken),
      body: JSON.stringify(body),
      timeoutMs: 20000,
      maxBytes: 4 * 1024 * 1024,
    });
    const text = res.buffer.toString("utf8").trim();
    const data = text ? safeJsonParse<Record<string, unknown>>(text, {}) : {};
    return { status: res.status, data };
  }

  getStatus(): CloudSyncStatus {
    const session = this.readSession();
    const activePending =
      this.pendingCode && this.pendingExpiresAt > Date.now()
        ? { code: this.pendingCode, expiresAt: this.pendingExpiresAt }
        : null;
    return {
      signedIn: session !== null,
      email: session ? session.email : null,
      userId: session ? session.userId : null,
      lastSyncedAt: session ? session.lastSyncedAt : 0,
      pendingCode: activePending ? activePending.code : null,
      pendingExpiresAt: activePending ? activePending.expiresAt : 0,
    };
  }

  async startDeviceLogin(deviceName?: string): Promise<CloudDeviceLoginStart> {
    const secret = crypto.randomBytes(32).toString("hex");
    const secretHash = sha256Hex(secret);
    const { status, data } = await this.postJson("/rest/v1/rpc/create_device_login_code", {
      p_device_secret_hash: secretHash,
      p_device_name: deviceName || "LG webOS TV",
    });
    if (status < 200 || status >= 300 || typeof data.code !== "string") {
      throw new Error("CLOUD_DEVICE_CODE_FAILED");
    }
    const expiresAt = parseExpiresAtMs(data.expiresAt, 600);
    this.pendingSecret = secret;
    this.pendingCode = data.code;
    this.pendingExpiresAt = expiresAt;
    return { code: data.code, expiresAt };
  }

  async pollDeviceLogin(code?: string): Promise<CloudDeviceLoginPoll> {
    const targetCode = (code || this.pendingCode || "").trim().toUpperCase();
    const secret = this.pendingSecret;
    if (!targetCode || !secret) {
      return { status: "expired" };
    }
    if (this.pendingExpiresAt > 0 && Date.now() > this.pendingExpiresAt) {
      this.pendingSecret = null;
      this.pendingCode = null;
      this.pendingExpiresAt = 0;
      return { status: "expired" };
    }

    const { status, data } = await this.postJson("/rest/v1/rpc/poll_device_login_code", {
      p_code: targetCode,
      p_device_secret_hash: sha256Hex(secret),
    });
    if (status < 200 || status >= 300) {
      throw new Error("CLOUD_POLL_FAILED");
    }

    const state = String(data.status || "expired");
    if (state === "pending") {
      return { status: "pending" };
    }
    if (state === "approved" && data.session && typeof data.session === "object") {
      const s = data.session as Record<string, unknown>;
      const userObj = (s.user && typeof s.user === "object"
        ? (s.user as Record<string, unknown>)
        : {}) as Record<string, unknown>;
      const session: CloudSession = {
        accessToken: String(s.access_token || s.accessToken || ""),
        refreshToken: String(s.refresh_token || s.refreshToken || ""),
        expiresAt: parseExpiresAtMs(s.expires_at ?? s.expiresAt, s.expires_in ?? s.expiresIn),
        userId: String(userObj.id || s.user_id || s.userId || ""),
        email: String(userObj.email || s.email || ""),
        lastSyncedAt: 0,
      };
      if (!session.accessToken) {
        throw new Error("CLOUD_SESSION_INVALID");
      }
      this.writeSession(session);
      this.pendingSecret = null;
      this.pendingCode = null;
      this.pendingExpiresAt = 0;
      return { status: "approved", session: this.getStatus() };
    }

    this.pendingSecret = null;
    this.pendingCode = null;
    this.pendingExpiresAt = 0;
    return { status: "expired" };
  }

  async signInWithPassword(email: string, password: string): Promise<CloudSyncStatus> {
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      throw new Error("INVALID_ARGUMENTS");
    }
    const { status, data } = await this.postJson("/auth/v1/token?grant_type=password", {
      email: cleanEmail,
      password,
    });
    if (status < 200 || status >= 300 || typeof data.access_token !== "string") {
      throw new Error("CLOUD_AUTH_FAILED");
    }
    const userObj = (data.user && typeof data.user === "object"
      ? (data.user as Record<string, unknown>)
      : {}) as Record<string, unknown>;
    const existing = this.readSession();
    const session: CloudSession = {
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : "",
      expiresAt: parseExpiresAtMs(data.expires_at, data.expires_in),
      userId: String(userObj.id || ""),
      email: String(userObj.email || cleanEmail),
      lastSyncedAt: existing && existing.userId === String(userObj.id || "") ? existing.lastSyncedAt : 0,
    };
    this.writeSession(session);
    return this.getStatus();
  }

  signOut(): CloudSyncStatus {
    this.pendingSecret = null;
    this.pendingCode = null;
    this.pendingExpiresAt = 0;
    this.writeSession(null);
    return this.getStatus();
  }

  async refreshSessionIfNeeded(): Promise<CloudSession> {
    const session = this.readSession();
    if (!session) {
      throw new Error("CLOUD_NOT_SIGNED_IN");
    }
    if (session.expiresAt > Date.now() + 60_000) {
      return session;
    }
    if (!session.refreshToken) {
      return session;
    }
    const { status, data } = await this.postJson("/auth/v1/token?grant_type=refresh_token", {
      refresh_token: session.refreshToken,
    });
    if (status < 200 || status >= 300 || typeof data.access_token !== "string") {
      throw new Error("CLOUD_REFRESH_FAILED");
    }
    const userObj = (data.user && typeof data.user === "object"
      ? (data.user as Record<string, unknown>)
      : {}) as Record<string, unknown>;
    const updated: CloudSession = {
      accessToken: data.access_token,
      refreshToken:
        typeof data.refresh_token === "string" ? data.refresh_token : session.refreshToken,
      expiresAt: parseExpiresAtMs(data.expires_at, data.expires_in),
      userId: String(userObj.id || session.userId),
      email: String(userObj.email || session.email),
      lastSyncedAt: session.lastSyncedAt,
    };
    this.writeSession(updated);
    return updated;
  }

  async syncNow(): Promise<CloudSyncSummary> {
    const session = await this.refreshSessionIfNeeded();
    const now = Date.now();

    const localProgress = this.storage.getAllWatchProgress();
    const localWatchlist = this.storage.getWatchlist();
    const localSources = this.storage
      .getAllSources()
      .filter((s) => !(s.isBuiltIn && s.driverType === "BUILTIN"));
    const localRepos = this.storage.getRepositories().map((r) => r.repository);
    const localCanonical = this.storage.getCanonicalMedia();
    const localLinks = this.storage.getMediaSourceLinks();

    const pushPayload = {
      watchProgress: localProgress.map((p) => ({
        key_id: buildProgressKey(p),
        media_id: p.mediaId,
        source_id: p.sourceId,
        type: p.type,
        title: p.title,
        poster_url: p.posterUrl || null,
        season_number: p.seasonNumber ?? null,
        episode_number: p.episodeNumber ?? null,
        position_ms: p.positionMs,
        duration_ms: p.durationMs,
        is_completed: Boolean(p.isCompleted),
        canonical_id: p.canonicalId || null,
        updated_at: p.updatedAt || now,
      })),
      watchlist: localWatchlist.map((w) => ({
        key_id: buildWatchlistKey(w),
        media_id: w.mediaId,
        source_id: w.sourceId,
        type: w.type,
        title: w.title,
        poster_url: w.posterUrl || null,
        year: w.year ?? null,
        rating: w.rating ?? null,
        canonical_id: w.canonicalId || null,
        external_ids_json: w.externalIds ? JSON.stringify(w.externalIds) : null,
        added_at: w.addedAt || now,
        last_checked_at: w.lastCheckedAt ?? null,
        updated_at: Math.max(w.lastCheckedAt || 0, w.addedAt || 0) || now,
      })),
      installedSources: localSources.map((s) => ({
        id: s.id,
        name: s.name,
        version: s.version,
        base_url: s.baseUrl,
        manifest_url: s.manifestUrl || null,
        driver_type: s.driverType,
        enabled: Boolean(s.enabled),
        supported_types_json: JSON.stringify(s.supportedTypes || []),
        languages_json: JSON.stringify(s.languages || []),
        repo_url: s.repoUrl || null,
        sha256: s.sha256 || null,
        status: s.status || null,
        playback_mode: s.playbackMode || null,
        added_at: s.addedAt || now,
        updated_at: s.addedAt || now,
      })),
      sourceRepositories: localRepos.map((r) => ({
        url: r.url,
        name: r.name,
        description: r.description || null,
        homepage: r.homepage || null,
        version: r.version || null,
        added_at: r.addedAt || now,
        updated_at: Math.max(r.lastSyncedAt || 0, r.addedAt || 0) || now,
      })),
      canonicalMedia: localCanonical.map((c) => ({
        canonical_id: c.canonicalId,
        type: c.mediaType,
        title: c.primaryTitle,
        poster_url: c.posterUrl || null,
        year: c.year ?? null,
        external_ids_json: JSON.stringify({
          anilistId: c.anilistId ?? null,
          malId: c.malId ?? null,
          tmdbId: c.tmdbId ?? null,
          imdbId: c.imdbId ?? null,
          livechartId: c.livechartId ?? null,
        }),
        updated_at: c.updatedAt || now,
      })),
      mediaSourceLinks: localLinks.map((l) => ({
        source_id: l.sourceId,
        media_id: l.mediaId,
        canonical_id: l.canonicalId,
        updated_at: l.linkedAt || now,
      })),
    };

    const pushRes = await this.postJson(
      "/rest/v1/rpc/sync_push_batch",
      { payload: pushPayload },
      session.accessToken
    );
    if (pushRes.status < 200 || pushRes.status >= 300) {
      throw new Error("CLOUD_PUSH_FAILED");
    }

    const pullRes = await this.postJson(
      "/rest/v1/rpc/sync_pull_since",
      { since_ms: session.lastSyncedAt || 0 },
      session.accessToken
    );
    if (pullRes.status < 200 || pullRes.status >= 300) {
      throw new Error("CLOUD_PULL_FAILED");
    }

    const pulled = pullRes.data;
    const remoteProgressRows = Array.isArray(pulled.watchProgress)
      ? (pulled.watchProgress as Array<Record<string, unknown>>)
      : [];
    const remoteWatchlistRows = Array.isArray(pulled.watchlist)
      ? (pulled.watchlist as Array<Record<string, unknown>>)
      : [];
    const remoteSourceRows = Array.isArray(pulled.installedSources)
      ? (pulled.installedSources as Array<Record<string, unknown>>)
      : [];
    const remoteRepoRows = Array.isArray(pulled.sourceRepositories)
      ? (pulled.sourceRepositories as Array<Record<string, unknown>>)
      : [];
    const remoteCanonicalRows = Array.isArray(pulled.canonicalMedia)
      ? (pulled.canonicalMedia as Array<Record<string, unknown>>)
      : [];
    const remoteLinkRows = Array.isArray(pulled.mediaSourceLinks)
      ? (pulled.mediaSourceLinks as Array<Record<string, unknown>>)
      : [];

    const incomingSources: InstalledSource[] = [];
    for (let i = 0; i < remoteSourceRows.length; i += 1) {
      const r = remoteSourceRows[i];
      if (r.deleted_at != null || !r.id) continue;
      incomingSources.push({
        id: String(r.id),
        name: String(r.name || r.id),
        version: String(r.version || "1.0.0"),
        baseUrl: String(r.base_url || ""),
        manifestUrl: typeof r.manifest_url === "string" ? r.manifest_url : null,
        driverType: normalizeDriverType(r.driver_type),
        enabled: r.enabled !== false,
        isBuiltIn: false,
        supportedTypes: safeJsonParse<MediaType[]>(String(r.supported_types_json || "[]"), []),
        languages: safeJsonParse<string[]>(String(r.languages_json || "[]"), []),
        addedAt: Number(r.added_at || 0),
        repoUrl: typeof r.repo_url === "string" ? r.repo_url : null,
        sha256: typeof r.sha256 === "string" ? r.sha256 : null,
        status: typeof r.status === "string" ? r.status : null,
        playbackMode: typeof r.playback_mode === "string" ? r.playback_mode : null,
      });
    }

    const incomingRepos: SourceRepository[] = [];
    for (let i = 0; i < remoteRepoRows.length; i += 1) {
      const r = remoteRepoRows[i];
      if (r.deleted_at != null || !r.url) continue;
      incomingRepos.push({
        url: String(r.url),
        name: String(r.name || r.url),
        description: typeof r.description === "string" ? r.description : null,
        homepage: typeof r.homepage === "string" ? r.homepage : null,
        version: typeof r.version === "string" ? r.version : null,
        addedAt: Number(r.added_at || 0),
        lastSyncedAt: Number(r.updated_at || 0),
        lastError: null,
      });
    }

    const incomingCanonical: CanonicalMedia[] = [];
    for (let i = 0; i < remoteCanonicalRows.length; i += 1) {
      const r = remoteCanonicalRows[i];
      if (r.deleted_at != null || !r.canonical_id) continue;
      const ext = safeJsonParse<ExternalIds | null>(
        typeof r.external_ids_json === "string" ? r.external_ids_json : null,
        null
      );
      incomingCanonical.push({
        canonicalId: String(r.canonical_id),
        mediaType: normalizeMediaType(r.type),
        primaryTitle: String(r.title || r.canonical_id),
        posterUrl: typeof r.poster_url === "string" ? r.poster_url : null,
        year: typeof r.year === "number" ? r.year : null,
        anilistId: ext?.anilistId ?? null,
        malId: ext?.malId ?? null,
        tmdbId: ext?.tmdbId ?? null,
        imdbId: ext?.imdbId ?? null,
        livechartId: ext?.livechartId ?? null,
        updatedAt: Number(r.updated_at || 0),
      });
    }

    const incomingLinks: MediaSourceLink[] = [];
    for (let i = 0; i < remoteLinkRows.length; i += 1) {
      const r = remoteLinkRows[i];
      if (r.deleted_at != null || !r.source_id || !r.media_id || !r.canonical_id) continue;
      incomingLinks.push({
        sourceId: String(r.source_id),
        mediaId: String(r.media_id),
        canonicalId: String(r.canonical_id),
        mediaType: "MOVIE",
        sourceTitle: null,
        matchKind: "cloud",
        episodeOffset: 0,
        linkedAt: Number(r.updated_at || 0),
      });
    }

    const incomingProgress: WatchProgress[] = [];
    for (let i = 0; i < remoteProgressRows.length; i += 1) {
      const r = remoteProgressRows[i];
      if (r.deleted_at != null || !r.source_id || !r.media_id) continue;
      incomingProgress.push({
        sourceId: String(r.source_id),
        mediaId: String(r.media_id),
        type: normalizeMediaType(r.type),
        title: String(r.title || ""),
        posterUrl: typeof r.poster_url === "string" ? r.poster_url : null,
        seasonNumber: typeof r.season_number === "number" ? r.season_number : null,
        episodeNumber: typeof r.episode_number === "number" ? r.episode_number : null,
        positionMs: Number(r.position_ms || 0),
        durationMs: Number(r.duration_ms || 0),
        isCompleted: Boolean(r.is_completed),
        canonicalId: typeof r.canonical_id === "string" ? r.canonical_id : null,
        updatedAt: Number(r.updated_at || 0),
      });
    }

    const incomingWatchlist: WatchlistItem[] = [];
    for (let i = 0; i < remoteWatchlistRows.length; i += 1) {
      const r = remoteWatchlistRows[i];
      if (r.deleted_at != null || !r.source_id || !r.media_id) continue;
      const ext = safeJsonParse<ExternalIds | null>(
        typeof r.external_ids_json === "string" ? r.external_ids_json : null,
        null
      );
      incomingWatchlist.push({
        sourceId: String(r.source_id),
        mediaId: String(r.media_id),
        type: normalizeMediaType(r.type),
        title: String(r.title || ""),
        posterUrl: typeof r.poster_url === "string" ? r.poster_url : null,
        year: typeof r.year === "number" ? r.year : null,
        rating: typeof r.rating === "number" ? r.rating : null,
        canonicalId: typeof r.canonical_id === "string" ? r.canonical_id : null,
        externalIds: ext,
        addedAt: Number(r.added_at || 0),
        lastCheckedAt: typeof r.last_checked_at === "number" ? r.last_checked_at : undefined,
      });
    }

    const merged = this.storage.mergeIncomingSync({
      sources: incomingSources,
      watchProgress: incomingProgress,
      watchlist: incomingWatchlist,
      repositories: incomingRepos,
      canonicalMedia: incomingCanonical,
      mediaSourceLinks: incomingLinks,
    });

    const serverTimeMs =
      typeof pulled.serverTimeMs === "number" && Number.isFinite(pulled.serverTimeMs)
        ? pulled.serverTimeMs
        : now;

    this.writeSession({
      ...session,
      lastSyncedAt: serverTimeMs,
    });

    return {
      pushedProgress: localProgress.length,
      pushedWatchlist: localWatchlist.length,
      pushedSources: localSources.length,
      pushedRepositories: localRepos.length,
      pulledSources: merged.pulledSources,
      mergedProgress: merged.mergedProgress,
      mergedWatchlist: merged.mergedWatchlist,
      lastSyncedAt: serverTimeMs,
    };
  }
}
