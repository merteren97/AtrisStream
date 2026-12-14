import * as http from "http";
import { executeHttpWorkerFromStdin, runHttpWorkerThread } from "./httpClient";
import { ServiceRuntime } from "./rpcRouter";

const RPC_METHODS = [
  "ping",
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
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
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

function registerLunaService(runtime: ServiceRuntime): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Service = require("webos-service") as new (id: string) => {
      activityManager?: {
        create: (name: string, cb: (act: { complete?: () => void }) => void) => void;
      };
      register: (
        name: string,
        handler: (message: {
          payload?: Record<string, unknown>;
          respond: (res: Record<string, unknown>) => void;
        }) => void
      ) => void;
    };

    const service = new Service("com.atrishub.atrisstream.webos.service");
    const initPromise = runtime.initialize(8787);

    for (let i = 0; i < RPC_METHODS.length; i += 1) {
      const method = RPC_METHODS[i];
      service.register(method, (message) => {
        initPromise
          .then(() => runtime.dispatch(method, message.payload || {}))
          .then((result) => {
            message.respond({ returnValue: true, result });
          })
          .catch((err) => {
            message.respond({
              returnValue: false,
              errorText: err instanceof Error ? err.message : String(err),
            });
          });
      });
    }
    return true;
  } catch {
    return false;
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

  const runtime = new ServiceRuntime();
  if (!devPort && registerLunaService(runtime)) {
    return;
  }

  const rpcPort = devPort || 8789;
  const syncPort = Number(process.env.ATRIS_WEBOS_SYNC_PORT || 8787);
  await runtime.initialize(syncPort);
  await startHttpRpcServer(runtime, rpcPort);
  console.log(
    `[atrisstream-webos-service] RPC http://127.0.0.1:${rpcPort} | Proxy http://127.0.0.1:${runtime.proxy.getPort()} | Sync :${runtime.lanSync.getServerInfo().port}`
  );
}

function isHttpWorkerThread(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const wt = require("worker_threads") as {
      isMainThread?: boolean;
      workerData?: { mode?: string };
    };
    return Boolean(!wt.isMainThread && wt.workerData && wt.workerData.mode === "atris-http-worker");
  } catch {
    return false;
  }
}

if (isHttpWorkerThread()) {
  runHttpWorkerThread();
} else {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
