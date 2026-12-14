import * as http from "http";
import * as os from "os";
import { httpRequestRaw } from "./httpClient";
import { ServiceStorage } from "./storage";
import {
  CanonicalMedia,
  DeviceSyncOutcome,
  LocalSyncServerInfo,
  MediaSourceLink,
  PairedDevice,
  SyncPayload,
  SyncSummary,
} from "./types";

import { APP_VERSION } from "./version";

function listLocalIpv4Addresses(): string[] {
  let ifaces: ReturnType<typeof os.networkInterfaces>;
  try {
    ifaces = os.networkInterfaces();
  } catch {
    // Sandboxed runtimes can bind a socket without enumerating interfaces.
    return [];
  }
  const out: string[] = [];
  const names = Object.keys(ifaces);
  for (let i = 0; i < names.length; i += 1) {
    const entries = ifaces[names[i]] || [];
    for (let j = 0; j < entries.length; j += 1) {
      const info = entries[j];
      if (!info.internal && info.family === "IPv4") {
        out.push(info.address);
      }
    }
  }
  return out;
}

function coerceCanonicalMedia(raw: Record<string, unknown>): CanonicalMedia {
  const ext = (raw.externalIds && typeof raw.externalIds === "object"
    ? raw.externalIds
    : {}) as Record<string, unknown>;
  return {
    canonicalId: String(raw.canonicalId || ""),
    mediaType: (String(raw.mediaType || raw.type || "MOVIE").toUpperCase() as CanonicalMedia["mediaType"]),
    primaryTitle: String(raw.primaryTitle || raw.title || ""),
    posterUrl: typeof raw.posterUrl === "string" ? raw.posterUrl : null,
    year: typeof raw.year === "number" ? raw.year : null,
    anilistId:
      typeof raw.anilistId === "number"
        ? raw.anilistId
        : typeof ext.anilistId === "number"
        ? ext.anilistId
        : null,
    malId:
      typeof raw.malId === "number"
        ? raw.malId
        : typeof ext.malId === "number"
        ? ext.malId
        : null,
    tmdbId:
      typeof raw.tmdbId === "number"
        ? raw.tmdbId
        : typeof ext.tmdbId === "number"
        ? ext.tmdbId
        : null,
    imdbId:
      typeof raw.imdbId === "string"
        ? raw.imdbId
        : typeof ext.imdbId === "string"
        ? ext.imdbId
        : null,
    livechartId:
      typeof raw.livechartId === "number"
        ? raw.livechartId
        : typeof ext.livechartId === "number"
        ? ext.livechartId
        : null,
    preferredSourceId: typeof raw.preferredSourceId === "string" ? raw.preferredSourceId : null,
    preferredMediaId: typeof raw.preferredMediaId === "string" ? raw.preferredMediaId : null,
    updatedAt:
      typeof raw.updatedAt === "number"
        ? raw.updatedAt
        : typeof raw.createdAt === "number"
        ? raw.createdAt
        : 0,
  };
}

function coerceMediaSourceLink(raw: Record<string, unknown>): MediaSourceLink {
  return {
    sourceId: String(raw.sourceId || ""),
    mediaId: String(raw.mediaId || ""),
    canonicalId: String(raw.canonicalId || ""),
    mediaType: (String(raw.mediaType || raw.type || "MOVIE").toUpperCase() as MediaSourceLink["mediaType"]),
    sourceTitle:
      typeof raw.sourceTitle === "string"
        ? raw.sourceTitle
        : typeof raw.title === "string"
        ? raw.title
        : null,
    matchKind: typeof raw.matchKind === "string" ? raw.matchKind : "manual",
    episodeOffset: typeof raw.episodeOffset === "number" ? raw.episodeOffset : 0,
    linkedAt: typeof raw.linkedAt === "number" ? raw.linkedAt : 0,
  };
}

function parseSyncPayload(raw: Record<string, unknown>): SyncPayload {
  const canonicalRaw = Array.isArray(raw.canonicalMedia) ? raw.canonicalMedia : [];
  const linkRaw = Array.isArray(raw.mediaSourceLinks) ? raw.mediaSourceLinks : [];
  return {
    sources: Array.isArray(raw.sources) ? (raw.sources as SyncPayload["sources"]) : [],
    watchProgress: Array.isArray(raw.watchProgress)
      ? (raw.watchProgress as SyncPayload["watchProgress"])
      : [],
    watchlist: Array.isArray(raw.watchlist) ? (raw.watchlist as SyncPayload["watchlist"]) : [],
    repositories: Array.isArray(raw.repositories)
      ? (raw.repositories as SyncPayload["repositories"])
      : [],
    canonicalMedia: canonicalRaw.map((item) =>
      coerceCanonicalMedia((item || {}) as Record<string, unknown>)
    ),
    mediaSourceLinks: linkRaw.map((item) =>
      coerceMediaSourceLink((item || {}) as Record<string, unknown>)
    ),
  };
}

// Negotiate with a read-only probe. Never resend a PIN or token on a redirect.
async function probePeer(base: string) {
  for (const prefix of ["/api/v1", "/api"]) {
    const response = await httpRequestRaw(base + prefix + "/info", {
      timeoutMs: 5000, maxRedirects: 0, maxBytes: 65536,
    });
    if (response.status === 404 && prefix === "/api/v1") continue;
    if (response.status !== 200) throw new Error("LAN_INFO_FAILED");
    const info = JSON.parse(response.buffer.toString("utf8"));
    if (!info || (!info.deviceName && info.app !== "AtrisStream")) throw new Error("LAN_INFO_FAILED");
    return { endpoint: base + prefix, info };
  }
  throw new Error("LAN_INFO_FAILED");
}

async function peerPost(url: string, payload: unknown, syncToken?: string) {
  const response = await httpRequestRaw(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload), syncToken, maxRedirects: 0, maxBytes: 8 * 1024 * 1024,
  });
  if (response.status === 401) throw new Error(syncToken ? "LAN_TOKEN" : "LAN_PIN");
  if (response.status !== 200) throw new Error("LAN_HTTP_" + response.status);
  return JSON.parse(response.buffer.toString("utf8"));
}

export class LanSyncManager {
  private server: http.Server | null = null;
  private port = 0;

  constructor(private readonly storage: ServiceStorage) {}

  async startServer(preferredPort = 8787): Promise<LocalSyncServerInfo> {
    if (!this.server) {
      this.server = http.createServer((req, res) => {
        this.handleHttp(req, res).catch(() => {
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "application/json" });
          }
          res.end(
            JSON.stringify({
              error: "LAN_REQUEST_FAILED",
            })
          );
        });
      });

      const listenPort = (p: number): Promise<number> =>
        new Promise((resolve, reject) => {
          const srv = this.server!;
          const onErr = (e: Error) => reject(e);
          srv.once("error", onErr);
          srv.listen(p, "0.0.0.0", () => {
            srv.removeListener("error", onErr);
            const addr = srv.address();
            resolve(addr && typeof addr === "object" ? addr.port : p);
          });
        });

      try {
        this.port = await listenPort(preferredPort);
      } catch {
        try {
          this.port = await listenPort(0);
        } catch (err) {
          this.server = null;
          throw err;
        }
      }
    }
    return this.getServerInfo();
  }

  async stopServer(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve());
    });
    this.server = null;
    this.port = 0;
  }

  getServerInfo(): LocalSyncServerInfo {
    const hosts = listLocalIpv4Addresses();
    return {
      running: Boolean(this.server && this.port > 0),
      deviceName: os.hostname() || "AtrisStream webOS TV",
      host: hosts[0] || "127.0.0.1",
      hosts,
      port: this.port || 8787,
      pin: this.storage.getSyncPin(),
      version: APP_VERSION,
    };
  }

  regeneratePin(): LocalSyncServerInfo {
    this.storage.regenerateSyncPin();
    return this.getServerInfo();
  }

  private buildLocalPayload(): SyncPayload {
    return {
      sources: this.storage.getAllSources(),
      watchProgress: this.storage.getAllWatchProgress(),
      watchlist: this.storage.getWatchlist(),
      repositories: this.storage.getRepositories().map((r) => r.repository),
      canonicalMedia: this.storage.getCanonicalMedia(),
      mediaSourceLinks: this.storage.getMediaSourceLinks().map(link => ({ ...link, sourceTitle: link.sourceTitle ?? "" })),
    };
  }

  async pairWithDevice(
    host: string,
    port: number,
    pin: string
  ): Promise<PairedDevice> {
    const base = `http://${host.trim()}:${port}`;
    const { endpoint, info } = await probePeer(base);
    const pairResp = await peerPost(endpoint + "/pair", {
      pin: pin.trim(), deviceName: os.hostname() || "AtrisStream webOS TV",
    });
    if (typeof pairResp.token !== "string" || !pairResp.token) throw new Error("LAN_TOKEN");
    const device: PairedDevice = {
      id: `${host.trim()}:${port}`,
      name: pairResp.deviceName || info.deviceName || host.trim(),
      host: host.trim(),
      port,
      token: pairResp.token,
      lastSyncedAt: null,
      platform: info.platform || null,
    };
    this.storage.upsertPairedDevice(device);
    return device;
  }

  async syncWithDevice(deviceId: string): Promise<SyncSummary> {
    const dev = this.storage.getPairedDevices().find((d) => d.id === deviceId);
    if (!dev) {
      throw new Error(`Paired device not found: ${deviceId}`);
    }
    const base = `http://${dev.host}:${dev.port}`;
    const { endpoint } = await probePeer(base);
    const parsed = parseSyncPayload(await peerPost(endpoint + "/sync", this.buildLocalPayload(), dev.token));
    const summary = this.storage.mergeIncomingSync({
      sources: parsed.sources,
      watchProgress: parsed.watchProgress,
      watchlist: parsed.watchlist,
      repositories: parsed.repositories || [],
      canonicalMedia: parsed.canonicalMedia || [],
      mediaSourceLinks: parsed.mediaSourceLinks || [],
    });
    this.storage.upsertPairedDevice({
      ...dev,
      lastSyncedAt: Date.now(),
    });
    return summary;
  }

  async syncAllPairedDevices(): Promise<DeviceSyncOutcome[]> {
    const devices = this.storage.getPairedDevices();
    const outcomes: DeviceSyncOutcome[] = [];
    for (let i = 0; i < devices.length; i += 1) {
      const d = devices[i];
      try {
        const summary = await this.syncWithDevice(d.id);
        outcomes.push({
          deviceId: d.id,
          deviceName: d.name,
          ok: true,
          summary,
          error: null,
        });
      } catch (err) {
        outcomes.push({
          deviceId: d.id,
          deviceName: d.name,
          ok: false,
          summary: null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return outcomes;
  }

  private async handleHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = (req.method || "GET").toUpperCase();
    const pathName = (req.url || "/").split("?")[0].replace(/^\/api\/v1\//, "/api/");

    if (method === "GET" && pathName === "/api/info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          app: "AtrisStream",
          version: APP_VERSION,
          deviceName: os.hostname() || "AtrisStream webOS TV",
          platform: "webos",
          port: this.port,
          protocol: 1,
          revision: "r2",
          pairRequired: true,
        })
      );
      return;
    }

    const bodyStr = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > 8 * 1024 * 1024) {
          reject(new Error("Payload too large"));
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });

    if (method === "POST" && pathName === "/api/pair") {
      const parsed = JSON.parse(bodyStr || "{}") as { pin?: string };
      if (typeof parsed?.pin !== "string" || parsed.pin.trim() !== this.storage.getSyncPin()) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid PIN" }));
        return;
      }
      const token = this.storage.issueSyncToken();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          token,
          platform: "webos",
          deviceName: os.hostname() || "AtrisStream webOS TV",
        })
      );
      return;
    }

    if (method === "POST" && pathName === "/api/sync") {
      const tokenHeader = req.headers["x-atris-token"];
      const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
      if (!this.storage.isAuthorizedSyncToken(token)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      let parsed: SyncPayload;
      try {
        parsed = parseSyncPayload(JSON.parse(bodyStr || "{}") as Record<string, unknown>);
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : "Invalid sync payload",
          })
        );
        return;
      }
      this.storage.mergeIncomingSync({
        sources: parsed.sources,
        watchProgress: parsed.watchProgress,
        watchlist: parsed.watchlist,
        repositories: parsed.repositories || [],
        canonicalMedia: parsed.canonicalMedia || [],
        mediaSourceLinks: parsed.mediaSourceLinks || [],
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(this.buildLocalPayload()));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  }
}
