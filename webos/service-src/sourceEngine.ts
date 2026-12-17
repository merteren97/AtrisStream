import { findScheduleMatchForWatchlistItem } from "./animeMatch";
import { fetchWeeklyAnimeSchedule } from "./animeSchedule";
import { PluginPool, PluginJob } from "./pluginPool";
import { download, repositoryUrl } from "./repositoryHttp";
import { APP_VERSION } from "./version";
import * as crypto from "crypto";
import * as vm from "vm";
import { httpGetText, runSyncHttpBridge } from "./httpClient";
import { compareSemver, validateHttpUrl } from "./semver";
import { ServiceStorage } from "./storage";
import {
  BrowseFilter,
  BrowsePreset,
  Episode,
  HomeSection,
  InstalledSource,
  MediaCard,
  MediaDetails,
  MediaType,
  PagedResult,
  RepoCatalogSource,
  RepoSourceInstallState,
  SourceHealthResult,
  SourceRepository,
  SourceRepositoryView,
  SourceSearchResult,
  SourceSwitchCandidate,
  StreamFormat,
  StreamResult,
  StreamSource,
  SubtitleFormat,
  SubtitleTrack,
} from "./types";

const MAX_REPO_BYTES = 2 * 1024 * 1024;
const MAX_PLUGIN_BYTES = 512 * 1024;
const OFFICIAL_REPO_URL =
  "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json";

interface RepoEntryDto {
  id?: string;
  name?: string;
  description?: string;
  version?: string;
  driverType?: string;
  manifestUrl?: string;
  scriptUrl?: string;
  url?: string;
  iconUrl?: string;
  supportedTypes?: string[];
  languages?: string[];
  status?: string;
  playbackMode?: string;
  minAppVersion?: string;
  sha256?: string;
}

interface RepoIndexDto {
  name?: string;
  description?: string;
  homepage?: string;
  version?: string;
  sources: RepoEntryDto[];
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function normalizeMediaType(raw: unknown, fallback: MediaType = "MOVIE"): MediaType {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "MOVIE" || s === "TV" || s === "ANIME" || s === "LIVE") return s;
  return fallback;
}

function normalizeTypes(raw?: string[]): MediaType[] {
  if (!Array.isArray(raw) || raw.length === 0) return ["MOVIE", "TV"];
  const valid: MediaType[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const t = String(raw[i] || "").toUpperCase();
    if (t === "MOVIE" || t === "TV" || t === "ANIME" || t === "LIVE") {
      if (valid.indexOf(t) < 0) valid.push(t);
    }
  }
  return valid.length > 0 ? valid : ["MOVIE", "TV"];
}

function resolveMaybeRelativeUrl(raw: unknown, baseUrl: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.indexOf("http://") === 0 || trimmed.indexOf("https://") === 0) {
    return trimmed;
  }
  if (trimmed.indexOf("//") === 0) {
    return `https:${trimmed}`;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

function normalizeCard(
  raw: Record<string, unknown>,
  sourceId: string,
  baseUrl: string
): MediaCard {
  return {
    id: String(raw.id || ""),
    sourceId: String(raw.sourceId || sourceId),
    title: String(raw.title || ""),
    posterUrl: resolveMaybeRelativeUrl(raw.posterUrl, baseUrl),
    backdropUrl: resolveMaybeRelativeUrl(raw.backdropUrl, baseUrl),
    type: normalizeMediaType(raw.type, "MOVIE"),
    year: typeof raw.year === "number" ? raw.year : null,
    rating: typeof raw.rating === "number" ? raw.rating : null,
    subtitle: typeof raw.subtitle === "string" ? raw.subtitle : null,
  };
}

function inferStreamFormat(url: string, explicit?: unknown): StreamFormat {
  const up = String(explicit || "").trim().toUpperCase();
  if (up === "HLS" || up === "DASH" || up === "MP4") return up;
  const lower = url.toLowerCase();
  if (lower.indexOf(".m3u8") >= 0) return "HLS";
  if (lower.indexOf(".mpd") >= 0) return "DASH";
  if (lower.indexOf(".mp4") >= 0 || lower.indexOf(".mkv") >= 0 || lower.indexOf(".webm") >= 0) {
    return "MP4";
  }
  return "UNKNOWN";
}

function inferSubtitleFormat(url: string, explicit?: unknown): SubtitleFormat {
  const up = String(explicit || "").trim().toUpperCase();
  if (up === "VTT" || up === "SRT" || up === "ASS") return up;
  const lower = url.split("?")[0].toLowerCase();
  if (lower.slice(-4) === ".srt") return "SRT";
  if (lower.slice(-4) === ".ass" || lower.slice(-4) === ".ssa") return "ASS";
  return "VTT";
}

function normalizeHeadersMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const val = obj[keys[i]];
    if (val !== undefined && val !== null) {
      out[keys[i]] = String(val);
    }
  }
  return out;
}

function normalizeStreamResult(raw: unknown, baseUrl: string): StreamResult {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawStreams = Array.isArray(obj.streams) ? obj.streams : [];
  const rawSubs = Array.isArray(obj.subtitles) ? obj.subtitles : [];

  const streams: StreamSource[] = [];
  for (let i = 0; i < rawStreams.length; i += 1) {
    const item = (rawStreams[i] || {}) as Record<string, unknown>;
    const resolved = resolveMaybeRelativeUrl(item.url, baseUrl);
    if (!resolved) continue;
    streams.push({
      url: resolved,
      quality: String(item.quality || "Auto").trim() || "Auto",
      format: inferStreamFormat(resolved, item.format),
      serverName: String(item.serverName || "Default").trim() || "Default",
      audioLang: typeof item.audioLang === "string" ? item.audioLang : null,
      headers: normalizeHeadersMap(item.headers),
    });
  }

  const subtitles: SubtitleTrack[] = [];
  for (let i = 0; i < rawSubs.length; i += 1) {
    const sub = (rawSubs[i] || {}) as Record<string, unknown>;
    const resolved = resolveMaybeRelativeUrl(sub.url, baseUrl);
    if (!resolved) continue;
    subtitles.push({
      url: resolved,
      language: String(sub.language || "und").trim() || "und",
      label: String(sub.label || "Subtitle").trim() || "Subtitle",
      format: inferSubtitleFormat(resolved, sub.format),
      headers: normalizeHeadersMap(sub.headers),
      isExternal: typeof sub.isExternal === "boolean" ? sub.isExternal : true,
    });
  }

  return { streams, subtitles };
}

function parseDriverType(
  raw: string | undefined,
  url: string
): "JSON_MANIFEST" | "JS_PLUGIN" | "M3U_PLAYLIST" {
  const upper = (raw || "").trim().toUpperCase();
  if (upper === "JSON_MANIFEST") return "JSON_MANIFEST";
  if (upper === "JS_PLUGIN") return "JS_PLUGIN";
  if (upper === "M3U_PLAYLIST" || upper === "M3U") return "M3U_PLAYLIST";
  const pathPart = url.split("?")[0].toLowerCase();
  if (
    pathPart.slice(-4) === ".m3u" ||
    pathPart.slice(-5) === ".m3u8"
  ) {
    return "M3U_PLAYLIST";
  }
  if (pathPart.slice(-5) === ".json") return "JSON_MANIFEST";
  return "JS_PLUGIN";
}

function deriveStem(url: string, fallback: string): string {
  const clean = url.split("?")[0].split("#")[0];
  const file = clean.split("/").pop() || "";
  const stem = file.replace(/\.(js|json|m3u8?|txt)$/i, "").trim();
  return stem || fallback;
}

function extractJsManifest(script: string, fallbackUrl: string): {
  id: string;
  name: string;
  version: string;
  baseUrl: string;
  supportedTypes: MediaType[];
  languages: string[];
  browsePresets: BrowsePreset[];
} {
  const match = /(?:var|let|const)\s+manifest\s*=\s*(\{[\s\S]*?\})\s*;/m.exec(script);
  if (match && match[1]) {
    try {
      const dto = vm.runInNewContext(`(${match[1]})`, {}, { timeout: 500 }) as {
        id?: string;
        name?: string;
        version?: string;
        baseUrl?: string;
        supportedTypes?: string[];
        languages?: string[];
        browsePresets?: BrowsePreset[];
      };
      if (dto && typeof dto === "object") {
        const id = (dto.id || "").trim() || deriveStem(fallbackUrl, "js_plugin");
        return {
          id,
          name: (dto.name || "").trim() || id,
          version: (dto.version || "").trim() || "1.0.0",
          baseUrl: (dto.baseUrl || "").trim() || fallbackUrl,
          supportedTypes: normalizeTypes(dto.supportedTypes),
          languages:
            Array.isArray(dto.languages) && dto.languages.length > 0 ? dto.languages : ["en"],
          browsePresets: Array.isArray(dto.browsePresets) ? dto.browsePresets : [],
        };
      }
    } catch {
      // Fallback below
    }
  }
  const fallbackId = deriveStem(fallbackUrl, "js_plugin");
  return {
    id: fallbackId,
    name: fallbackId,
    version: "1.0.0",
    baseUrl: fallbackUrl,
    supportedTypes: ["MOVIE", "TV"],
    languages: ["en"],
    browsePresets: [],
  };
}

function buildAtob(): (input: string) => string {
  return (input: string) => {
    const cleaned = String(input || "")
      .replace(/[\t\n\f\r ]+/g, "")
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    return Buffer.from(cleaned, "base64").toString("binary");
  };
}

function buildBtoa(): (input: string) => string {
  return (input: string) => Buffer.from(String(input || ""), "binary").toString("base64");
}

class JsPluginRunner {
  private readonly context: vm.Context;
  private readonly cookieJar: Record<string, Record<string, string>> = {};
  readonly browsePresets: BrowsePreset[];
  readonly baseUrl: string;
  readonly sourceId: string;

  constructor(script: string, fallbackUrl: string, sourceId: string) {
    const meta = extractJsManifest(script, fallbackUrl);
    this.browsePresets = meta.browsePresets;
    this.baseUrl = meta.baseUrl;
    this.sourceId = sourceId;

    const jar = this.cookieJar;
    const atrisHttp = {
      get: (url: string, headersJson?: string) =>
        runSyncHttpBridge({
          action: "get",
          url: String(url),
          headers: safeParseHeaders(headersJson),
          cookieJar: jar,
        }),
      post: (url: string, body: string, contentType?: string, headersJson?: string) =>
        runSyncHttpBridge({
          action: "post",
          url: String(url),
          body: String(body || ""),
          contentType: contentType || "application/json",
          headers: safeParseHeaders(headersJson),
          cookieJar: jar,
        }),
      getResponse: (url: string, headersJson?: string) =>
        runSyncHttpBridge({
          action: "getResponse",
          url: String(url),
          headers: safeParseHeaders(headersJson),
          cookieJar: jar,
        }),
      postResponse: (url: string, body: string, contentType?: string, headersJson?: string) =>
        runSyncHttpBridge({
          action: "postResponse",
          url: String(url),
          body: String(body || ""),
          contentType: contentType || "application/json",
          headers: safeParseHeaders(headersJson),
          cookieJar: jar,
        }),
    };

    const sandbox: Record<string, unknown> = {
      atrisHttp,
      httpGet: (url: string, headersJson?: string) => atrisHttp.get(url, headersJson),
      httpPost: (url: string, body: string, headersJson?: string) =>
        atrisHttp.post(url, body, "application/json", headersJson),
      httpGetResponse: (url: string, headersJson?: string) =>
        JSON.parse(atrisHttp.getResponse(url, headersJson)),
      httpPostResponse: (url: string, body: string, headersJson?: string) =>
        JSON.parse(atrisHttp.postResponse(url, body, "application/json", headersJson)),
      atob: buildAtob(),
      btoa: buildBtoa(),
      console: {
        log: () => {},
        warn: () => {},
        error: () => {},
      },
      URL,
      URLSearchParams,
    };

    const vmPolyfills = [
      'if (!String.prototype.replaceAll) { String.prototype.replaceAll = function(s, r) { var str = String(this); if (s instanceof RegExp) { if (!s.global) { throw new TypeError("String.prototype.replaceAll called with a non-global RegExp argument"); } return str.replace(s, r); } return typeof r === "function" ? str.replace(new RegExp(String(s).replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&"), "g"), r) : str.split(String(s)).join(String(r)); }; }',
      'if (!Array.prototype.at) { Array.prototype.at = function(n) { var i = n >= 0 ? n : this.length + n; return i >= 0 && i < this.length ? this[i] : undefined; }; }',
      'if (!Object.fromEntries) { Object.fromEntries = function(entries) { var o = {}; if (entries) { for (var i = 0; i < entries.length; i++) { o[entries[i][0]] = entries[i][1]; } } return o; }; }',
    ].join("\n");

    this.context = vm.createContext(sandbox);
    vm.runInContext(vmPolyfills, this.context, { timeout: 1000 });
    vm.runInContext(script, this.context, { timeout: 10000 });
  }

  private evalJson<T>(expr: string): T {
    const wrapped = `(function(){ var r = ${expr}; return typeof r === 'string' ? r : JSON.stringify(r); })()`;
    const raw = vm.runInContext(wrapped, this.context, { timeout: 45000 }) as string;
    return JSON.parse(raw) as T;
  }

  hasFunction(name: string): boolean {
    try {
      return Boolean(
        vm.runInContext(`typeof ${name} === "function"`, this.context, { timeout: 200 })
      );
    } catch {
      return false;
    }
  }

  getHome(): HomeSection[] {
    const raw = this.evalJson<Array<{ title?: string; items?: Record<string, unknown>[] }>>(
      "getHome()"
    );
    if (!Array.isArray(raw)) return [];
    return raw.map((sec) => ({
      title: String(sec.title || "Featured"),
      items: Array.isArray(sec.items)
        ? sec.items.map((item) => normalizeCard(item, this.sourceId, this.baseUrl))
        : [],
    }));
  }

  browse(
    mediaType: MediaType,
    page: number,
    filter?: BrowseFilter | null
  ): PagedResult<MediaCard> {
    if (!this.hasFunction("browse")) {
      const home = this.getHome();
      const flat: MediaCard[] = [];
      for (let i = 0; i < home.length; i += 1) {
        for (let j = 0; j < home[i].items.length; j += 1) {
          flat.push(home[i].items[j]);
        }
      }
      return {
        items: flat.filter((c) => c.type === mediaType || flat.length <= 24),
        page: 1,
        hasNextPage: false,
      };
    }
    const tArg = JSON.stringify(mediaType);
    const fArg = filter ? JSON.stringify(JSON.stringify(filter)) : "null";
    const raw = this.evalJson<{
      items?: Record<string, unknown>[];
      page?: number;
      hasNextPage?: boolean;
    }>(`browse(${tArg}, ${Number(page) || 1}, ${fArg})`);
    return {
      items: Array.isArray(raw.items)
        ? raw.items.map((item) => normalizeCard(item, this.sourceId, this.baseUrl))
        : [],
      page: Number(raw.page) || page,
      hasNextPage: Boolean(raw.hasNextPage),
    };
  }

  search(query: string, page: number): PagedResult<MediaCard> {
    const raw = this.evalJson<{
      items?: Record<string, unknown>[];
      page?: number;
      hasNextPage?: boolean;
    }>(`search(${JSON.stringify(query)}, ${Number(page) || 1})`);
    return {
      items: Array.isArray(raw.items)
        ? raw.items.map((item) => normalizeCard(item, this.sourceId, this.baseUrl))
        : [],
      page: Number(raw.page) || page,
      hasNextPage: Boolean(raw.hasNextPage),
    };
  }

  getDetails(id: string, mediaType: MediaType): MediaDetails {
    const raw = this.evalJson<Record<string, unknown>>(
      `getDetails(${JSON.stringify(id)}, ${JSON.stringify(mediaType)})`
    );
    const resolvedType = normalizeMediaType(raw.type, mediaType);
    const seasonsRaw = Array.isArray(raw.seasons)
      ? (raw.seasons as Array<Record<string, unknown>>)
      : [];
    const seasons = seasonsRaw.map((s, idx) => ({
      seasonNumber: typeof s.seasonNumber === "number" ? s.seasonNumber : idx + 1,
      name: String(s.name || `Season ${idx + 1}`),
      episodeCount: typeof s.episodeCount === "number" ? s.episodeCount : null,
      posterUrl: resolveMaybeRelativeUrl(s.posterUrl, this.baseUrl),
      episodes: Array.isArray(s.episodes)
        ? (s.episodes as Array<Record<string, unknown>>).map((ep, epIdx) => ({
            id: String(ep.id || ""),
            seasonNumber:
              typeof ep.seasonNumber === "number"
                ? ep.seasonNumber
                : typeof s.seasonNumber === "number"
                ? s.seasonNumber
                : idx + 1,
            episodeNumber:
              typeof ep.episodeNumber === "number" ? ep.episodeNumber : epIdx + 1,
            title: String(ep.title || `Episode ${epIdx + 1}`),
            overview: typeof ep.overview === "string" ? ep.overview : null,
            thumbnailUrl: resolveMaybeRelativeUrl(ep.thumbnailUrl, this.baseUrl),
            runtimeMinutes: typeof ep.runtimeMinutes === "number" ? ep.runtimeMinutes : null,
            isReleased: typeof ep.isReleased === "boolean" ? ep.isReleased : true,
          }))
        : [],
    }));

    return {
      id: String(raw.id || id),
      sourceId: String(raw.sourceId || this.sourceId),
      title: String(raw.title || ""),
      type: resolvedType,
      description: typeof raw.description === "string" ? raw.description : null,
      posterUrl: resolveMaybeRelativeUrl(raw.posterUrl, this.baseUrl),
      backdropUrl: resolveMaybeRelativeUrl(raw.backdropUrl, this.baseUrl),
      year: typeof raw.year === "number" ? raw.year : null,
      rating: typeof raw.rating === "number" ? raw.rating : null,
      genres: Array.isArray(raw.genres) ? raw.genres.map(String) : [],
      cast: Array.isArray(raw.cast) ? raw.cast.map(String) : [],
      runtimeMinutes: typeof raw.runtimeMinutes === "number" ? raw.runtimeMinutes : null,
      seasons,
      browserPlaybackUrl: resolveMaybeRelativeUrl(raw.browserPlaybackUrl, this.baseUrl),
      externalIds: (raw.externalIds as MediaDetails["externalIds"]) || null,
      altTitles: Array.isArray(raw.altTitles) ? raw.altTitles.map(String) : [],
    };
  }

  getEpisodes(id: string, season: number): Episode[] {
    if (!this.hasFunction("getEpisodes")) return [];
    const raw = this.evalJson<Array<Record<string, unknown>>>(
      `getEpisodes(${JSON.stringify(id)}, ${Number(season) || 1})`
    );
    if (!Array.isArray(raw)) return [];
    return raw.map((ep, idx) => ({
      id: String(ep.id || ""),
      seasonNumber: typeof ep.seasonNumber === "number" ? ep.seasonNumber : season,
      episodeNumber: typeof ep.episodeNumber === "number" ? ep.episodeNumber : idx + 1,
      title: String(ep.title || `Episode ${idx + 1}`),
      overview: typeof ep.overview === "string" ? ep.overview : null,
      thumbnailUrl: resolveMaybeRelativeUrl(ep.thumbnailUrl, this.baseUrl),
      runtimeMinutes: typeof ep.runtimeMinutes === "number" ? ep.runtimeMinutes : null,
      isReleased: typeof ep.isReleased === "boolean" ? ep.isReleased : true,
    }));
  }

  getStreams(
    id: string,
    mediaType: MediaType,
    season?: number | null,
    episode?: number | null
  ): StreamResult {
    const raw = this.evalJson<unknown>(
      `getStreams(${JSON.stringify(id)}, ${JSON.stringify(mediaType)}, ${
        season != null ? Number(season) : "null"
      }, ${episode != null ? Number(episode) : "null"})`
    );
    return normalizeStreamResult(raw, this.baseUrl);
  }
}

function safeParseHeaders(raw?: string): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    const keys = Object.keys(parsed || {});
    for (let i = 0; i < keys.length; i += 1) {
      out[keys[i]] = String(parsed[keys[i]]);
    }
    return out;
  } catch {
    return {};
  }
}

interface M3uEntry {
  id: string;
  title: string;
  group: string;
  logo?: string | null;
  url: string;
}

function parseM3uEntries(sourceId: string, content: string): M3uEntry[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const out: M3uEntry[] = [];
  let pendingTitle = "";
  let pendingGroup = "Channels";
  let pendingLogo: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.indexOf("#EXTINF:") === 0) {
      const logoMatch = /tvg-logo="([^"]*)"/i.exec(line);
      const groupMatch = /group-title="([^"]*)"/i.exec(line);
      const commaIdx = line.lastIndexOf(",");
      pendingTitle = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : `Channel ${out.length + 1}`;
      pendingGroup = groupMatch && groupMatch[1] ? groupMatch[1].trim() : "Channels";
      pendingLogo = logoMatch && logoMatch[1] ? logoMatch[1].trim() : null;
      continue;
    }
    if (line.charAt(0) === "#") continue;
    if (line.indexOf("http://") === 0 || line.indexOf("https://") === 0) {
      const idx = out.length + 1;
      out.push({
        id: `${sourceId}_item_${idx}`,
        title: pendingTitle || `Stream ${idx}`,
        group: pendingGroup,
        logo: pendingLogo,
        url: line,
      });
      pendingTitle = "";
      pendingLogo = null;
    }
    if (out.length >= 600) break;
  }
  return out;
}

function pluginExecutor() {
  const cache = new Map<string, { key: string; runner: JsPluginRunner }>();
  return ({ source, method, args }: PluginJob) => {
    const raw = source.rawConfig || "";
    if (!raw.trim()) throw new Error("Empty plugin configuration");
    const url = source.manifestUrl || source.baseUrl;
    const key = JSON.stringify([source.version, url, sha256Hex(raw)]);
    let entry = cache.get(source.id);
    if (!entry || entry.key !== key) {
      entry = { key, runner: new JsPluginRunner(raw, url, source.id) };
      if (cache.size >= 12) cache.delete(cache.keys().next().value!);
      cache.set(source.id, entry);
    }
    if (method === "presets") return entry.runner.browsePresets;
    return Reflect.apply(entry.runner[method], entry.runner, args);
  };
}

export function startPluginWorker() {
  const { parentPort } = require("worker_threads") as typeof import("worker_threads");
  const execute = pluginExecutor();
  parentPort!.on("message", ({ id, job }: { id: number; job: PluginJob }) => {
    try {
      parentPort!.postMessage({ id, value: execute(job) });
    } catch (err) {
      parentPort!.postMessage({ id, error: err instanceof Error ? err.message : "Plugin failed" });
    }
  });
}

export class SourceEngine {
  readonly plugins = new PluginPool();
  private readonly local = pluginExecutor();

  private async invoke<M extends Exclude<PluginJob["method"], "presets">>(
    source: InstalledSource, method: M, ...args: Parameters<JsPluginRunner[M]>
  ): Promise<ReturnType<JsPluginRunner[M]>> {
    const job = { source, method, args };
    return await this.plugins.run(job, () => this.local(job)) as ReturnType<JsPluginRunner[M]>;
  }

  constructor(private readonly storage: ServiceStorage) {}

  private parseRepoIndex(content: string, official = false): RepoIndexDto {
    let parsed: RepoIndexDto & { schemaVersion?: number };
    try {
      parsed = JSON.parse(content.trim());
    } catch {
      throw new Error("REPO_JSON");
    }
    if (!parsed || !Array.isArray(parsed.sources) ||
        (parsed.schemaVersion != null && ![1, 2].includes(parsed.schemaVersion))) {
      throw new Error("REPO_SCHEMA");
    }
    const ids = new Set<string>();
    for (const entry of parsed.sources) {
      if (!entry || typeof entry !== "object" ||
          [entry.id, entry.name, entry.version, entry.manifestUrl, entry.url, entry.scriptUrl,
           entry.minAppVersion, entry.sha256].some(v => v != null && typeof v !== "string") ||
          (entry.sha256 != null && !/^[a-f0-9]{64}$/i.test(entry.sha256)) ||
          (official && !entry.sha256)) throw new Error("REPO_SCHEMA");
      const id = this.resolveEntryId(entry);
      if (!id || ids.has(id)) throw new Error("REPO_SCHEMA");
      ids.add(id);
      repositoryUrl(entry.manifestUrl || entry.scriptUrl || entry.url || "");
    }
    return parsed;
  }

  private resolveEntryId(entry: RepoEntryDto): string | null {
    if (entry.id && entry.id.trim()) return entry.id.trim();
    const url = (entry.manifestUrl || entry.scriptUrl || entry.url || "").trim();
    if (!url) return null;
    return deriveStem(url, "");
  }

  private buildRepositoryView(
    repository: SourceRepository,
    cachedIndexJson?: string | null
  ): SourceRepositoryView {
    const installed = this.storage.getAllSources();
    const installedMap = new Map<string, InstalledSource>();
    for (let i = 0; i < installed.length; i += 1) {
      installedMap.set(installed[i].id, installed[i]);
    }
    const sources: RepoCatalogSource[] = [];
    let updateCount = 0;

    if (cachedIndexJson) {
      try {
        const dto = this.parseRepoIndex(cachedIndexJson);
        for (let i = 0; i < dto.sources.length; i += 1) {
          const entry = dto.sources[i];
          const id = this.resolveEntryId(entry);
          const manifestUrl = (entry.manifestUrl || entry.scriptUrl || entry.url || "").trim();
          if (!id || !manifestUrl) continue;
          const version = (entry.version || "1.0.0").trim() || "1.0.0";
          const name = (entry.name || id).trim() || id;
          const driverType = parseDriverType(entry.driverType, manifestUrl);
          const inst = installedMap.get(id);

          let installState: RepoSourceInstallState = "notInstalled";
          let installedVersion: string | null = null;
          let enabled: boolean | null = null;
          if (inst) {
            installedVersion = inst.version;
            enabled = inst.enabled;
            if (compareSemver(version, inst.version) > 0) {
              installState = "updateAvailable";
              updateCount += 1;
            } else {
              installState = "installed";
            }
          }

          sources.push({
            id,
            name,
            description: entry.description || null,
            version,
            driverType,
            manifestUrl,
            iconUrl: entry.iconUrl || null,
            supportedTypes: normalizeTypes(entry.supportedTypes),
            languages:
              Array.isArray(entry.languages) && entry.languages.length > 0
                ? entry.languages
                : ["en"],
            status: entry.status || null,
            playbackMode: entry.playbackMode || null,
            minAppVersion: entry.minAppVersion || null,
            sha256: entry.sha256 || null,
            installState,
            installedVersion,
            enabled,
          });
        }
      } catch {
        // Leave partial view
      }
    }

    return {
      repository,
      sources,
      updateCount,
    };
  }

  async addSourceFromUrl(url: string): Promise<InstalledSource[]> {
    const parsedUrl = validateHttpUrl(url);
    const trimmed = parsedUrl.toString();
    const raw = await httpGetText(trimmed, {}, MAX_PLUGIN_BYTES);
    const now = Date.now();
    const pathLower = parsedUrl.pathname.toLowerCase();

    let source: InstalledSource;
    if (
      pathLower.slice(-4) === ".m3u" ||
      pathLower.slice(-5) === ".m3u8" ||
      raw.trim().indexOf("#EXTM3U") === 0
    ) {
      const id = deriveStem(trimmed, "m3u_playlist");
      source = {
        id,
        name: id,
        version: "1.0.0",
        baseUrl: trimmed,
        manifestUrl: trimmed,
        driverType: "M3U_PLAYLIST",
        enabled: true,
        isBuiltIn: false,
        supportedTypes: ["LIVE", "MOVIE"],
        languages: ["tr", "en"],
        rawConfig: raw,
        addedAt: now,
        repoUrl: null,
        sha256: sha256Hex(raw),
        status: null,
        playbackMode: null,
      };
    } else if (pathLower.slice(-5) === ".json") {
      const cfg = JSON.parse(raw) as {
        id?: string;
        name?: string;
        version?: string;
        baseUrl?: string;
        supportedTypes?: string[];
        languages?: string[];
        sources?: RepoEntryDto[];
      };
      if (Array.isArray(cfg.sources)) {
        throw new Error(
          "This URL is a source repository index. Add it under Repositories instead."
        );
      }
      const id = (cfg.id || "").trim() || deriveStem(trimmed, "json_source");
      source = {
        id,
        name: (cfg.name || "").trim() || id,
        version: (cfg.version || "").trim() || "1.0.0",
        baseUrl: (cfg.baseUrl || "").trim() || trimmed,
        manifestUrl: trimmed,
        driverType: "JSON_MANIFEST",
        enabled: true,
        isBuiltIn: false,
        supportedTypes: normalizeTypes(cfg.supportedTypes),
        languages: Array.isArray(cfg.languages) && cfg.languages.length > 0 ? cfg.languages : ["en"],
        rawConfig: raw,
        addedAt: now,
        repoUrl: null,
        sha256: sha256Hex(raw),
        status: null,
        playbackMode: null,
      };
    } else {
      const meta = extractJsManifest(raw, trimmed);
      source = {
        id: meta.id,
        name: meta.name,
        version: meta.version,
        baseUrl: meta.baseUrl,
        manifestUrl: trimmed,
        driverType: "JS_PLUGIN",
        enabled: true,
        isBuiltIn: false,
        supportedTypes: meta.supportedTypes,
        languages: meta.languages,
        rawConfig: raw,
        addedAt: now,
        repoUrl: null,
        sha256: sha256Hex(raw),
        status: null,
        playbackMode: null,
      };
    }

    this.storage.upsertSource(source);
    this.storage.savePreferences({ lastPastedSourceUrl: trimmed });
    return this.storage.getAllSources();
  }

  installSampleOpenCatalog(): InstalledSource[] {
    const sampleScript = [
      'var manifest = {',
      '  id: "open_cinema_demo",',
      '  name: "Open Cinema Showcase",',
      '  version: "1.0.0",',
      '  baseUrl: "https://test-streams.mux.dev",',
      '  supportedTypes: ["MOVIE", "TV"],',
      '  languages: ["en"]',
      '};',
      'var ITEMS = [',
      '  {',
      '    id: "bbb_hls",',
      '    sourceId: "open_cinema_demo",',
      '    title: "Big Buck Bunny (Adaptive HLS)",',
      '    type: "MOVIE",',
      '    year: 2008,',
      '    rating: 8.6,',
      '    subtitle: "Blender Foundation · Open Movie",',
      '    description: "An open-source animated short used to verify HLS adaptive streaming, D-pad scrubbing, and 1 GB TV RAM stability.",',
      '    streamUrl: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",',
      '    format: "HLS",',
      '    posterUrl: "https://peach.blender.org/wp-content/uploads/title_anouncement.jpg"',
      '  },',
      '  {',
      '    id: "tears_of_steel",',
      '    sourceId: "open_cinema_demo",',
      '    title: "Tears of Steel (4K Sci-Fi Short)",',
      '    type: "MOVIE",',
      '    year: 2012,',
      '    rating: 8.1,',
      '    subtitle: "Blender Studio · Open Sci-Fi",',
      '    description: "Open-license sci-fi short film streamed via adaptive HLS to validate playback pipeline and audio/video synchronization.",',
      '    streamUrl: "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8",',
      '    format: "HLS",',
      '    posterUrl: "https://mango.blender.org/wp-content/uploads/2013/05/01_thom_celia_bridge.jpg"',
      '  }',
      '];',
      'function getHome(){ return [{ title: "Open Cinema Verification", items: ITEMS }]; }',
      'function browse(){ return { items: ITEMS, page: 1, hasNextPage: false }; }',
      'function search(q){',
      '  var s = String(q || "").toLowerCase();',
      '  return { items: ITEMS.filter(function(x){ return x.title.toLowerCase().indexOf(s) >= 0; }), page: 1, hasNextPage: false };',
      '}',
      'function getDetails(id){',
      '  var m = ITEMS.filter(function(x){ return x.id === id; })[0] || ITEMS[0];',
      '  return { id: m.id, sourceId: m.sourceId, title: m.title, type: m.type, description: m.description, posterUrl: m.posterUrl, backdropUrl: m.posterUrl, year: m.year, rating: m.rating, genres: ["Open Movie", "Animation", "Sci-Fi"], cast: ["Blender Studio"], runtimeMinutes: 12, seasons: [] };',
      '}',
      'function getEpisodes(){ return []; }',
      'function getStreams(id){',
      '  var m = ITEMS.filter(function(x){ return x.id === id; })[0] || ITEMS[0];',
      '  return { streams: [{ url: m.streamUrl, quality: "1080p", format: m.format, serverName: "Open Stream CDN", headers: {} }], subtitles: [] };',
      '}',
    ].join("\n");

    this.storage.upsertSource({
      id: "open_cinema_demo",
      name: "Open Cinema Showcase",
      version: "1.0.0",
      baseUrl: "https://test-streams.mux.dev",
      manifestUrl: null,
      driverType: "JS_PLUGIN",
      enabled: true,
      isBuiltIn: false,
      supportedTypes: ["MOVIE", "TV"],
      languages: ["en"],
      rawConfig: sampleScript,
      addedAt: Date.now(),
      repoUrl: null,
      sha256: sha256Hex(sampleScript),
      status: "sample",
      playbackMode: "hls",
    });
    return this.storage.getAllSources();
  }

  // Make the first snapshot local. The UI refreshes this record in the background
  // and on reconnect, including placeholders left by older versions.
  prepareDefaultRepository(): void {
    if (this.storage.isDefaultRepoSeeded()) return;
    if (!this.storage.getRepositories().length) {
      this.storage.upsertRepository({
        url: OFFICIAL_REPO_URL, name: "AtrisStream-Sources", description: null,
        homepage: null, version: null, addedAt: Date.now(), lastSyncedAt: 0, lastError: null,
      }, null);
    }
    this.storage.setDefaultRepoSeeded(true);
  }

  getSourceRepositories(): SourceRepositoryView[] {
    const repos = this.storage.getRepositories();
    const out: SourceRepositoryView[] = [];
    for (let i = 0; i < repos.length; i += 1) {
      out.push(this.buildRepositoryView(repos[i].repository, repos[i].cachedIndexJson));
    }
    return out;
  }

  private pending = new Map<string, Promise<SourceRepositoryView>>();

  async addSourceRepository(url: string): Promise<SourceRepositoryView> {
    const key = repositoryUrl(url);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const request = this.fetchRepository(key).finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }

  private async fetchRepository(url: string): Promise<SourceRepositoryView> {
    const existing = this.storage.getRepositoryByUrl(url);
    const content = await download(url, MAX_REPO_BYTES);
    const dto = this.parseRepoIndex(content, url === OFFICIAL_REPO_URL);
    if (existing && !this.storage.getRepositoryByUrl(url)) throw new Error("REPO_REMOVED");
    const repo: SourceRepository = {
      url, name: dto.name?.trim() || existing?.repository.name || deriveStem(url, "Repository"),
      description: dto.description?.trim() || null, homepage: dto.homepage?.trim() || null,
      version: dto.version?.trim() || null, addedAt: existing?.repository.addedAt || Date.now(),
      lastSyncedAt: Date.now(), lastError: null,
    };
    const view = this.buildRepositoryView(repo, content);
    this.storage.upsertRepository(repo, content);
    return view;
  }

  async refreshSourceRepository(url: string): Promise<SourceRepositoryView> {
    try {
      if (!this.storage.getRepositoryByUrl(url)) throw new Error("REPO_REMOVED");
      return await this.addSourceRepository(url);
    } catch (err) {
      const existing = this.storage.getRepositoryByUrl(url);
      if (!existing || (err as Error).message === "STORAGE_UNAVAILABLE") throw err;
      const { repository, cachedIndexJson } = existing;
      const message = (err as Error).message;
      repository.lastError = /^REPO_[A-Z0-9_]+$/.test(message) ? message : "REPO_SCHEMA";
      this.storage.upsertRepository(repository, cachedIndexJson);
      return this.buildRepositoryView(repository, cachedIndexJson);
    }
  }

  async refreshAllSourceRepositories(): Promise<SourceRepositoryView[]> {
    const repos = this.storage.getRepositories();
    const out: SourceRepositoryView[] = [];
    for (let i = 0; i < repos.length; i += 3) {
      const batch = repos.slice(i, i + 3);
      out.push(...await Promise.all(batch.map(r => this.refreshSourceRepository(r.repository.url))));
    }
    return out;
  }

  async installSourceFromRepo(repoUrl: string, sourceId: string): Promise<InstalledSource> {
    const trimmed = validateHttpUrl(repoUrl).toString();
    const existing = this.storage.getRepositoryByUrl(trimmed);
    if (!existing || !existing.cachedIndexJson) {
      throw new Error("Repository index not cached");
    }
    const dto = this.parseRepoIndex(existing.cachedIndexJson, trimmed === OFFICIAL_REPO_URL);
    const entry = dto.sources.find((e) => this.resolveEntryId(e) === sourceId);
    if (!entry) {
      throw new Error(`Source '${sourceId}' not found in repository`);
    }
    const manifestUrl = (entry.manifestUrl || entry.scriptUrl || entry.url || "").trim();
    if (!manifestUrl) {
      throw new Error(`Source '${sourceId}' missing manifestUrl`);
    }
    if (entry.minAppVersion && compareSemver(APP_VERSION, entry.minAppVersion) < 0) {
      throw new Error("REPO_VERSION");
    }
    const raw = await download(manifestUrl, MAX_PLUGIN_BYTES);
    const actualSha = sha256Hex(raw);
    if (entry.sha256 && entry.sha256.trim().toLowerCase() !== actualSha.toLowerCase()) {
      throw new Error("REPO_INTEGRITY");
    }
    const driverType = parseDriverType(entry.driverType, manifestUrl);
    const meta = driverType === "JS_PLUGIN" ? extractJsManifest(raw, manifestUrl) : null;
    const prev = this.storage.getSourceById(sourceId);
    const source: InstalledSource = {
      id: sourceId,
      name: (entry.name || (meta ? meta.name : sourceId)).trim(),
      version: (entry.version || (meta ? meta.version : "1.0.0")).trim(),
      baseUrl: (meta ? meta.baseUrl : manifestUrl) || manifestUrl,
      manifestUrl,
      driverType,
      enabled: prev ? prev.enabled : true,
      isBuiltIn: false,
      supportedTypes: normalizeTypes(entry.supportedTypes || (meta ? meta.supportedTypes : undefined)),
      languages:
        Array.isArray(entry.languages) && entry.languages.length > 0
          ? entry.languages
          : meta
          ? meta.languages
          : ["en"],
      rawConfig: raw,
      addedAt: Date.now(),
      repoUrl: trimmed,
      sha256: actualSha,
      status: entry.status || null,
      playbackMode: entry.playbackMode || null,
    };
    this.storage.upsertSource(source);
    return source;
  }

  async updateAllSourcesFromRepo(repoUrl: string): Promise<InstalledSource[]> {
    const view = await this.refreshSourceRepository(repoUrl);
    const updated: InstalledSource[] = [];
    for (let i = 0; i < view.sources.length; i += 1) {
      if (view.sources[i].installState === "updateAvailable") {
        updated.push(await this.installSourceFromRepo(repoUrl, view.sources[i].id));
      }
    }
    return updated;
  }

  async testSource(sourceId: string): Promise<SourceHealthResult> {
    const start = Date.now();
    try {
      const sections = await this.getHome(sourceId);
      let count = 0;
      for (let i = 0; i < sections.length; i += 1) {
        count += Array.isArray(sections[i].items) ? sections[i].items.length : 0;
      }
      return {
        ok: true,
        latencyMs: Date.now() - start,
        itemCount: count,
        error: null,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        itemCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getHome(sourceId?: string | null): Promise<HomeSection[]> {
    const target = sourceId
      ? this.storage.getSourceById(sourceId)
      : this.storage.getEnabledSources()[0];
    if (!target) return [];

    if (target.driverType === "M3U_PLAYLIST") {
      const entries = parseM3uEntries(target.id, target.rawConfig || "");
      const byGroup = new Map<string, MediaCard[]>();
      for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        const list = byGroup.get(e.group) || [];
        list.push({
          id: e.id,
          sourceId: target.id,
          title: e.title,
          posterUrl: e.logo || null,
          type: "LIVE",
          subtitle: e.group,
        });
        byGroup.set(e.group, list);
      }
      const sections: HomeSection[] = [];
      byGroup.forEach((items, title) => {
        sections.push({ title, items: items.slice(0, 40) });
      });
      return sections.slice(0, 12);
    }

    if (target.driverType === "JS_PLUGIN") {
      return this.invoke(target, "getHome");
    }

    return [];
  }

  async getBrowsePresets(sourceId: string, mediaType: MediaType): Promise<BrowsePreset[]> {
    const target = this.storage.getSourceById(sourceId);
    if (!target || target.driverType !== "JS_PLUGIN") return [];
    const job: PluginJob = { source: target, method: "presets", args: [] };
    const presets = await this.plugins.run(job, () => this.local(job)) as BrowsePreset[];
    return presets.filter(
      (p) => !p.mediaTypes || p.mediaTypes.length === 0 || p.mediaTypes.indexOf(mediaType) >= 0
    );
  }

  async browseMedia(
    sourceId: string,
    mediaType: MediaType,
    page: number,
    filter?: BrowseFilter | null
  ): Promise<PagedResult<MediaCard>> {
    const target = this.storage.getSourceById(sourceId);
    if (!target) {
      throw new Error(`Source not found: ${sourceId}`);
    }
    if (target.driverType === "M3U_PLAYLIST") {
      const entries = parseM3uEntries(target.id, target.rawConfig || "");
      const pageSize = 40;
      const startIdx = Math.max(0, (page - 1) * pageSize);
      const slice = entries.slice(startIdx, startIdx + pageSize);
      return {
        items: slice.map((e) => ({
          id: e.id,
          sourceId: target.id,
          title: e.title,
          posterUrl: e.logo || null,
          type: "LIVE",
          subtitle: e.group,
        })),
        page,
        hasNextPage: startIdx + pageSize < entries.length,
      };
    }
    if (target.driverType === "JS_PLUGIN") {
      return this.invoke(target, "browse", mediaType, page, filter);
    }
    return { items: [], page, hasNextPage: false };
  }

  async searchMedia(
    query: string,
    page: number,
    sourceId?: string | null
  ): Promise<SourceSearchResult[]> {
    const targets = sourceId
      ? this.storage.getAllSources().filter((s) => s.id === sourceId)
      : this.storage.getEnabledSources();
    const qLower = (query || "").trim().toLowerCase();
    const results = await Promise.all(targets.map(async (src): Promise<SourceSearchResult | null> => {
      try {
        if (src.driverType === "M3U_PLAYLIST") {
          const entries = parseM3uEntries(src.id, src.rawConfig || "").filter(
            (e) =>
              e.title.toLowerCase().indexOf(qLower) >= 0 ||
              e.group.toLowerCase().indexOf(qLower) >= 0
          );
          return {
            sourceId: src.id,
            sourceName: src.name,
            result: {
              items: entries.slice(0, 40).map((e) => ({
                id: e.id,
                sourceId: src.id,
                title: e.title,
                posterUrl: e.logo || null,
                type: "LIVE",
                subtitle: e.group,
              })),
              page,
              hasNextPage: false,
            },
          };
        } else if (src.driverType === "JS_PLUGIN") {
          const res = await this.invoke(src, "search", query, page);
          return {
            sourceId: src.id,
            sourceName: src.name,
            result: res,
          };
        }
      } catch {
        // Skip failing individual source
      }
      return null;
    }));
    return results.filter((item): item is SourceSearchResult => item !== null);
  }

  async getDetails(
    sourceId: string,
    mediaId: string,
    mediaType: MediaType
  ): Promise<MediaDetails> {
    const src = this.storage.getSourceById(sourceId);
    if (!src) throw new Error(`Source not found: ${sourceId}`);
    if (src.driverType === "M3U_PLAYLIST") {
      const entry = parseM3uEntries(src.id, src.rawConfig || "").find((e) => e.id === mediaId);
      if (!entry) throw new Error(`Stream item not found: ${mediaId}`);
      return {
        id: entry.id,
        sourceId: src.id,
        title: entry.title,
        type: "LIVE",
        description: `${entry.group} · M3U Stream`,
        posterUrl: entry.logo || null,
        backdropUrl: entry.logo || null,
        genres: [entry.group],
        cast: [],
        seasons: [],
      };
    }
    if (src.driverType === "JS_PLUGIN") {
      const details = await this.invoke(src, "getDetails", mediaId, mediaType);
      // Fallback Season 1 when an episodic show returns no inline seasons (matching desktop ff14268)
      if (
        (details.type === "TV" || details.type === "ANIME") &&
        details.seasons.length === 0
      ) {
        try {
          const eps = await this.invoke(src, "getEpisodes", details.id, 1);
          if (eps.length > 0) {
            details.seasons = [
              {
                seasonNumber: 1,
                name: "1. Sezon",
                episodeCount: eps.length,
                episodes: eps,
              },
            ];
          }
        } catch {
          // Ignore optional getEpisodes failure
        }
      }
      return details;
    }
    throw new Error(`Unsupported source driver: ${src.driverType}`);
  }

  async getEpisodes(sourceId: string, mediaId: string, season: number): Promise<Episode[]> {
    const src = this.storage.getSourceById(sourceId);
    if (!src) throw new Error(`Source not found: ${sourceId}`);
    if (src.driverType === "JS_PLUGIN") {
      return this.invoke(src, "getEpisodes", mediaId, season);
    }
    return [];
  }

  async getStreams(
    sourceId: string,
    mediaId: string,
    mediaType: MediaType,
    season?: number | null,
    episode?: number | null
  ): Promise<StreamResult> {
    const src = this.storage.getSourceById(sourceId);
    if (!src) throw new Error(`Source not found: ${sourceId}`);
    if (src.driverType === "M3U_PLAYLIST") {
      const entry = parseM3uEntries(src.id, src.rawConfig || "").find((e) => e.id === mediaId);
      if (!entry) throw new Error(`Stream item not found: ${mediaId}`);
      return {
        streams: [
          {
            url: entry.url,
            quality: "Auto",
            format: inferStreamFormat(entry.url),
            serverName: entry.group,
            headers: {},
          },
        ],
        subtitles: [],
      };
    }
    if (src.driverType === "JS_PLUGIN") {
      return this.invoke(src, "getStreams", mediaId, mediaType, season, episode);
    }
    return { streams: [], subtitles: [] };
  }

  async searchSourceSwitchCandidates(params: {
    currentSourceId: string;
    mediaType: MediaType;
    title: string;
    targetSourceId?: string | null;
  }): Promise<SourceSwitchCandidate[]> {
    const enabled = this.storage.getEnabledSources();
    const explicit = (params.targetSourceId || "").trim();
    const targets = enabled.filter((s) => {
      if (explicit) return s.id === explicit;
      if (s.id === params.currentSourceId) return false;
      return s.supportedTypes.length === 0 || s.supportedTypes.indexOf(params.mediaType) >= 0;
    });

    const normQuery = (params.title || "").trim().toLowerCase();
    const candidates: SourceSwitchCandidate[] = [];
    for (let i = 0; i < targets.length; i += 1) {
      const src = targets[i];
      try {
        const resList = await this.searchMedia(params.title, 1, src.id);
        const paged = resList[0]?.result;
        if (!paged || !paged.items) continue;
        for (let j = 0; j < Math.min(paged.items.length, 6); j += 1) {
          const card = paged.items[j];
          const ct = card.title.toLowerCase();
          const score =
            ct === normQuery
              ? 100
              : ct.indexOf(normQuery) >= 0 || normQuery.indexOf(ct) >= 0
              ? 75
              : 40;
          candidates.push({
            card: { ...card, sourceId: card.sourceId || src.id },
            sourceName: src.name,
            matchScore: score,
            isExactIdMatch: false,
          });
        }
      } catch {
        // Skip failing individual source
      }
    }
    candidates.sort((a, b) => b.matchScore - a.matchScore);
    return candidates;
  }

  async refreshWatchlistEpisodes(): Promise<import("./types").WatchlistItem[]> {
    const prefs = this.storage.getPreferences();
    const list = this.storage.getWatchlist();
    if (!prefs.trackSeriesNewEpisodes) return list;

    let scheduleItems: import("./types").AnimeScheduleItem[] = [];
    if (list.some((item) => item.type === "ANIME")) {
      try {
        const schedule = await fetchWeeklyAnimeSchedule(this.storage);
        scheduleItems = schedule.items.filter(entry => (entry.nextAiringAt ?? 0) > Date.now());
      } catch {
        scheduleItems = [];
      }
    }

    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (item.type !== "TV" && item.type !== "ANIME") continue;

      if (item.type === "ANIME" && scheduleItems.length > 0) {
        const matched = findScheduleMatchForWatchlistItem(item, scheduleItems);
        if (matched) {
          item.nextAiringEpisode = matched.nextAiringEpisode ?? item.nextAiringEpisode ?? null;
          item.nextAiringAt = matched.nextAiringAt ?? item.nextAiringAt ?? null;
          if (!item.externalIds) {
            item.externalIds = matched.externalIds;
          }
        }
      }

      if (item.sourceId === "anilist") {
        item.lastCheckedAt = Date.now();
        this.storage.upsertWatchlistItem(item);
        continue;
      }

      try {
        const details = await this.getDetails(item.sourceId, item.mediaId, item.type);
        let maxEp = 0;
        let maxSeason = item.lastWatchedSeason || 1;
        for (let s = 0; s < details.seasons.length; s += 1) {
          const season = details.seasons[s];
          const eps = season.episodes || [];
          for (let e = 0; e < eps.length; e += 1) {
            if (season.seasonNumber > maxSeason) maxSeason = season.seasonNumber;
            if (eps[e].episodeNumber > maxEp) maxEp = eps[e].episodeNumber;
          }
          if (eps.length === 0 && season.episodeCount && season.episodeCount > maxEp) {
            maxEp = season.episodeCount;
          }
        }
        const known = item.lastWatchedEpisode || item.knownEpisodeCount || 0;
        if (maxEp > known && known > 0) {
          item.latestAvailableSeason = maxSeason;
          item.latestAvailableEpisode = maxEp;
          item.unwatchedAheadCount = maxEp - known;
          item.hasNewEpisode = true;
        }
        item.lastCheckedAt = Date.now();
        this.storage.upsertWatchlistItem(item);
      } catch {
        // Keep cached item
      }
    }
    return this.storage.getWatchlist();
  }
}
