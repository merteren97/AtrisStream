import { startPluginWorker } from "./sourceEngine";
import { Manager, sessionActivity } from "./activity";
import * as http from "http";
import { executeHttpWorkerFromStdin, runHttpWorkerThread } from "./httpClient";
import { ServiceRuntime } from "./rpcRouter";

const RPC_METHODS = [
  "ping",
  "getLibrarySnapshot",
  "getHomeHistory",
  "setSessionActivity",
  "getSources",
  "addSourceFromUrl",
  "installSampleOpenCatalog",
  "setSourceEnabled",
  "removeSource",
  "testSource",
  "getSourceRepositories",
  "addSourceRepository",
  "refreshSourceRepository",
  "refreshAllSourceRepositories",
  "removeSourceRepository",
  "installSourceFromRepo",
  "updateAllSourcesFromRepo",
  "getHome",
  "getBrowsePresets",
  "browseMedia",
  "searchMedia",
  "getDetails",
  "getEpisodes",
  "getStreams",
  "searchSourceSwitchCandidates",
  "switchMediaSource",
  "getMediaSourceLinks",
  "getSeasonalAnime",
  "getWeeklyAnimeSchedule",
  "getContinueWatching",
  "getLatestProgress",
  "getAllProgress",
  "saveWatchProgress",
  "markWatchProgressCompleted",
  "setEpisodeCompleted",
  "deleteWatchProgress",
  "removeFromContinueWatching",
  "getWatchlist",
  "isSavedToWatchlist",
  "toggleWatchlist",
  "refreshWatchlistEpisodes",
  "getPreferences",
  "savePreferences",
  "proxyEnsureAlive",
  "registerProxyStream",
  "registerProxySubtitle",
  "registerInlineSubtitle",
  "searchExternalSubtitles",
  "getSyncServerInfo",
  "regenerateSyncPin",
  "getPairedDevices",
  "pairDevice",
  "removePairedDevice",
  "syncWithDevice",
  "syncAllPairedDevices",
  "getCloudSyncStatus",
  "cloudStartDeviceLogin",
  "cloudPollDeviceLogin",
  "cloudSignIn",
  "cloudSignOut",
  "cloudSyncNow",
];

function startHttpRpcServer(runtime: ServiceRuntime, port: number): Promise<http.Server> {
  const srv = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const pathName = (req.url || "/").split("?")[0];
    if (pathName.indexOf("/rpc/") !== 0) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ returnValue: false, errorText: "Not found" }));
      return;
    }

    const method = pathName.slice("/rpc/".length);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= 2 * 1024 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      if (size > 2 * 1024 * 1024) {
        res.writeHead(413);
        res.end();
        return;
      }
      let params: Record<string, unknown> = {};
      const bodyStr = Buffer.concat(chunks).toString("utf8").trim();
      if (bodyStr) {
        try {
          params = JSON.parse(bodyStr) as Record<string, unknown>;
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ returnValue: false, errorText: "Invalid JSON body" }));
          return;
        }
      }

      runtime
        .dispatch(method, params)
        .then((result) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ returnValue: true, result }));
        })
        .catch((err) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              returnValue: false,
              errorText: err instanceof Error ? err.message : String(err),
            })
          );
        });
    });
  });

  return new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(port, "127.0.0.1", () => resolve(srv));
  });
}

function registerLunaService(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Service = require("webos-service") as new (id: string) => {
      activityManager?: Manager;
      register: (
        name: string,
        handler: (message: {
          payload?: Record<string, unknown>;
          respond: (res: Record<string, unknown>) => void;
        }) => void
      ) => void;
    };

    const service = new Service("com.atrishub.atrisstream.webos.service");
    const activity = sessionActivity(service.activityManager);
    let runtime: ServiceRuntime | undefined;

    for (let i = 0; i < RPC_METHODS.length; i += 1) {
      const method = RPC_METHODS[i];
      service.register(method, (message) => {
        const handle = async () => {
          const params = message.payload ?? {};
          if (typeof params !== "object" || Array.isArray(params) ||
              Buffer.byteLength(JSON.stringify(params)) > 2 * 1024 * 1024) {
            throw new Error("INVALID_ARGUMENTS");
          }
          if (!runtime) {
            try {
              runtime = new ServiceRuntime();
            } catch {
              throw new Error("STORAGE_UNAVAILABLE");
            }
          }
          if (method === "setSessionActivity") {
            if (typeof params.enabled !== "boolean") throw new Error("INVALID_ARGUMENTS");
            activity(params.enabled);
          }
          return runtime.dispatch(method, params);
        };
        void handle().then(
          result => message.respond({ returnValue: true, result }),
          err => {
            const category = /^(STORAGE_UNAVAILABLE|INVALID_ARGUMENTS|REPO_[A-Z0-9_]+|LAN_UNAVAILABLE|LAN_PIN|LAN_TOKEN|LAN_INFO_FAILED|LAN_HTTP_[0-9]+|CLOUD_[A-Z0-9_]+)$/.test(err?.message)
              ? err.message : "RPC_FAILURE";
            console.error("[webOS]", method, category);
            message.respond({ returnValue: false, errorCode: -1,
              errorText: category === "RPC_FAILURE" ? method + ": RPC_FAILURE" : category });
          }
        ).catch(() => console.error("[webOS]", method, "RESPONSE_FAILED"));
      });
    }
  } catch {
    throw new Error("LUNA_REGISTRATION_FAILED");
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.indexOf("--http-worker") >= 0) {
    await executeHttpWorkerFromStdin();
    return;
  }

  const devPortIdx = args.indexOf("--dev-port");
  const devPort = devPortIdx >= 0 ? Number(args[devPortIdx + 1] || 8789) : 0;

  if (devPortIdx < 0) return registerLunaService();
  if (!Number.isInteger(devPort) || devPort < 1 || devPort > 65535) throw new Error("Invalid dev port");
  const runtime = new ServiceRuntime();

  const rpcPort = devPort || 8789;
  const syncPort = Number(process.env.ATRIS_WEBOS_SYNC_PORT || 8787);
  await runtime.initialize(syncPort);
  await startHttpRpcServer(runtime, rpcPort);
  console.log(
    `[atrisstream-webos-service] RPC http://127.0.0.1:${rpcPort} | Proxy http://127.0.0.1:${runtime.proxy.getPort()} | Sync :${runtime.lanSync.getServerInfo().port}`
  );
}

function workerMode(): string | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const wt = require("worker_threads") as {
      isMainThread?: boolean;
      workerData?: { mode?: string };
    };
    return wt.isMainThread ? undefined : wt.workerData?.mode;
  } catch {
    return undefined;
  }
}

const mode = workerMode();
if (mode === "atris-plugin") {
  startPluginWorker();
} else if (mode === "atris-http-worker") {
  runHttpWorkerThread();
} else {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
