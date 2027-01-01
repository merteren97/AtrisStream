"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// package.json
var require_package = __commonJS({
  "package.json"(exports2, module2) {
    module2.exports = {
      name: "atris-stream-webos",
      private: true,
      version: "0.3.5",
      type: "module",
      scripts: {
        "build:service": "esbuild service-src/index.ts --bundle --platform=node --target=node12 --format=cjs --outfile=services/com.atrishub.atrisstream.webos.service/index.js --external:webos-service",
        "dev:service": "npm run build:service && node services/com.atrishub.atrisstream.webos.service/index.js --dev-port 8789",
        "dev:ui": "vite --port 5174",
        dev: "node scripts/dev-runner.mjs",
        typecheck: "tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.service.json",
        "build:ui": "vite build",
        build: "npm run build:service && npm run typecheck && npm run build:ui && node scripts/prepare-dist.mjs",
        "test:service": "npm run build:service && node --test service-tests/*.test.mjs",
        "package:ipk": "npm run build && ares-package --no-minify dist services/com.atrishub.atrisstream.webos.service -o build"
      },
      dependencies: {
        "hls.js": "^1.5.20",
        "lucide-react": "^0.475.0",
        react: "^19.0.0",
        "react-dom": "^19.0.0",
        zustand: "^5.0.3"
      },
      devDependencies: {
        "@types/node": "^22.10.0",
        "@types/react": "^19.0.10",
        "@types/react-dom": "^19.0.4",
        "@vitejs/plugin-react": "^4.3.4",
        "@webos-tools/cli": "3.2.6",
        esbuild: "^0.25.0",
        typescript: "^5.7.3",
        vite: "^6.2.0"
      }
    };
  }
});

// service-src/animeMatch.ts
var SEASON_PATTERNS = [
  { re: /\b(\d+)(?:st|nd|rd|th)\s+season\b/i, key: (m) => `season:${m[1]}` },
  { re: /\bseason\s+(\d+)\b/i, key: (m) => `season:${m[1]}` },
  { re: /\bs(\d+)\b/i, key: (m) => `season:${m[1]}` },
  { re: /\bpart\s+(\d+)\b/i, key: (m) => `part:${m[1]}` },
  { re: /\bcour\s+(\d+)\b/i, key: (m) => `cour:${m[1]}` },
  { re: /\bfinal\s+season\b/i, key: () => "season:final" },
  { re: /\b(ii|iii|iv|v|vi)\b$/i, key: (m) => `roman:${m[1].toLowerCase()}` },
  { re: /(?:\s|:)([2-9])$/, key: (m) => `season:${m[1]}` }
];
var ROMAN_TO_NUM = {
  ii: "2",
  iii: "3",
  iv: "4",
  v: "5",
  vi: "6"
};
function normalizeAnimeTitle(raw) {
  return raw.toLowerCase().replace(/['’`":;,.!?()[\]{}\-–—/\\+~*]+/g, " ").replace(/\s+/g, " ").trim();
}
function extractSeasonMarker(raw) {
  let working = raw.trim();
  let seasonKey = null;
  for (let i = 0; i < SEASON_PATTERNS.length; i += 1) {
    const { re, key } = SEASON_PATTERNS[i];
    const match = working.match(re);
    if (match) {
      let resolved = key(match);
      if (resolved.startsWith("roman:")) {
        const roman = resolved.slice("roman:".length);
        resolved = `season:${ROMAN_TO_NUM[roman] || roman}`;
      }
      seasonKey = resolved;
      working = working.replace(re, " ").trim();
      break;
    }
  }
  return {
    baseTitle: normalizeAnimeTitle(working),
    seasonKey
  };
}
function getCandidateTitles(candidate) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const push = (val) => {
    if (!val) return;
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  push(candidate.title);
  push(candidate.englishTitle);
  push(candidate.romajiTitle);
  push(candidate.nativeTitle);
  if (Array.isArray(candidate.altTitles)) {
    for (let i = 0; i < candidate.altTitles.length; i += 1) {
      push(candidate.altTitles[i]);
    }
  }
  return out;
}
function hasExplicitIdConflict(ext, candidate) {
  if (!ext) return false;
  if (typeof ext.anilistId === "number" && ext.anilistId > 0 && ext.anilistId !== candidate.anilistId) {
    return true;
  }
  if (typeof ext.malId === "number" && ext.malId > 0 && typeof candidate.malId === "number" && candidate.malId > 0 && ext.malId !== candidate.malId) {
    return true;
  }
  return false;
}
function isExactAnimeIdMatch(watchlistItem, candidate) {
  if (watchlistItem.sourceId === "anilist" && watchlistItem.mediaId === `anilist:${candidate.anilistId}`) {
    return true;
  }
  const ext = watchlistItem.externalIds;
  if (!ext) return false;
  if (typeof ext.anilistId === "number" && ext.anilistId === candidate.anilistId) {
    return true;
  }
  if (typeof ext.malId === "number" && typeof candidate.malId === "number" && candidate.malId > 0 && ext.malId === candidate.malId) {
    return true;
  }
  return false;
}
function isConservativeAnimeMatch(watchlistItem, candidate) {
  if (watchlistItem.type !== "ANIME") return false;
  if (isExactAnimeIdMatch(watchlistItem, candidate)) return true;
  if (hasExplicitIdConflict(watchlistItem.externalIds, candidate)) return false;
  if (candidate.format === "MUSIC" || candidate.format === "PV") return false;
  if (typeof watchlistItem.year === "number" && watchlistItem.year > 0 && typeof candidate.seasonYear === "number" && candidate.seasonYear > 0 && Math.abs(watchlistItem.year - candidate.seasonYear) > 1) {
    return false;
  }
  const wlParsed = extractSeasonMarker(watchlistItem.title);
  if (!wlParsed.baseTitle) return false;
  const titles = getCandidateTitles(candidate);
  for (let i = 0; i < titles.length; i += 1) {
    const candParsed = extractSeasonMarker(titles[i]);
    if (!candParsed.baseTitle) continue;
    if (wlParsed.baseTitle !== candParsed.baseTitle) continue;
    if (wlParsed.seasonKey !== candParsed.seasonKey) continue;
    return true;
  }
  return false;
}
function findWatchlistMatchForScheduleItem(watchlist, candidate) {
  let exactVirtual;
  for (let i = 0; i < watchlist.length; i += 1) {
    const w = watchlist[i];
    if (w.type !== "ANIME") continue;
    if (isExactAnimeIdMatch(w, candidate)) {
      if (w.sourceId !== "anilist") return w;
      if (!exactVirtual) exactVirtual = w;
    }
  }
  const providerMatches = [];
  const virtualMatches = [];
  for (let i = 0; i < watchlist.length; i += 1) {
    const w = watchlist[i];
    if (isConservativeAnimeMatch(w, candidate)) {
      if (w.sourceId !== "anilist") {
        providerMatches.push(w);
      } else {
        virtualMatches.push(w);
      }
    }
  }
  if (providerMatches.length === 1) return providerMatches[0];
  if (exactVirtual) return exactVirtual;
  if (virtualMatches.length === 1) return virtualMatches[0];
  return void 0;
}
function findScheduleMatchForWatchlistItem(watchlistItem, scheduleItems) {
  if (watchlistItem.type !== "ANIME") return void 0;
  const toCandidate = (item) => {
    var _a, _b, _c, _d, _e;
    return {
      id: item.id,
      anilistId: (_b = (_a = item.externalIds.anilistId) != null ? _a : Number(item.id.replace(/^anilist:/, ""))) != null ? _b : 0,
      malId: (_c = item.externalIds.malId) != null ? _c : null,
      title: item.title,
      englishTitle: item.englishTitle,
      romajiTitle: item.romajiTitle,
      nativeTitle: item.nativeTitle,
      altTitles: item.altTitles,
      seasonYear: (_d = item.seasonYear) != null ? _d : null,
      format: (_e = item.format) != null ? _e : null
    };
  };
  for (let i = 0; i < scheduleItems.length; i += 1) {
    const item = scheduleItems[i];
    if (isExactAnimeIdMatch(watchlistItem, toCandidate(item))) {
      return item;
    }
  }
  const matched = [];
  const seenIds = /* @__PURE__ */ new Set();
  for (let i = 0; i < scheduleItems.length; i += 1) {
    const item = scheduleItems[i];
    if (isConservativeAnimeMatch(watchlistItem, toCandidate(item))) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        matched.push(item);
      }
    }
  }
  return matched.length === 1 ? matched[0] : void 0;
}

// service-src/httpClient.ts
var fs = __toESM(require("fs"), 1);
var http = __toESM(require("http"), 1);
var https = __toESM(require("https"), 1);
var os = __toESM(require("os"), 1);
var path = __toESM(require("path"), 1);
var zlib = __toESM(require("zlib"), 1);
var import_child_process = require("child_process");
var import_url = require("url");
var agentOptions = { keepAlive: true, maxFreeSockets: 2, maxSockets: 8, timeout: 2e4 };
var plainAgent = new http.Agent(agentOptions);
var secureAgent = new https.Agent(agentOptions);
var DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
function normalizeIncomingHeaders(raw) {
  const out = {};
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i].toLowerCase();
    const val = raw[keys[i]];
    if (typeof val === "string") {
      out[k] = val;
    } else if (Array.isArray(val) && val.length > 0) {
      out[k] = val.join("\n");
    }
  }
  return out;
}
function mergeRequestHeaders(customHeaders, defaults = {}) {
  const byLower = /* @__PURE__ */ new Map();
  const defKeys = Object.keys(defaults);
  for (let i = 0; i < defKeys.length; i += 1) {
    const name = defKeys[i];
    byLower.set(name.toLowerCase(), { name, value: defaults[name] });
  }
  if (customHeaders) {
    const keys = Object.keys(customHeaders);
    for (let i = 0; i < keys.length; i += 1) {
      const name = keys[i];
      const lower = name.toLowerCase();
      if (lower.indexOf("x-atris-") === 0) continue;
      if (lower === "host" || lower === "content-length") continue;
      byLower.set(lower, { name, value: String(customHeaders[name]) });
    }
  }
  const out = {};
  byLower.forEach((entry) => {
    out[entry.name] = entry.value;
  });
  return out;
}
function storeSetCookies(jar, hostname2, setCookieHeader) {
  if (!jar || !setCookieHeader) return;
  const hostLower = hostname2.toLowerCase();
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (let i = 0; i < list.length; i += 1) {
    const parts = String(list[i] || "").split(";");
    const firstPart = parts[0] || "";
    const eq = firstPart.indexOf("=");
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const val = firstPart.slice(eq + 1).trim();
    if (!name) continue;
    let storeKey = hostLower;
    for (let j = 1; j < parts.length; j += 1) {
      const attr = parts[j].trim();
      const attrEq = attr.indexOf("=");
      if (attrEq > 0 && attr.slice(0, attrEq).trim().toLowerCase() === "domain") {
        const cleanDom = attr.slice(attrEq + 1).trim().replace(/^\.+/, "").toLowerCase();
        if (cleanDom && (hostLower === cleanDom || hostLower.slice(-(cleanDom.length + 1)) === `.${cleanDom}`)) {
          storeKey = `.${cleanDom}`;
        }
      }
    }
    if (!jar[storeKey]) jar[storeKey] = {};
    jar[storeKey][name] = val;
  }
}
function buildCookieHeaderFromJar(jar, hostname2) {
  if (!jar) return void 0;
  const hostLower = hostname2.toLowerCase();
  const merged = {};
  const parts = hostLower.split(".");
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const domainKey = `.${parts.slice(i).join(".")}`;
    const domMap = jar[domainKey];
    if (domMap) {
      const domKeys = Object.keys(domMap);
      for (let j = 0; j < domKeys.length; j += 1) {
        merged[domKeys[j]] = domMap[domKeys[j]];
      }
    }
  }
  const exactMap = jar[hostLower];
  if (exactMap) {
    const exactKeys = Object.keys(exactMap);
    for (let j = 0; j < exactKeys.length; j += 1) {
      merged[exactKeys[j]] = exactMap[exactKeys[j]];
    }
  }
  const keys = Object.keys(merged);
  if (keys.length === 0) return void 0;
  return keys.map((k) => `${k}=${merged[k]}`).join("; ");
}
function stripCookieHeader(headers) {
  if (!headers) return void 0;
  const out = {};
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() !== "cookie") {
      out[keys[i]] = headers[keys[i]];
    }
  }
  return out;
}
function decompressBody(buf, encoding) {
  const enc = (encoding || "").toLowerCase();
  try {
    if (enc.indexOf("gzip") !== -1) return zlib.gunzipSync(buf);
    if (enc.indexOf("deflate") !== -1) return zlib.inflateSync(buf);
  } catch {
  }
  return buf;
}
function httpOpenStream(targetUrl, options, redirectCount = 0) {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs || 2e4;
  const maxRedirects = typeof opts.maxRedirects === "number" ? opts.maxRedirects : 8;
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new import_url.URL(targetUrl);
    } catch {
      reject(new Error(`Invalid URL: ${targetUrl}`));
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
      return;
    }
    const jarCookie = buildCookieHeaderFromJar(opts.cookieJar, parsed.hostname);
    const defaultHdrs = {
      "User-Agent": DEFAULT_USER_AGENT,
      Accept: "*/*",
      "Accept-Language": "en-US,en;q=0.9",
      "Accept-Encoding": opts.acceptEncoding !== void 0 ? opts.acceptEncoding : "gzip, deflate"
    };
    if (jarCookie) {
      defaultHdrs["Cookie"] = jarCookie;
    }
    const reqHeaders = mergeRequestHeaders(opts.headers, defaultHdrs);
    if (opts.syncToken && maxRedirects === 0 && opts.method === "POST") {
      reqHeaders["X-Atris-Token"] = opts.syncToken;
    }
    const bodyStr = typeof opts.body === "string" ? opts.body : void 0;
    if (bodyStr !== void 0) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(bodyStr, "utf8"));
    }
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        agent: parsed.protocol === "https:" ? secureAgent : plainAgent,
        hostname: parsed.hostname,
        port: parsed.port || void 0,
        path: parsed.pathname + parsed.search,
        method: opts.method || "GET",
        headers: reqHeaders,
        timeout: timeoutMs
      },
      (res) => {
        var _a;
        storeSetCookies(opts.cookieJar, parsed.hostname, res.headers["set-cookie"]);
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (loc && (status === 301 || status === 302 || status === 303 || status === 307 || status === 308)) {
          res.resume();
          if (redirectCount >= maxRedirects) {
            reject(new Error("Too many redirects"));
            return;
          }
          let nextParsed;
          try {
            nextParsed = new import_url.URL(loc, parsed.toString());
          } catch {
            reject(new Error("Invalid redirect location"));
            return;
          }
          const nextUrl = nextParsed.toString();
          try {
            (_a = opts.validateRedirect) == null ? void 0 : _a.call(opts, nextUrl);
          } catch (err) {
            reject(err);
            return;
          }
          const isCrossHost = nextParsed.hostname.toLowerCase() !== parsed.hostname.toLowerCase();
          const nextHeaders = isCrossHost ? stripCookieHeader(opts.headers) : opts.headers;
          const nextMethod = status === 303 ? "GET" : opts.method || "GET";
          const nextBody = status === 303 ? void 0 : bodyStr;
          httpOpenStream(
            nextUrl,
            {
              ...opts,
              headers: nextHeaders,
              method: nextMethod,
              body: nextBody
            },
            redirectCount + 1
          ).then(resolve).catch(reject);
          return;
        }
        resolve({
          status,
          finalUrl: parsed.toString(),
          headers: normalizeIncomingHeaders(res.headers),
          stream: res,
          cookies: opts.cookieJar
        });
      }
    );
    if (opts.deadline) {
      const timer = setTimeout(
        () => req.destroy(new Error("Request timed out")),
        Math.max(1, opts.deadline - Date.now())
      );
      req.once("close", () => clearTimeout(timer));
    }
    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    if (bodyStr !== void 0) {
      req.write(bodyStr, "utf8");
    }
    req.end();
  });
}
async function httpRequestRaw(targetUrl, options) {
  const opts = options || {};
  const maxBytes = opts.maxBytes || 6 * 1024 * 1024;
  const opened = await httpOpenStream(targetUrl, opts);
  return new Promise((resolve, reject) => {
    if (opts.acceptEncoding === "identity" && opened.headers["content-encoding"] && opened.headers["content-encoding"] !== "identity") {
      opened.stream.destroy();
      throw new Error("REPO_ENCODING");
    }
    opened.stream.once("aborted", () => reject(Object.assign(new Error("Aborted"), { code: "ECONNRESET" })));
    const chunks = [];
    let total = 0;
    opened.stream.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Response exceeded byte limit"));
        opened.stream.destroy();
        return;
      }
      chunks.push(chunk);
    });
    opened.stream.on("end", () => {
      const decoded = decompressBody(Buffer.concat(chunks), opened.headers["content-encoding"]);
      resolve({
        status: opened.status,
        finalUrl: opened.finalUrl,
        headers: opened.headers,
        buffer: decoded
      });
    });
    opened.stream.on("error", reject);
  });
}
async function httpGetText(url, headers, maxBytes) {
  const res = await httpRequestRaw(url, {
    method: "GET",
    headers,
    maxBytes: maxBytes || 4 * 1024 * 1024
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.buffer.toString("utf8");
}
async function httpPostText(url, body, contentType, headers) {
  const merged = mergeRequestHeaders(headers, {
    "Content-Type": contentType || "application/json"
  });
  const res = await httpRequestRaw(url, {
    method: "POST",
    headers: merged,
    body,
    maxBytes: 4 * 1024 * 1024
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} for ${url}: ${res.buffer.toString("utf8").slice(0, 160)}`);
  }
  return res.buffer.toString("utf8");
}
async function executeHttpPayload(req) {
  try {
    const jar = req.cookieJar || {};
    const isPost = req.action === "post" || req.action === "postResponse";
    const hdrs = mergeRequestHeaders(
      req.headers,
      isPost ? { "Content-Type": req.contentType || "application/json" } : {}
    );
    const res = await httpRequestRaw(req.url, {
      method: isPost ? "POST" : "GET",
      headers: hdrs,
      body: isPost ? req.body || "" : void 0,
      maxBytes: 4 * 1024 * 1024,
      timeoutMs: 15e3,
      cookieJar: jar
    });
    const text = res.buffer.toString("utf8");
    if (req.action === "getResponse" || req.action === "postResponse") {
      const dto = {
        status: res.status,
        url: res.finalUrl,
        headers: res.headers,
        body: text
      };
      return { ok: true, data: JSON.stringify(dto), cookieJar: jar };
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} for ${req.url}`);
    }
    return { ok: true, data: text, cookieJar: jar };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}
var cachedWorker = null;
var workerCounter = 0;
function getWorkerThreadsModule() {
  try {
    return require("worker_threads");
  } catch {
    return null;
  }
}
function runHttpWorkerThread() {
  const wt = getWorkerThreadsModule();
  if (!wt || !wt.parentPort) return;
  wt.parentPort.on("message", (msg) => {
    executeHttpPayload(msg.payload).then((result) => {
      if (msg.port) {
        msg.port.postMessage(result);
      } else if (msg.replyFile) {
        fs.writeFileSync(msg.replyFile, JSON.stringify(result), "utf8");
      }
    }).catch((err) => {
      const fail = {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
      if (msg.port) {
        msg.port.postMessage(fail);
      } else if (msg.replyFile) {
        fs.writeFileSync(msg.replyFile, JSON.stringify(fail), "utf8");
      }
    }).then(() => {
      const view = new Int32Array(msg.signalBuf);
      Atomics.store(view, 0, 1);
      Atomics.notify(view, 0, 1);
    });
  });
}
function runViaPersistentWorker(payload, entryPath) {
  if (typeof SharedArrayBuffer === "undefined" || typeof Atomics === "undefined") {
    return null;
  }
  const wt = getWorkerThreadsModule();
  if (!wt || !wt.Worker) return null;
  if (!cachedWorker) {
    const worker = new wt.Worker(entryPath, {
      workerData: { mode: "atris-http-worker" }
    });
    worker.unref();
    worker.on("exit", () => {
      if (cachedWorker === worker) cachedWorker = null;
    });
    worker.on("error", () => {
      if (cachedWorker === worker) cachedWorker = null;
    });
    cachedWorker = worker;
  }
  const signalBuf = new SharedArrayBuffer(4);
  const signalView = new Int32Array(signalBuf);
  if (typeof wt.receiveMessageOnPort === "function" && typeof wt.MessageChannel === "function") {
    const channel = new wt.MessageChannel();
    cachedWorker.postMessage(
      { payload, signalBuf, port: channel.port2 },
      [channel.port2]
    );
    const status = Atomics.wait(signalView, 0, 0, 18e3);
    if (status === "timed-out" && Atomics.load(signalView, 0) === 0) {
      channel.port1.close();
      throw new Error("Sync HTTP worker timed out");
    }
    const received = wt.receiveMessageOnPort(channel.port1);
    channel.port1.close();
    if (!received) {
      throw new Error("Sync HTTP worker returned empty message");
    }
    return received.message;
  }
  workerCounter += 1;
  const replyFile = path.join(
    os.tmpdir(),
    `atris-http-reply-${process.pid}-${wt.threadId || 0}-${workerCounter}.json`
  );
  try {
    cachedWorker.postMessage({ payload, signalBuf, replyFile });
    const status = Atomics.wait(signalView, 0, 0, 18e3);
    if (status === "timed-out" && Atomics.load(signalView, 0) === 0) {
      throw new Error("Sync HTTP worker timed out");
    }
    const raw = fs.readFileSync(replyFile, "utf8");
    return JSON.parse(raw);
  } finally {
    try {
      if (fs.existsSync(replyFile)) fs.unlinkSync(replyFile);
    } catch {
    }
  }
}
function runSyncHttpBridge(payload) {
  const entryPath = process.env.ATRIS_HTTP_WORKER_ENTRY || __filename;
  let parsed = null;
  try {
    parsed = runViaPersistentWorker(payload, entryPath);
  } catch (err) {
    if (cachedWorker === null) {
      parsed = null;
    } else {
      throw err;
    }
  }
  if (!parsed) {
    const raw = (0, import_child_process.execFileSync)(process.execPath, [entryPath, "--http-worker"], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 18e3,
      maxBuffer: 6 * 1024 * 1024
    });
    parsed = JSON.parse(raw);
  }
  if (parsed.cookieJar && payload.cookieJar) {
    const hosts = Object.keys(parsed.cookieJar);
    for (let i = 0; i < hosts.length; i += 1) {
      payload.cookieJar[hosts[i]] = parsed.cookieJar[hosts[i]];
    }
  }
  if (!parsed.ok) {
    throw new Error(parsed.error || "Sync HTTP worker failed");
  }
  return parsed.data || "";
}
async function executeHttpWorkerFromStdin() {
  const chunks = [];
  await new Promise((resolve, reject) => {
    process.stdin.on("data", (c) => chunks.push(c));
    process.stdin.on("end", () => resolve());
    process.stdin.on("error", reject);
  });
  try {
    const req = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const result = await executeHttpPayload(req);
    process.stdout.write(JSON.stringify(result));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(JSON.stringify({ ok: false, error: message }));
  }
}

// service-src/animeSchedule.ts
var ANILIST_GRAPHQL_URL = "https://graphql.anilist.co";
function stripHtmlTags(raw) {
  if (!raw) return null;
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || null;
}
function mapMediaNode(node, storage, overrideAiringAt, overrideAiringEp) {
  var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, _l, _m, _n, _o, _p, _q;
  const english = ((_a = node.title) == null ? void 0 : _a.english) || null;
  const romaji = ((_b = node.title) == null ? void 0 : _b.romaji) || null;
  const native = ((_c = node.title) == null ? void 0 : _c.native) || null;
  const title = english || romaji || ((_d = node.title) == null ? void 0 : _d.userPreferred) || native || `AniList #${node.id}`;
  const altSet = /* @__PURE__ */ new Set();
  if (english) altSet.add(english);
  if (romaji) altSet.add(romaji);
  if (native) altSet.add(native);
  (node.synonyms || []).forEach((s) => {
    if (s && s.trim()) altSet.add(s.trim());
  });
  const watchlist = storage.getWatchlist();
  const linked = findWatchlistMatchForScheduleItem(watchlist, {
    id: `anilist:${node.id}`,
    anilistId: node.id,
    malId: (_e = node.idMal) != null ? _e : null,
    title,
    englishTitle: english,
    romajiTitle: romaji,
    nativeTitle: native,
    altTitles: Array.from(altSet),
    seasonYear: (_f = node.seasonYear) != null ? _f : null,
    format: node.format || null
  });
  const nextAiringEpisode = (_h = overrideAiringEp != null ? overrideAiringEp : (_g = node.nextAiringEpisode) == null ? void 0 : _g.episode) != null ? _h : null;
  const nextAiringAt = overrideAiringAt != null ? overrideAiringAt * 1e3 : ((_i = node.nextAiringEpisode) == null ? void 0 : _i.airingAt) != null ? node.nextAiringEpisode.airingAt * 1e3 : null;
  if (linked && nextAiringEpisode != null && nextAiringAt != null && nextAiringAt > Date.now() && (!linked.nextAiringAt || linked.nextAiringAt <= Date.now() || nextAiringAt <= linked.nextAiringAt) && (linked.nextAiringEpisode !== nextAiringEpisode || linked.nextAiringAt !== nextAiringAt)) {
    storage.upsertWatchlistItem({
      ...linked,
      nextAiringEpisode,
      nextAiringAt,
      externalIds: linked.externalIds || {
        anilistId: node.id,
        malId: (_j = node.idMal) != null ? _j : null
      }
    });
  }
  return {
    id: `anilist:${node.id}`,
    title,
    englishTitle: english,
    romajiTitle: romaji,
    nativeTitle: native,
    altTitles: Array.from(altSet),
    posterUrl: ((_k = node.coverImage) == null ? void 0 : _k.extraLarge) || ((_l = node.coverImage) == null ? void 0 : _l.large) || null,
    bannerUrl: node.bannerImage || null,
    format: node.format || null,
    season: node.season || null,
    seasonYear: (_m = node.seasonYear) != null ? _m : null,
    episodes: (_n = node.episodes) != null ? _n : null,
    nextAiringEpisode,
    nextAiringAt,
    rating: node.averageScore != null ? Math.round(node.averageScore / 10 * 10) / 10 : null,
    popularity: (_o = node.popularity) != null ? _o : null,
    studios: (((_p = node.studios) == null ? void 0 : _p.nodes) || []).map((s) => (s.name || "").trim()).filter(Boolean),
    genres: Array.isArray(node.genres) ? node.genres : [],
    description: stripHtmlTags(node.description),
    externalIds: {
      anilistId: node.id,
      malId: (_q = node.idMal) != null ? _q : null
    },
    providerSource: "anilist",
    isInWatchlist: Boolean(linked),
    linkedSourceId: (linked == null ? void 0 : linked.sourceId) || null,
    linkedMediaId: (linked == null ? void 0 : linked.mediaId) || null
  };
}
async function fetchSeasonalAnime(storage, season, year) {
  var _a, _b;
  const query = `
    query ($season: MediaSeason, $seasonYear: Int) {
      Page(page: 1, perPage: 40) {
        media(season: $season, seasonYear: $seasonYear, type: ANIME, sort: POPULARITY_DESC, isAdult: false) {
          id idMal format season seasonYear episodes averageScore popularity description genres synonyms
          title { romaji english native userPreferred }
          coverImage { large extraLarge }
          bannerImage
          studios(isMain: true) { nodes { name } }
          nextAiringEpisode { episode airingAt }
        }
      }
    }
  `;
  const raw = await httpPostText(
    ANILIST_GRAPHQL_URL,
    JSON.stringify({ query, variables: { season, seasonYear: year } }),
    "application/json",
    { Accept: "application/json" }
  );
  const parsed = JSON.parse(raw);
  const nodes = ((_b = (_a = parsed.data) == null ? void 0 : _a.Page) == null ? void 0 : _b.media) || [];
  return {
    items: nodes.map((n) => mapMediaNode(n, storage)),
    season,
    seasonYear: year,
    providerUsed: "anilist",
    cachedAt: Date.now()
  };
}
async function fetchWeeklyAnimeSchedule(storage) {
  var _a, _b;
  const nowSec = Math.floor(Date.now() / 1e3);
  const startSec = nowSec - 12 * 3600;
  const endSec = nowSec + 7 * 24 * 3600;
  const query = `
    query ($start: Int, $end: Int) {
      Page(page: 1, perPage: 50) {
        airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
          airingAt
          episode
          media {
            id idMal format season seasonYear episodes averageScore popularity description genres synonyms isAdult
            title { romaji english native userPreferred }
            coverImage { large extraLarge }
            bannerImage
            studios(isMain: true) { nodes { name } }
          }
        }
      }
    }
  `;
  const raw = await httpPostText(
    ANILIST_GRAPHQL_URL,
    JSON.stringify({ query, variables: { start: startSec, end: endSec } }),
    "application/json",
    { Accept: "application/json" }
  );
  const parsed = JSON.parse(raw);
  const schedules = ((_b = (_a = parsed.data) == null ? void 0 : _a.Page) == null ? void 0 : _b.airingSchedules) || [];
  const items = [];
  for (let i = 0; i < schedules.length; i += 1) {
    const s = schedules[i];
    if (!s.media || s.media.isAdult) continue;
    items.push(mapMediaNode(s.media, storage, s.airingAt, s.episode));
  }
  return {
    items,
    season: null,
    seasonYear: null,
    providerUsed: "anilist",
    cachedAt: Date.now()
  };
}

// service-src/pluginPool.ts
var Lane = class {
  worker;
  sequence = 0;
  pending = /* @__PURE__ */ new Map();
  start() {
    const { Worker } = require("worker_threads");
    const worker = new Worker(__filename, { workerData: { mode: "atris-plugin" } });
    const stop = () => {
      if (this.worker !== worker) return;
      this.worker = void 0;
      for (const job of this.pending.values()) {
        clearTimeout(job.timer);
        job.reject(new Error("PLUGIN_WORKER_STOPPED"));
      }
      this.pending.clear();
    };
    worker.on("error", stop);
    worker.on("exit", stop);
    worker.on("message", ({ id, value, error }) => {
      const job = this.pending.get(id);
      if (!job) return;
      clearTimeout(job.timer);
      this.pending.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(value);
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }
  run(job, fallback) {
    let worker;
    try {
      worker = this.worker || this.start();
    } catch {
      return Promise.resolve(fallback());
    }
    if (this.pending.size >= 24) return Promise.reject(new Error("PLUGIN_QUEUE_FULL"));
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("PLUGIN_TIMEOUT"));
        if (this.worker === worker) void worker.terminate();
      }, 55e3);
      this.pending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage({ id, job });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
  close() {
    var _a;
    return (_a = this.worker) == null ? void 0 : _a.terminate();
  }
};
var PluginPool = class {
  lanes = [new Lane(), new Lane()];
  owners = /* @__PURE__ */ new Map();
  run(job, fallback) {
    let lane = this.owners.get(job.source.id);
    if (!lane) {
      lane = this.lanes[this.owners.size % this.lanes.length];
      this.owners.set(job.source.id, lane);
    }
    return lane.run(job, fallback);
  }
  async close() {
    await Promise.all(this.lanes.map((lane) => lane.close()));
  }
};

// service-src/semver.ts
function compareSemver(aRaw, bRaw) {
  const parse = (v) => {
    const clean = (v || "0.0.0").trim().replace(/^v/i, "").split("-")[0] || "0.0.0";
    return clean.split(".").map((part) => {
      const n = parseInt(part.replace(/[^0-9]/g, ""), 10);
      return Number.isFinite(n) ? n : 0;
    });
  };
  const a = parse(aRaw);
  const b = parse(bRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}
function validateHttpUrl(raw) {
  const trimmed = (raw || "").trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported");
  }
  return parsed;
}

// service-src/repositoryHttp.ts
function repositoryUrl(raw) {
  const url = validateHttpUrl(raw);
  if (url.username || url.password || url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("REPO_URL");
  }
  url.hash = "";
  return url.href;
}
function networkCode(err) {
  const code = err.code || "";
  if (/^REPO_[A-Z0-9_]+$/.test(err.message)) return err.message;
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return "REPO_DNS";
  if (/TLS|CERT|SSL|SELF_SIGNED|VERIFY/.test(code)) return "REPO_TLS";
  if (code === "ETIMEDOUT" || /timed out/.test(err.message)) return "REPO_TIMEOUT";
  if (/byte limit/.test(err.message)) return "REPO_SIZE";
  if (code === "ECONNREFUSED") return "REPO_REFUSED";
  if (code === "ECONNRESET") return "REPO_RESET";
  return "REPO_NETWORK";
}
var rawRoot = "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/";
var apiRoot = "https://api.github.com/repos/merteren97/AtrisStream-Sources/contents/";
var preferApiUntil = 0;
function contentsEndpoint(target) {
  if (!target.startsWith(rawRoot)) return null;
  const file = target.slice(rawRoot.length);
  if (!/^(repo\.json|plugins\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(js|json))$/.test(file)) return null;
  return apiRoot + file + "?ref=main";
}
async function download(url, maxBytes) {
  const target = repositoryUrl(url);
  const api = contentsEndpoint(target);
  let useApi = !!api && preferApiUntil > Date.now();
  for (let attempt = 0; ; attempt++) {
    let delay = 250 * 2 ** attempt + Math.random() * 150;
    try {
      const response = await httpRequestRaw(useApi && api ? api : target, {
        headers: useApi ? { Accept: "application/vnd.github.raw+json" } : void 0,
        maxRedirects: api ? 0 : 8,
        maxBytes,
        acceptEncoding: "identity",
        timeoutMs: 5e3,
        deadline: Date.now() + 5500,
        validateRedirect: repositoryUrl
      });
      if (response.status >= 200 && response.status < 300) {
        if (api) preferApiUntil = useApi ? Date.now() + 15 * 6e4 : 0;
        return response.buffer.toString("utf8");
      }
      const retry = response.headers["retry-after"];
      if (retry) {
        const ms = /^\d+$/.test(retry) ? Number(retry) * 1e3 : Date.parse(retry) - Date.now();
        if (Number.isFinite(ms)) delay = Math.max(delay, ms);
      }
      throw new Error("REPO_HTTP_" + response.status);
    } catch (err) {
      const code = networkCode(err);
      if (attempt >= 2 || delay > 2e3 || !/^REPO_(DNS|TIMEOUT|REFUSED|RESET|HTTP_(429|500|502|503|504))$/.test(code)) {
        throw new Error(code);
      }
      if (api && attempt === 0) useApi = !useApi;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

// service-src/version.ts
var APP_VERSION = require_package().version;

// service-src/sourceEngine.ts
var crypto = __toESM(require("crypto"), 1);
var vm = __toESM(require("vm"), 1);
var MAX_REPO_BYTES = 2 * 1024 * 1024;
var MAX_PLUGIN_BYTES = 512 * 1024;
var OFFICIAL_REPO_URL = "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json";
function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}
function normalizeMediaType(raw, fallback = "MOVIE") {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "MOVIE" || s === "TV" || s === "ANIME" || s === "LIVE") return s;
  return fallback;
}
function normalizeTypes(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return ["MOVIE", "TV"];
  const valid = [];
  for (let i = 0; i < raw.length; i += 1) {
    const t = String(raw[i] || "").toUpperCase();
    if (t === "MOVIE" || t === "TV" || t === "ANIME" || t === "LIVE") {
      if (valid.indexOf(t) < 0) valid.push(t);
    }
  }
  return valid.length > 0 ? valid : ["MOVIE", "TV"];
}
function resolveMaybeRelativeUrl(raw, baseUrl) {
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
function normalizeCard(raw, sourceId, baseUrl) {
  return {
    id: String(raw.id || ""),
    sourceId: String(raw.sourceId || sourceId),
    title: String(raw.title || ""),
    posterUrl: resolveMaybeRelativeUrl(raw.posterUrl, baseUrl),
    backdropUrl: resolveMaybeRelativeUrl(raw.backdropUrl, baseUrl),
    type: normalizeMediaType(raw.type, "MOVIE"),
    year: typeof raw.year === "number" ? raw.year : null,
    rating: typeof raw.rating === "number" ? raw.rating : null,
    subtitle: typeof raw.subtitle === "string" ? raw.subtitle : null
  };
}
function inferStreamFormat(url, explicit) {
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
function inferSubtitleFormat(url, explicit) {
  const up = String(explicit || "").trim().toUpperCase();
  if (up === "VTT" || up === "SRT" || up === "ASS") return up;
  const lower = url.split("?")[0].toLowerCase();
  if (lower.slice(-4) === ".srt") return "SRT";
  if (lower.slice(-4) === ".ass" || lower.slice(-4) === ".ssa") return "ASS";
  return "VTT";
}
function normalizeHeadersMap(raw) {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw;
  const out = {};
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const val = obj[keys[i]];
    if (val !== void 0 && val !== null) {
      out[keys[i]] = String(val);
    }
  }
  return out;
}
function normalizeStreamResult(raw, baseUrl) {
  const obj = raw && typeof raw === "object" ? raw : {};
  const rawStreams = Array.isArray(obj.streams) ? obj.streams : [];
  const rawSubs = Array.isArray(obj.subtitles) ? obj.subtitles : [];
  const streams = [];
  for (let i = 0; i < rawStreams.length; i += 1) {
    const item = rawStreams[i] || {};
    const resolved = resolveMaybeRelativeUrl(item.url, baseUrl);
    if (!resolved) continue;
    streams.push({
      url: resolved,
      quality: String(item.quality || "Auto").trim() || "Auto",
      format: inferStreamFormat(resolved, item.format),
      serverName: String(item.serverName || "Default").trim() || "Default",
      audioLang: typeof item.audioLang === "string" ? item.audioLang : null,
      headers: normalizeHeadersMap(item.headers)
    });
  }
  const subtitles = [];
  for (let i = 0; i < rawSubs.length; i += 1) {
    const sub = rawSubs[i] || {};
    const resolved = resolveMaybeRelativeUrl(sub.url, baseUrl);
    if (!resolved) continue;
    subtitles.push({
      url: resolved,
      language: String(sub.language || "und").trim() || "und",
      label: String(sub.label || "Subtitle").trim() || "Subtitle",
      format: inferSubtitleFormat(resolved, sub.format),
      headers: normalizeHeadersMap(sub.headers),
      isExternal: typeof sub.isExternal === "boolean" ? sub.isExternal : true
    });
  }
  return { streams, subtitles };
}
function parseDriverType(raw, url) {
  const upper = (raw || "").trim().toUpperCase();
  if (upper === "JSON_MANIFEST") return "JSON_MANIFEST";
  if (upper === "JS_PLUGIN") return "JS_PLUGIN";
  if (upper === "M3U_PLAYLIST" || upper === "M3U") return "M3U_PLAYLIST";
  const pathPart = url.split("?")[0].toLowerCase();
  if (pathPart.slice(-4) === ".m3u" || pathPart.slice(-5) === ".m3u8") {
    return "M3U_PLAYLIST";
  }
  if (pathPart.slice(-5) === ".json") return "JSON_MANIFEST";
  return "JS_PLUGIN";
}
function deriveStem(url, fallback) {
  const clean = url.split("?")[0].split("#")[0];
  const file = clean.split("/").pop() || "";
  const stem = file.replace(/\.(js|json|m3u8?|txt)$/i, "").trim();
  return stem || fallback;
}
function extractJsManifest(script, fallbackUrl) {
  const match = /(?:var|let|const)\s+manifest\s*=\s*(\{[\s\S]*?\})\s*;/m.exec(script);
  if (match && match[1]) {
    try {
      const dto = vm.runInNewContext(`(${match[1]})`, {}, { timeout: 500 });
      if (dto && typeof dto === "object") {
        const id = (dto.id || "").trim() || deriveStem(fallbackUrl, "js_plugin");
        return {
          id,
          name: (dto.name || "").trim() || id,
          version: (dto.version || "").trim() || "1.0.0",
          baseUrl: (dto.baseUrl || "").trim() || fallbackUrl,
          supportedTypes: normalizeTypes(dto.supportedTypes),
          languages: Array.isArray(dto.languages) && dto.languages.length > 0 ? dto.languages : ["en"],
          browsePresets: Array.isArray(dto.browsePresets) ? dto.browsePresets : []
        };
      }
    } catch {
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
    browsePresets: []
  };
}
function buildAtob() {
  return (input) => {
    const cleaned = String(input || "").replace(/[\t\n\f\r ]+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(cleaned, "base64").toString("binary");
  };
}
function buildBtoa() {
  return (input) => Buffer.from(String(input || ""), "binary").toString("base64");
}
var JsPluginRunner = class {
  context;
  cookieJar = {};
  browsePresets;
  baseUrl;
  sourceId;
  constructor(script, fallbackUrl, sourceId) {
    const meta = extractJsManifest(script, fallbackUrl);
    this.browsePresets = meta.browsePresets;
    this.baseUrl = meta.baseUrl;
    this.sourceId = sourceId;
    const jar = this.cookieJar;
    const atrisHttp = {
      get: (url, headersJson) => runSyncHttpBridge({
        action: "get",
        url: String(url),
        headers: safeParseHeaders(headersJson),
        cookieJar: jar
      }),
      post: (url, body, contentType, headersJson) => runSyncHttpBridge({
        action: "post",
        url: String(url),
        body: String(body || ""),
        contentType: contentType || "application/json",
        headers: safeParseHeaders(headersJson),
        cookieJar: jar
      }),
      getResponse: (url, headersJson) => runSyncHttpBridge({
        action: "getResponse",
        url: String(url),
        headers: safeParseHeaders(headersJson),
        cookieJar: jar
      }),
      postResponse: (url, body, contentType, headersJson) => runSyncHttpBridge({
        action: "postResponse",
        url: String(url),
        body: String(body || ""),
        contentType: contentType || "application/json",
        headers: safeParseHeaders(headersJson),
        cookieJar: jar
      })
    };
    const sandbox = {
      atrisHttp,
      httpGet: (url, headersJson) => atrisHttp.get(url, headersJson),
      httpPost: (url, body, headersJson) => atrisHttp.post(url, body, "application/json", headersJson),
      httpGetResponse: (url, headersJson) => JSON.parse(atrisHttp.getResponse(url, headersJson)),
      httpPostResponse: (url, body, headersJson) => JSON.parse(atrisHttp.postResponse(url, body, "application/json", headersJson)),
      atob: buildAtob(),
      btoa: buildBtoa(),
      console: {
        log: () => {
        },
        warn: () => {
        },
        error: () => {
        }
      },
      URL,
      URLSearchParams
    };
    const vmPolyfills = [
      'if (!String.prototype.replaceAll) { String.prototype.replaceAll = function(s, r) { var str = String(this); if (s instanceof RegExp) { if (!s.global) { throw new TypeError("String.prototype.replaceAll called with a non-global RegExp argument"); } return str.replace(s, r); } return typeof r === "function" ? str.replace(new RegExp(String(s).replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&"), "g"), r) : str.split(String(s)).join(String(r)); }; }',
      "if (!Array.prototype.at) { Array.prototype.at = function(n) { var i = n >= 0 ? n : this.length + n; return i >= 0 && i < this.length ? this[i] : undefined; }; }",
      "if (!Object.fromEntries) { Object.fromEntries = function(entries) { var o = {}; if (entries) { for (var i = 0; i < entries.length; i++) { o[entries[i][0]] = entries[i][1]; } } return o; }; }"
    ].join("\n");
    this.context = vm.createContext(sandbox);
    vm.runInContext(vmPolyfills, this.context, { timeout: 1e3 });
    vm.runInContext(script, this.context, { timeout: 1e4 });
  }
  evalJson(expr) {
    const wrapped = `(function(){ var r = ${expr}; return typeof r === 'string' ? r : JSON.stringify(r); })()`;
    const raw = vm.runInContext(wrapped, this.context, { timeout: 45e3 });
    return JSON.parse(raw);
  }
  hasFunction(name) {
    try {
      return Boolean(
        vm.runInContext(`typeof ${name} === "function"`, this.context, { timeout: 200 })
      );
    } catch {
      return false;
    }
  }
  getHome() {
    const raw = this.evalJson(
      "getHome()"
    );
    if (!Array.isArray(raw)) return [];
    return raw.map((sec) => ({
      title: String(sec.title || "Featured"),
      items: Array.isArray(sec.items) ? sec.items.map((item) => normalizeCard(item, this.sourceId, this.baseUrl)) : []
    }));
  }
  browse(mediaType, page, filter) {
    if (!this.hasFunction("browse")) {
      const home = this.getHome();
      const flat = [];
      for (let i = 0; i < home.length; i += 1) {
        for (let j = 0; j < home[i].items.length; j += 1) {
          flat.push(home[i].items[j]);
        }
      }
      return {
        items: flat.filter((c) => c.type === mediaType || flat.length <= 24),
        page: 1,
        hasNextPage: false
      };
    }
    const tArg = JSON.stringify(mediaType);
    const fArg = filter ? JSON.stringify(JSON.stringify(filter)) : "null";
    const raw = this.evalJson(`browse(${tArg}, ${Number(page) || 1}, ${fArg})`);
    return {
      items: Array.isArray(raw.items) ? raw.items.map((item) => normalizeCard(item, this.sourceId, this.baseUrl)) : [],
      page: Number(raw.page) || page,
      hasNextPage: Boolean(raw.hasNextPage)
    };
  }
  search(query, page) {
    const raw = this.evalJson(`search(${JSON.stringify(query)}, ${Number(page) || 1})`);
    return {
      items: Array.isArray(raw.items) ? raw.items.map((item) => normalizeCard(item, this.sourceId, this.baseUrl)) : [],
      page: Number(raw.page) || page,
      hasNextPage: Boolean(raw.hasNextPage)
    };
  }
  getDetails(id, mediaType) {
    const raw = this.evalJson(
      `getDetails(${JSON.stringify(id)}, ${JSON.stringify(mediaType)})`
    );
    const resolvedType = normalizeMediaType(raw.type, mediaType);
    const seasonsRaw = Array.isArray(raw.seasons) ? raw.seasons : [];
    const seasons = seasonsRaw.map((s, idx) => ({
      seasonNumber: typeof s.seasonNumber === "number" ? s.seasonNumber : idx + 1,
      name: String(s.name || `Season ${idx + 1}`),
      episodeCount: typeof s.episodeCount === "number" ? s.episodeCount : null,
      posterUrl: resolveMaybeRelativeUrl(s.posterUrl, this.baseUrl),
      episodes: Array.isArray(s.episodes) ? s.episodes.map((ep, epIdx) => ({
        id: String(ep.id || ""),
        seasonNumber: typeof ep.seasonNumber === "number" ? ep.seasonNumber : typeof s.seasonNumber === "number" ? s.seasonNumber : idx + 1,
        episodeNumber: typeof ep.episodeNumber === "number" ? ep.episodeNumber : epIdx + 1,
        title: String(ep.title || `Episode ${epIdx + 1}`),
        overview: typeof ep.overview === "string" ? ep.overview : null,
        thumbnailUrl: resolveMaybeRelativeUrl(ep.thumbnailUrl, this.baseUrl),
        runtimeMinutes: typeof ep.runtimeMinutes === "number" ? ep.runtimeMinutes : null,
        isReleased: typeof ep.isReleased === "boolean" ? ep.isReleased : true
      })) : []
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
      externalIds: raw.externalIds || null,
      altTitles: Array.isArray(raw.altTitles) ? raw.altTitles.map(String) : []
    };
  }
  getEpisodes(id, season) {
    if (!this.hasFunction("getEpisodes")) return [];
    const raw = this.evalJson(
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
      isReleased: typeof ep.isReleased === "boolean" ? ep.isReleased : true
    }));
  }
  getStreams(id, mediaType, season, episode) {
    const raw = this.evalJson(
      `getStreams(${JSON.stringify(id)}, ${JSON.stringify(mediaType)}, ${season != null ? Number(season) : "null"}, ${episode != null ? Number(episode) : "null"})`
    );
    return normalizeStreamResult(raw, this.baseUrl);
  }
};
function safeParseHeaders(raw) {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    const out = {};
    const keys = Object.keys(parsed || {});
    for (let i = 0; i < keys.length; i += 1) {
      out[keys[i]] = String(parsed[keys[i]]);
    }
    return out;
  } catch {
    return {};
  }
}
function parseM3uEntries(sourceId, content) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let pendingTitle = "";
  let pendingGroup = "Channels";
  let pendingLogo = null;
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
        url: line
      });
      pendingTitle = "";
      pendingLogo = null;
    }
    if (out.length >= 600) break;
  }
  return out;
}
function pluginExecutor() {
  const cache = /* @__PURE__ */ new Map();
  return ({ source, method, args }) => {
    const raw = source.rawConfig || "";
    if (!raw.trim()) throw new Error("Empty plugin configuration");
    const url = source.manifestUrl || source.baseUrl;
    const key = JSON.stringify([source.version, url, sha256Hex(raw)]);
    let entry = cache.get(source.id);
    if (!entry || entry.key !== key) {
      entry = { key, runner: new JsPluginRunner(raw, url, source.id) };
      if (cache.size >= 12) cache.delete(cache.keys().next().value);
      cache.set(source.id, entry);
    }
    if (method === "presets") return entry.runner.browsePresets;
    return Reflect.apply(entry.runner[method], entry.runner, args);
  };
}
function startPluginWorker() {
  const { parentPort } = require("worker_threads");
  const execute = pluginExecutor();
  parentPort.on("message", ({ id, job }) => {
    try {
      parentPort.postMessage({ id, value: execute(job) });
    } catch (err) {
      parentPort.postMessage({ id, error: err instanceof Error ? err.message : "Plugin failed" });
    }
  });
}
var SourceEngine = class {
  constructor(storage) {
    this.storage = storage;
  }
  plugins = new PluginPool();
  local = pluginExecutor();
  async invoke(source, method, ...args) {
    const job = { source, method, args };
    return await this.plugins.run(job, () => this.local(job));
  }
  parseRepoIndex(content, official = false) {
    let parsed;
    try {
      parsed = JSON.parse(content.trim());
    } catch {
      throw new Error("REPO_JSON");
    }
    if (!parsed || !Array.isArray(parsed.sources) || parsed.schemaVersion != null && ![1, 2].includes(parsed.schemaVersion)) {
      throw new Error("REPO_SCHEMA");
    }
    const ids = /* @__PURE__ */ new Set();
    for (const entry of parsed.sources) {
      if (!entry || typeof entry !== "object" || [
        entry.id,
        entry.name,
        entry.version,
        entry.manifestUrl,
        entry.url,
        entry.scriptUrl,
        entry.minAppVersion,
        entry.sha256
      ].some((v) => v != null && typeof v !== "string") || entry.sha256 != null && !/^[a-f0-9]{64}$/i.test(entry.sha256) || official && !entry.sha256) throw new Error("REPO_SCHEMA");
      const id = this.resolveEntryId(entry);
      if (!id || ids.has(id)) throw new Error("REPO_SCHEMA");
      ids.add(id);
      repositoryUrl(entry.manifestUrl || entry.scriptUrl || entry.url || "");
    }
    return parsed;
  }
  resolveEntryId(entry) {
    if (entry.id && entry.id.trim()) return entry.id.trim();
    const url = (entry.manifestUrl || entry.scriptUrl || entry.url || "").trim();
    if (!url) return null;
    return deriveStem(url, "");
  }
  buildRepositoryView(repository, cachedIndexJson) {
    const installed = this.storage.getAllSources();
    const installedMap = /* @__PURE__ */ new Map();
    for (let i = 0; i < installed.length; i += 1) {
      installedMap.set(installed[i].id, installed[i]);
    }
    const sources = [];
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
          let installState = "notInstalled";
          let installedVersion = null;
          let enabled = null;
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
            languages: Array.isArray(entry.languages) && entry.languages.length > 0 ? entry.languages : ["en"],
            status: entry.status || null,
            playbackMode: entry.playbackMode || null,
            minAppVersion: entry.minAppVersion || null,
            sha256: entry.sha256 || null,
            installState,
            installedVersion,
            enabled
          });
        }
      } catch {
      }
    }
    return {
      repository,
      sources,
      updateCount
    };
  }
  async addSourceFromUrl(url) {
    const parsedUrl = validateHttpUrl(url);
    const trimmed = parsedUrl.toString();
    const raw = await httpGetText(trimmed, {}, MAX_PLUGIN_BYTES);
    const now = Date.now();
    const pathLower = parsedUrl.pathname.toLowerCase();
    let source;
    if (pathLower.slice(-4) === ".m3u" || pathLower.slice(-5) === ".m3u8" || raw.trim().indexOf("#EXTM3U") === 0) {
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
        playbackMode: null
      };
    } else if (pathLower.slice(-5) === ".json") {
      const cfg = JSON.parse(raw);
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
        playbackMode: null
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
        playbackMode: null
      };
    }
    this.storage.upsertSource(source);
    this.storage.savePreferences({ lastPastedSourceUrl: trimmed });
    return this.storage.getAllSources();
  }
  installSampleOpenCatalog() {
    const sampleScript = [
      "var manifest = {",
      '  id: "open_cinema_demo",',
      '  name: "Open Cinema Showcase",',
      '  version: "1.0.0",',
      '  baseUrl: "https://test-streams.mux.dev",',
      '  supportedTypes: ["MOVIE", "TV"],',
      '  languages: ["en"]',
      "};",
      "var ITEMS = [",
      "  {",
      '    id: "bbb_hls",',
      '    sourceId: "open_cinema_demo",',
      '    title: "Big Buck Bunny (Adaptive HLS)",',
      '    type: "MOVIE",',
      "    year: 2008,",
      "    rating: 8.6,",
      '    subtitle: "Blender Foundation \xB7 Open Movie",',
      '    description: "An open-source animated short used to verify HLS adaptive streaming, D-pad scrubbing, and 1 GB TV RAM stability.",',
      '    streamUrl: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",',
      '    format: "HLS",',
      '    posterUrl: "https://peach.blender.org/wp-content/uploads/title_anouncement.jpg"',
      "  },",
      "  {",
      '    id: "tears_of_steel",',
      '    sourceId: "open_cinema_demo",',
      '    title: "Tears of Steel (4K Sci-Fi Short)",',
      '    type: "MOVIE",',
      "    year: 2012,",
      "    rating: 8.1,",
      '    subtitle: "Blender Studio \xB7 Open Sci-Fi",',
      '    description: "Open-license sci-fi short film streamed via adaptive HLS to validate playback pipeline and audio/video synchronization.",',
      '    streamUrl: "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8",',
      '    format: "HLS",',
      '    posterUrl: "https://mango.blender.org/wp-content/uploads/2013/05/01_thom_celia_bridge.jpg"',
      "  }",
      "];",
      'function getHome(){ return [{ title: "Open Cinema Verification", items: ITEMS }]; }',
      "function browse(){ return { items: ITEMS, page: 1, hasNextPage: false }; }",
      "function search(q){",
      '  var s = String(q || "").toLowerCase();',
      "  return { items: ITEMS.filter(function(x){ return x.title.toLowerCase().indexOf(s) >= 0; }), page: 1, hasNextPage: false };",
      "}",
      "function getDetails(id){",
      "  var m = ITEMS.filter(function(x){ return x.id === id; })[0] || ITEMS[0];",
      '  return { id: m.id, sourceId: m.sourceId, title: m.title, type: m.type, description: m.description, posterUrl: m.posterUrl, backdropUrl: m.posterUrl, year: m.year, rating: m.rating, genres: ["Open Movie", "Animation", "Sci-Fi"], cast: ["Blender Studio"], runtimeMinutes: 12, seasons: [] };',
      "}",
      "function getEpisodes(){ return []; }",
      "function getStreams(id){",
      "  var m = ITEMS.filter(function(x){ return x.id === id; })[0] || ITEMS[0];",
      '  return { streams: [{ url: m.streamUrl, quality: "1080p", format: m.format, serverName: "Open Stream CDN", headers: {} }], subtitles: [] };',
      "}"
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
      playbackMode: "hls"
    });
    return this.storage.getAllSources();
  }
  // Make the first snapshot local. The UI refreshes this record in the background
  // and on reconnect, including placeholders left by older versions.
  prepareDefaultRepository() {
    if (this.storage.isDefaultRepoSeeded()) return;
    if (!this.storage.getRepositories().length) {
      this.storage.upsertRepository({
        url: OFFICIAL_REPO_URL,
        name: "AtrisStream-Sources",
        description: null,
        homepage: null,
        version: null,
        addedAt: Date.now(),
        lastSyncedAt: 0,
        lastError: null
      }, null);
    }
    this.storage.setDefaultRepoSeeded(true);
  }
  getSourceRepositories() {
    const repos = this.storage.getRepositories();
    const out = [];
    for (let i = 0; i < repos.length; i += 1) {
      out.push(this.buildRepositoryView(repos[i].repository, repos[i].cachedIndexJson));
    }
    return out;
  }
  pending = /* @__PURE__ */ new Map();
  async addSourceRepository(url) {
    const key = repositoryUrl(url);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const request = this.fetchRepository(key).finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }
  async fetchRepository(url) {
    var _a, _b, _c, _d;
    const existing = this.storage.getRepositoryByUrl(url);
    const content = await download(url, MAX_REPO_BYTES);
    const dto = this.parseRepoIndex(content, url === OFFICIAL_REPO_URL);
    if (existing && !this.storage.getRepositoryByUrl(url)) throw new Error("REPO_REMOVED");
    const repo = {
      url,
      name: ((_a = dto.name) == null ? void 0 : _a.trim()) || (existing == null ? void 0 : existing.repository.name) || deriveStem(url, "Repository"),
      description: ((_b = dto.description) == null ? void 0 : _b.trim()) || null,
      homepage: ((_c = dto.homepage) == null ? void 0 : _c.trim()) || null,
      version: ((_d = dto.version) == null ? void 0 : _d.trim()) || null,
      addedAt: (existing == null ? void 0 : existing.repository.addedAt) || Date.now(),
      lastSyncedAt: Date.now(),
      lastError: null
    };
    const view = this.buildRepositoryView(repo, content);
    this.storage.upsertRepository(repo, content);
    return view;
  }
  async refreshSourceRepository(url) {
    try {
      if (!this.storage.getRepositoryByUrl(url)) throw new Error("REPO_REMOVED");
      return await this.addSourceRepository(url);
    } catch (err) {
      const existing = this.storage.getRepositoryByUrl(url);
      if (!existing || err.message === "STORAGE_UNAVAILABLE") throw err;
      const { repository, cachedIndexJson } = existing;
      const message = err.message;
      repository.lastError = /^REPO_[A-Z0-9_]+$/.test(message) ? message : "REPO_SCHEMA";
      this.storage.upsertRepository(repository, cachedIndexJson);
      return this.buildRepositoryView(repository, cachedIndexJson);
    }
  }
  async refreshAllSourceRepositories() {
    const repos = this.storage.getRepositories();
    const out = [];
    for (let i = 0; i < repos.length; i += 3) {
      const batch = repos.slice(i, i + 3);
      out.push(...await Promise.all(batch.map((r) => this.refreshSourceRepository(r.repository.url))));
    }
    return out;
  }
  async installSourceFromRepo(repoUrl, sourceId) {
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
    const source = {
      id: sourceId,
      name: (entry.name || (meta ? meta.name : sourceId)).trim(),
      version: (entry.version || (meta ? meta.version : "1.0.0")).trim(),
      baseUrl: (meta ? meta.baseUrl : manifestUrl) || manifestUrl,
      manifestUrl,
      driverType,
      enabled: prev ? prev.enabled : true,
      isBuiltIn: false,
      supportedTypes: normalizeTypes(entry.supportedTypes || (meta ? meta.supportedTypes : void 0)),
      languages: Array.isArray(entry.languages) && entry.languages.length > 0 ? entry.languages : meta ? meta.languages : ["en"],
      rawConfig: raw,
      addedAt: Date.now(),
      repoUrl: trimmed,
      sha256: actualSha,
      status: entry.status || null,
      playbackMode: entry.playbackMode || null
    };
    this.storage.upsertSource(source);
    return source;
  }
  async updateAllSourcesFromRepo(repoUrl) {
    const view = await this.refreshSourceRepository(repoUrl);
    const updated = [];
    for (let i = 0; i < view.sources.length; i += 1) {
      if (view.sources[i].installState === "updateAvailable") {
        updated.push(await this.installSourceFromRepo(repoUrl, view.sources[i].id));
      }
    }
    return updated;
  }
  async testSource(sourceId) {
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
        error: null
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        itemCount: 0,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
  async getHome(sourceId) {
    const target = sourceId ? this.storage.getSourceById(sourceId) : this.storage.getEnabledSources()[0];
    if (!target) return [];
    if (target.driverType === "M3U_PLAYLIST") {
      const entries = parseM3uEntries(target.id, target.rawConfig || "");
      const byGroup = /* @__PURE__ */ new Map();
      for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        const list = byGroup.get(e.group) || [];
        list.push({
          id: e.id,
          sourceId: target.id,
          title: e.title,
          posterUrl: e.logo || null,
          type: "LIVE",
          subtitle: e.group
        });
        byGroup.set(e.group, list);
      }
      const sections = [];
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
  async getBrowsePresets(sourceId, mediaType) {
    const target = this.storage.getSourceById(sourceId);
    if (!target || target.driverType !== "JS_PLUGIN") return [];
    const job = { source: target, method: "presets", args: [] };
    const presets = await this.plugins.run(job, () => this.local(job));
    return presets.filter(
      (p) => !p.mediaTypes || p.mediaTypes.length === 0 || p.mediaTypes.indexOf(mediaType) >= 0
    );
  }
  async browseMedia(sourceId, mediaType, page, filter) {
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
          subtitle: e.group
        })),
        page,
        hasNextPage: startIdx + pageSize < entries.length
      };
    }
    if (target.driverType === "JS_PLUGIN") {
      return this.invoke(target, "browse", mediaType, page, filter);
    }
    return { items: [], page, hasNextPage: false };
  }
  async searchMedia(query, page, sourceId) {
    const targets = sourceId ? this.storage.getAllSources().filter((s) => s.id === sourceId) : this.storage.getEnabledSources();
    const qLower = (query || "").trim().toLowerCase();
    const results = await Promise.all(targets.map(async (src) => {
      try {
        if (src.driverType === "M3U_PLAYLIST") {
          const entries = parseM3uEntries(src.id, src.rawConfig || "").filter(
            (e) => e.title.toLowerCase().indexOf(qLower) >= 0 || e.group.toLowerCase().indexOf(qLower) >= 0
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
                subtitle: e.group
              })),
              page,
              hasNextPage: false
            }
          };
        } else if (src.driverType === "JS_PLUGIN") {
          const res = await this.invoke(src, "search", query, page);
          return {
            sourceId: src.id,
            sourceName: src.name,
            result: res
          };
        }
      } catch {
      }
      return null;
    }));
    return results.filter((item) => item !== null);
  }
  async getDetails(sourceId, mediaId, mediaType) {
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
        description: `${entry.group} \xB7 M3U Stream`,
        posterUrl: entry.logo || null,
        backdropUrl: entry.logo || null,
        genres: [entry.group],
        cast: [],
        seasons: []
      };
    }
    if (src.driverType === "JS_PLUGIN") {
      const details = await this.invoke(src, "getDetails", mediaId, mediaType);
      if ((details.type === "TV" || details.type === "ANIME") && details.seasons.length === 0) {
        try {
          const eps = await this.invoke(src, "getEpisodes", details.id, 1);
          if (eps.length > 0) {
            details.seasons = [
              {
                seasonNumber: 1,
                name: "1. Sezon",
                episodeCount: eps.length,
                episodes: eps
              }
            ];
          }
        } catch {
        }
      }
      return details;
    }
    throw new Error(`Unsupported source driver: ${src.driverType}`);
  }
  async getEpisodes(sourceId, mediaId, season) {
    const src = this.storage.getSourceById(sourceId);
    if (!src) throw new Error(`Source not found: ${sourceId}`);
    if (src.driverType === "JS_PLUGIN") {
      return this.invoke(src, "getEpisodes", mediaId, season);
    }
    return [];
  }
  async getStreams(sourceId, mediaId, mediaType, season, episode) {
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
            headers: {}
          }
        ],
        subtitles: []
      };
    }
    if (src.driverType === "JS_PLUGIN") {
      return this.invoke(src, "getStreams", mediaId, mediaType, season, episode);
    }
    return { streams: [], subtitles: [] };
  }
  async searchSourceSwitchCandidates(params) {
    var _a;
    const enabled = this.storage.getEnabledSources();
    const explicit = (params.targetSourceId || "").trim();
    const targets = enabled.filter((s) => {
      if (explicit) return s.id === explicit;
      if (s.id === params.currentSourceId) return false;
      return s.supportedTypes.length === 0 || s.supportedTypes.indexOf(params.mediaType) >= 0;
    });
    const normQuery = (params.title || "").trim().toLowerCase();
    const candidates = [];
    for (let i = 0; i < targets.length; i += 1) {
      const src = targets[i];
      try {
        const resList = await this.searchMedia(params.title, 1, src.id);
        const paged = (_a = resList[0]) == null ? void 0 : _a.result;
        if (!paged || !paged.items) continue;
        for (let j = 0; j < Math.min(paged.items.length, 6); j += 1) {
          const card = paged.items[j];
          const ct = card.title.toLowerCase();
          const score = ct === normQuery ? 100 : ct.indexOf(normQuery) >= 0 || normQuery.indexOf(ct) >= 0 ? 75 : 40;
          candidates.push({
            card: { ...card, sourceId: card.sourceId || src.id },
            sourceName: src.name,
            matchScore: score,
            isExactIdMatch: false
          });
        }
      } catch {
      }
    }
    candidates.sort((a, b) => b.matchScore - a.matchScore);
    return candidates;
  }
  async refreshWatchlistEpisodes() {
    var _a, _b, _c, _d;
    const prefs = this.storage.getPreferences();
    const list = this.storage.getWatchlist();
    if (!prefs.trackSeriesNewEpisodes) return list;
    let scheduleItems = [];
    if (list.some((item) => item.type === "ANIME")) {
      try {
        const schedule = await fetchWeeklyAnimeSchedule(this.storage);
        scheduleItems = schedule.items.filter((entry) => {
          var _a2;
          return ((_a2 = entry.nextAiringAt) != null ? _a2 : 0) > Date.now();
        });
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
          item.nextAiringEpisode = (_b = (_a = matched.nextAiringEpisode) != null ? _a : item.nextAiringEpisode) != null ? _b : null;
          item.nextAiringAt = (_d = (_c = matched.nextAiringAt) != null ? _c : item.nextAiringAt) != null ? _d : null;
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
      }
    }
    return this.storage.getWatchlist();
  }
};

// service-src/activity.ts
function sessionActivity(manager) {
  let timer;
  let active;
  let pending = false;
  function release() {
    clearTimeout(timer);
    timer = void 0;
    if (active && manager) {
      const previous = active;
      active = void 0;
      try {
        manager.complete(previous, () => {
        });
      } catch {
        console.warn("[webOS] ACTIVITY_COMPLETE_FAILED");
      }
    }
  }
  return (enabled) => {
    if (!enabled) return release();
    if (!manager) return;
    clearTimeout(timer);
    timer = setTimeout(release, 45e3);
    if (active || pending) return;
    pending = true;
    try {
      manager.create("atrisStreamSession", (activity) => {
        pending = false;
        active = activity;
        if (!timer) release();
      });
    } catch {
      pending = false;
      console.warn("[webOS] ACTIVITY_CREATE_FAILED");
    }
  };
}

// service-src/index.ts
var http4 = __toESM(require("http"), 1);

// service-src/cloudSync.ts
var crypto2 = __toESM(require("crypto"), 1);
var SUPABASE_URL = "https://unlvqopiblwmjeeosyoj.supabase.co";
var SUPABASE_ANON_KEY = "sb_publishable_mZ9btJVWDve6r_AT6xBoDA_UHCF0a_t";
var CLOUD_PREF_KEY = "cloudSyncSession";
function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}
function sha256Hex2(input) {
  return crypto2.createHash("sha256").update(input, "utf8").digest("hex");
}
function parseExpiresAtMs(value, expiresIn) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1e3;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof expiresIn === "number" && Number.isFinite(expiresIn)) {
    return Date.now() + expiresIn * 1e3;
  }
  return Date.now() + 3600 * 1e3;
}
function buildProgressKey(p) {
  var _a, _b;
  return `${p.sourceId}:${p.mediaId}:${(_a = p.seasonNumber) != null ? _a : -1}:${(_b = p.episodeNumber) != null ? _b : -1}`;
}
function buildWatchlistKey(w) {
  return `${w.sourceId}:${w.mediaId}`;
}
function normalizeDriverType(raw) {
  const s = String(raw || "JS_PLUGIN").toUpperCase();
  if (s === "JSON_MANIFEST") return "JSON_MANIFEST";
  if (s === "M3U_PLAYLIST") return "M3U_PLAYLIST";
  if (s === "BUILTIN") return "BUILTIN";
  return "JS_PLUGIN";
}
function normalizeMediaType2(raw) {
  const s = String(raw || "MOVIE").toUpperCase();
  if (s === "TV") return "TV";
  if (s === "ANIME") return "ANIME";
  if (s === "LIVE") return "LIVE";
  return "MOVIE";
}
var CloudSyncManager = class {
  storage;
  pendingSecret = null;
  pendingCode = null;
  pendingExpiresAt = 0;
  constructor(storage) {
    this.storage = storage;
  }
  readSession() {
    const prefs = this.storage.getPreferences();
    const raw = prefs[CLOUD_PREF_KEY];
    if (!raw || typeof raw !== "object") return null;
    const obj = raw;
    if (typeof obj.accessToken !== "string" || !obj.accessToken) return null;
    return {
      email: typeof obj.email === "string" ? obj.email : "",
      userId: typeof obj.userId === "string" ? obj.userId : "",
      accessToken: obj.accessToken,
      refreshToken: typeof obj.refreshToken === "string" ? obj.refreshToken : "",
      expiresAt: typeof obj.expiresAt === "number" ? obj.expiresAt : 0,
      lastSyncedAt: typeof obj.lastSyncedAt === "number" ? obj.lastSyncedAt : 0
    };
  }
  writeSession(session) {
    this.storage.savePreferences({
      [CLOUD_PREF_KEY]: session
    });
  }
  baseHeaders(bearerToken) {
    const headers = {
      apikey: SUPABASE_ANON_KEY,
      "Content-Type": "application/json"
    };
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    } else {
      headers.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
    }
    return headers;
  }
  async postJson(pathName, body, bearerToken) {
    const res = await httpRequestRaw(`${SUPABASE_URL}${pathName}`, {
      method: "POST",
      headers: this.baseHeaders(bearerToken),
      body: JSON.stringify(body),
      timeoutMs: 2e4,
      maxBytes: 4 * 1024 * 1024
    });
    const text = res.buffer.toString("utf8").trim();
    const data = text ? safeJsonParse(text, {}) : {};
    return { status: res.status, data };
  }
  getStatus() {
    const session = this.readSession();
    const activePending = this.pendingCode && this.pendingExpiresAt > Date.now() ? { code: this.pendingCode, expiresAt: this.pendingExpiresAt } : null;
    return {
      signedIn: session !== null,
      email: session ? session.email : null,
      userId: session ? session.userId : null,
      lastSyncedAt: session ? session.lastSyncedAt : 0,
      pendingCode: activePending ? activePending.code : null,
      pendingExpiresAt: activePending ? activePending.expiresAt : 0
    };
  }
  async startDeviceLogin(deviceName) {
    const secret = crypto2.randomBytes(32).toString("hex");
    const secretHash = sha256Hex2(secret);
    const { status, data } = await this.postJson("/rest/v1/rpc/create_device_login_code", {
      p_device_secret_hash: secretHash,
      p_device_name: deviceName || "LG webOS TV"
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
  async pollDeviceLogin(code) {
    var _a, _b;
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
      p_device_secret_hash: sha256Hex2(secret)
    });
    if (status < 200 || status >= 300) {
      throw new Error("CLOUD_POLL_FAILED");
    }
    const state = String(data.status || "expired");
    if (state === "pending") {
      return { status: "pending" };
    }
    if (state === "approved" && data.session && typeof data.session === "object") {
      const s = data.session;
      const userObj = s.user && typeof s.user === "object" ? s.user : {};
      const session = {
        accessToken: String(s.access_token || s.accessToken || ""),
        refreshToken: String(s.refresh_token || s.refreshToken || ""),
        expiresAt: parseExpiresAtMs((_a = s.expires_at) != null ? _a : s.expiresAt, (_b = s.expires_in) != null ? _b : s.expiresIn),
        userId: String(userObj.id || s.user_id || s.userId || ""),
        email: String(userObj.email || s.email || ""),
        lastSyncedAt: 0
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
  async signInWithPassword(email, password) {
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      throw new Error("INVALID_ARGUMENTS");
    }
    const { status, data } = await this.postJson("/auth/v1/token?grant_type=password", {
      email: cleanEmail,
      password
    });
    if (status < 200 || status >= 300 || typeof data.access_token !== "string") {
      throw new Error("CLOUD_AUTH_FAILED");
    }
    const userObj = data.user && typeof data.user === "object" ? data.user : {};
    const existing = this.readSession();
    const session = {
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : "",
      expiresAt: parseExpiresAtMs(data.expires_at, data.expires_in),
      userId: String(userObj.id || ""),
      email: String(userObj.email || cleanEmail),
      lastSyncedAt: existing && existing.userId === String(userObj.id || "") ? existing.lastSyncedAt : 0
    };
    this.writeSession(session);
    return this.getStatus();
  }
  signOut() {
    this.pendingSecret = null;
    this.pendingCode = null;
    this.pendingExpiresAt = 0;
    this.writeSession(null);
    return this.getStatus();
  }
  async refreshSessionIfNeeded() {
    const session = this.readSession();
    if (!session) {
      throw new Error("CLOUD_NOT_SIGNED_IN");
    }
    if (session.expiresAt > Date.now() + 6e4) {
      return session;
    }
    if (!session.refreshToken) {
      return session;
    }
    const { status, data } = await this.postJson("/auth/v1/token?grant_type=refresh_token", {
      refresh_token: session.refreshToken
    });
    if (status < 200 || status >= 300 || typeof data.access_token !== "string") {
      throw new Error("CLOUD_REFRESH_FAILED");
    }
    const userObj = data.user && typeof data.user === "object" ? data.user : {};
    const updated = {
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : session.refreshToken,
      expiresAt: parseExpiresAtMs(data.expires_at, data.expires_in),
      userId: String(userObj.id || session.userId),
      email: String(userObj.email || session.email),
      lastSyncedAt: session.lastSyncedAt
    };
    this.writeSession(updated);
    return updated;
  }
  async syncNow() {
    var _a, _b, _c, _d, _e;
    const session = await this.refreshSessionIfNeeded();
    const now = Date.now();
    const localProgress = this.storage.getAllWatchProgress();
    const localWatchlist = this.storage.getWatchlist();
    const localSources = this.storage.getAllSources().filter((s) => !(s.isBuiltIn && s.driverType === "BUILTIN"));
    const localRepos = this.storage.getRepositories().map((r) => r.repository);
    const localCanonical = this.storage.getCanonicalMedia();
    const localLinks = this.storage.getMediaSourceLinks();
    const pushPayload = {
      watchProgress: localProgress.map((p) => {
        var _a2, _b2;
        return {
          key_id: buildProgressKey(p),
          media_id: p.mediaId,
          source_id: p.sourceId,
          type: p.type,
          title: p.title,
          poster_url: p.posterUrl || null,
          season_number: (_a2 = p.seasonNumber) != null ? _a2 : null,
          episode_number: (_b2 = p.episodeNumber) != null ? _b2 : null,
          position_ms: p.positionMs,
          duration_ms: p.durationMs,
          is_completed: Boolean(p.isCompleted),
          canonical_id: p.canonicalId || null,
          updated_at: p.updatedAt || now
        };
      }),
      watchlist: localWatchlist.map((w) => {
        var _a2, _b2, _c2;
        return {
          key_id: buildWatchlistKey(w),
          media_id: w.mediaId,
          source_id: w.sourceId,
          type: w.type,
          title: w.title,
          poster_url: w.posterUrl || null,
          year: (_a2 = w.year) != null ? _a2 : null,
          rating: (_b2 = w.rating) != null ? _b2 : null,
          canonical_id: w.canonicalId || null,
          external_ids_json: w.externalIds ? JSON.stringify(w.externalIds) : null,
          added_at: w.addedAt || now,
          last_checked_at: (_c2 = w.lastCheckedAt) != null ? _c2 : null,
          updated_at: Math.max(w.lastCheckedAt || 0, w.addedAt || 0) || now
        };
      }),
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
        updated_at: s.addedAt || now
      })),
      sourceRepositories: localRepos.map((r) => ({
        url: r.url,
        name: r.name,
        description: r.description || null,
        homepage: r.homepage || null,
        version: r.version || null,
        added_at: r.addedAt || now,
        updated_at: Math.max(r.lastSyncedAt || 0, r.addedAt || 0) || now
      })),
      canonicalMedia: localCanonical.map((c) => {
        var _a2, _b2, _c2, _d2, _e2, _f;
        return {
          canonical_id: c.canonicalId,
          type: c.mediaType,
          title: c.primaryTitle,
          poster_url: c.posterUrl || null,
          year: (_a2 = c.year) != null ? _a2 : null,
          external_ids_json: JSON.stringify({
            anilistId: (_b2 = c.anilistId) != null ? _b2 : null,
            malId: (_c2 = c.malId) != null ? _c2 : null,
            tmdbId: (_d2 = c.tmdbId) != null ? _d2 : null,
            imdbId: (_e2 = c.imdbId) != null ? _e2 : null,
            livechartId: (_f = c.livechartId) != null ? _f : null
          }),
          updated_at: c.updatedAt || now
        };
      }),
      mediaSourceLinks: localLinks.map((l) => ({
        source_id: l.sourceId,
        media_id: l.mediaId,
        canonical_id: l.canonicalId,
        updated_at: l.linkedAt || now
      }))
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
    const remoteProgressRows = Array.isArray(pulled.watchProgress) ? pulled.watchProgress : [];
    const remoteWatchlistRows = Array.isArray(pulled.watchlist) ? pulled.watchlist : [];
    const remoteSourceRows = Array.isArray(pulled.installedSources) ? pulled.installedSources : [];
    const remoteRepoRows = Array.isArray(pulled.sourceRepositories) ? pulled.sourceRepositories : [];
    const remoteCanonicalRows = Array.isArray(pulled.canonicalMedia) ? pulled.canonicalMedia : [];
    const remoteLinkRows = Array.isArray(pulled.mediaSourceLinks) ? pulled.mediaSourceLinks : [];
    const incomingSources = [];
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
        supportedTypes: safeJsonParse(String(r.supported_types_json || "[]"), []),
        languages: safeJsonParse(String(r.languages_json || "[]"), []),
        addedAt: Number(r.added_at || 0),
        repoUrl: typeof r.repo_url === "string" ? r.repo_url : null,
        sha256: typeof r.sha256 === "string" ? r.sha256 : null,
        status: typeof r.status === "string" ? r.status : null,
        playbackMode: typeof r.playback_mode === "string" ? r.playback_mode : null
      });
    }
    const incomingRepos = [];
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
        lastError: null
      });
    }
    const incomingCanonical = [];
    for (let i = 0; i < remoteCanonicalRows.length; i += 1) {
      const r = remoteCanonicalRows[i];
      if (r.deleted_at != null || !r.canonical_id) continue;
      const ext = safeJsonParse(
        typeof r.external_ids_json === "string" ? r.external_ids_json : null,
        null
      );
      incomingCanonical.push({
        canonicalId: String(r.canonical_id),
        mediaType: normalizeMediaType2(r.type),
        primaryTitle: String(r.title || r.canonical_id),
        posterUrl: typeof r.poster_url === "string" ? r.poster_url : null,
        year: typeof r.year === "number" ? r.year : null,
        anilistId: (_a = ext == null ? void 0 : ext.anilistId) != null ? _a : null,
        malId: (_b = ext == null ? void 0 : ext.malId) != null ? _b : null,
        tmdbId: (_c = ext == null ? void 0 : ext.tmdbId) != null ? _c : null,
        imdbId: (_d = ext == null ? void 0 : ext.imdbId) != null ? _d : null,
        livechartId: (_e = ext == null ? void 0 : ext.livechartId) != null ? _e : null,
        updatedAt: Number(r.updated_at || 0)
      });
    }
    const incomingLinks = [];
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
        linkedAt: Number(r.updated_at || 0)
      });
    }
    const incomingProgress = [];
    for (let i = 0; i < remoteProgressRows.length; i += 1) {
      const r = remoteProgressRows[i];
      if (r.deleted_at != null || !r.source_id || !r.media_id) continue;
      incomingProgress.push({
        sourceId: String(r.source_id),
        mediaId: String(r.media_id),
        type: normalizeMediaType2(r.type),
        title: String(r.title || ""),
        posterUrl: typeof r.poster_url === "string" ? r.poster_url : null,
        seasonNumber: typeof r.season_number === "number" ? r.season_number : null,
        episodeNumber: typeof r.episode_number === "number" ? r.episode_number : null,
        positionMs: Number(r.position_ms || 0),
        durationMs: Number(r.duration_ms || 0),
        isCompleted: Boolean(r.is_completed),
        canonicalId: typeof r.canonical_id === "string" ? r.canonical_id : null,
        updatedAt: Number(r.updated_at || 0)
      });
    }
    const incomingWatchlist = [];
    for (let i = 0; i < remoteWatchlistRows.length; i += 1) {
      const r = remoteWatchlistRows[i];
      if (r.deleted_at != null || !r.source_id || !r.media_id) continue;
      const ext = safeJsonParse(
        typeof r.external_ids_json === "string" ? r.external_ids_json : null,
        null
      );
      incomingWatchlist.push({
        sourceId: String(r.source_id),
        mediaId: String(r.media_id),
        type: normalizeMediaType2(r.type),
        title: String(r.title || ""),
        posterUrl: typeof r.poster_url === "string" ? r.poster_url : null,
        year: typeof r.year === "number" ? r.year : null,
        rating: typeof r.rating === "number" ? r.rating : null,
        canonicalId: typeof r.canonical_id === "string" ? r.canonical_id : null,
        externalIds: ext,
        addedAt: Number(r.added_at || 0),
        lastCheckedAt: typeof r.last_checked_at === "number" ? r.last_checked_at : void 0
      });
    }
    const merged = this.storage.mergeIncomingSync({
      sources: incomingSources,
      watchProgress: incomingProgress,
      watchlist: incomingWatchlist,
      repositories: incomingRepos,
      canonicalMedia: incomingCanonical,
      mediaSourceLinks: incomingLinks
    });
    const serverTimeMs = typeof pulled.serverTimeMs === "number" && Number.isFinite(pulled.serverTimeMs) ? pulled.serverTimeMs : now;
    this.writeSession({
      ...session,
      lastSyncedAt: serverTimeMs
    });
    return {
      pushedProgress: localProgress.length,
      pushedWatchlist: localWatchlist.length,
      pushedSources: localSources.length,
      pushedRepositories: localRepos.length,
      pulledSources: merged.pulledSources,
      mergedProgress: merged.mergedProgress,
      mergedWatchlist: merged.mergedWatchlist,
      lastSyncedAt: serverTimeMs
    };
  }
};

// service-src/lanSync.ts
var http2 = __toESM(require("http"), 1);
var os2 = __toESM(require("os"), 1);
function listLocalIpv4Addresses() {
  let ifaces;
  try {
    ifaces = os2.networkInterfaces();
  } catch {
    return [];
  }
  const out = [];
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
function coerceCanonicalMedia(raw) {
  const ext = raw.externalIds && typeof raw.externalIds === "object" ? raw.externalIds : {};
  return {
    canonicalId: String(raw.canonicalId || ""),
    mediaType: String(raw.mediaType || raw.type || "MOVIE").toUpperCase(),
    primaryTitle: String(raw.primaryTitle || raw.title || ""),
    posterUrl: typeof raw.posterUrl === "string" ? raw.posterUrl : null,
    year: typeof raw.year === "number" ? raw.year : null,
    anilistId: typeof raw.anilistId === "number" ? raw.anilistId : typeof ext.anilistId === "number" ? ext.anilistId : null,
    malId: typeof raw.malId === "number" ? raw.malId : typeof ext.malId === "number" ? ext.malId : null,
    tmdbId: typeof raw.tmdbId === "number" ? raw.tmdbId : typeof ext.tmdbId === "number" ? ext.tmdbId : null,
    imdbId: typeof raw.imdbId === "string" ? raw.imdbId : typeof ext.imdbId === "string" ? ext.imdbId : null,
    livechartId: typeof raw.livechartId === "number" ? raw.livechartId : typeof ext.livechartId === "number" ? ext.livechartId : null,
    preferredSourceId: typeof raw.preferredSourceId === "string" ? raw.preferredSourceId : null,
    preferredMediaId: typeof raw.preferredMediaId === "string" ? raw.preferredMediaId : null,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : typeof raw.createdAt === "number" ? raw.createdAt : 0
  };
}
function coerceMediaSourceLink(raw) {
  return {
    sourceId: String(raw.sourceId || ""),
    mediaId: String(raw.mediaId || ""),
    canonicalId: String(raw.canonicalId || ""),
    mediaType: String(raw.mediaType || raw.type || "MOVIE").toUpperCase(),
    sourceTitle: typeof raw.sourceTitle === "string" ? raw.sourceTitle : typeof raw.title === "string" ? raw.title : null,
    matchKind: typeof raw.matchKind === "string" ? raw.matchKind : "manual",
    episodeOffset: typeof raw.episodeOffset === "number" ? raw.episodeOffset : 0,
    linkedAt: typeof raw.linkedAt === "number" ? raw.linkedAt : 0
  };
}
function parseSyncPayload(raw) {
  const canonicalRaw = Array.isArray(raw.canonicalMedia) ? raw.canonicalMedia : [];
  const linkRaw = Array.isArray(raw.mediaSourceLinks) ? raw.mediaSourceLinks : [];
  return {
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    watchProgress: Array.isArray(raw.watchProgress) ? raw.watchProgress : [],
    watchlist: Array.isArray(raw.watchlist) ? raw.watchlist : [],
    repositories: Array.isArray(raw.repositories) ? raw.repositories : [],
    canonicalMedia: canonicalRaw.map(
      (item) => coerceCanonicalMedia(item || {})
    ),
    mediaSourceLinks: linkRaw.map(
      (item) => coerceMediaSourceLink(item || {})
    )
  };
}
async function probePeer(base) {
  for (const prefix of ["/api/v1", "/api"]) {
    const response = await httpRequestRaw(base + prefix + "/info", {
      timeoutMs: 5e3,
      maxRedirects: 0,
      maxBytes: 65536
    });
    if (response.status === 404 && prefix === "/api/v1") continue;
    if (response.status !== 200) throw new Error("LAN_INFO_FAILED");
    const info = JSON.parse(response.buffer.toString("utf8"));
    if (!info || !info.deviceName && info.app !== "AtrisStream") throw new Error("LAN_INFO_FAILED");
    return { endpoint: base + prefix, info };
  }
  throw new Error("LAN_INFO_FAILED");
}
async function peerPost(url, payload, syncToken) {
  const response = await httpRequestRaw(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    syncToken,
    maxRedirects: 0,
    maxBytes: 8 * 1024 * 1024
  });
  if (response.status === 401) throw new Error(syncToken ? "LAN_TOKEN" : "LAN_PIN");
  if (response.status !== 200) throw new Error("LAN_HTTP_" + response.status);
  return JSON.parse(response.buffer.toString("utf8"));
}
var LanSyncManager = class {
  constructor(storage) {
    this.storage = storage;
  }
  server = null;
  port = 0;
  async startServer(preferredPort = 8787) {
    if (!this.server) {
      this.server = http2.createServer((req, res) => {
        this.handleHttp(req, res).catch(() => {
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "application/json" });
          }
          res.end(
            JSON.stringify({
              error: "LAN_REQUEST_FAILED"
            })
          );
        });
      });
      const listenPort = (p) => new Promise((resolve, reject) => {
        const srv = this.server;
        const onErr = (e) => reject(e);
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
  async stopServer() {
    if (!this.server) return;
    await new Promise((resolve) => {
      this.server.close(() => resolve());
    });
    this.server = null;
    this.port = 0;
  }
  getServerInfo() {
    const hosts = listLocalIpv4Addresses();
    return {
      running: Boolean(this.server && this.port > 0),
      deviceName: os2.hostname() || "AtrisStream webOS TV",
      host: hosts[0] || "127.0.0.1",
      hosts,
      port: this.port || 8787,
      pin: this.storage.getSyncPin(),
      version: APP_VERSION
    };
  }
  regeneratePin() {
    this.storage.regenerateSyncPin();
    return this.getServerInfo();
  }
  buildLocalPayload() {
    return {
      sources: this.storage.getAllSources(),
      watchProgress: this.storage.getAllWatchProgress(),
      watchlist: this.storage.getWatchlist(),
      repositories: this.storage.getRepositories().map((r) => r.repository),
      canonicalMedia: this.storage.getCanonicalMedia(),
      mediaSourceLinks: this.storage.getMediaSourceLinks().map((link) => {
        var _a;
        return { ...link, sourceTitle: (_a = link.sourceTitle) != null ? _a : "" };
      })
    };
  }
  async pairWithDevice(host, port, pin) {
    const base = `http://${host.trim()}:${port}`;
    const { endpoint, info } = await probePeer(base);
    const pairResp = await peerPost(endpoint + "/pair", {
      pin: pin.trim(),
      deviceName: os2.hostname() || "AtrisStream webOS TV"
    });
    if (typeof pairResp.token !== "string" || !pairResp.token) throw new Error("LAN_TOKEN");
    const device = {
      id: `${host.trim()}:${port}`,
      name: pairResp.deviceName || info.deviceName || host.trim(),
      host: host.trim(),
      port,
      token: pairResp.token,
      lastSyncedAt: null,
      platform: info.platform || null
    };
    this.storage.upsertPairedDevice(device);
    return device;
  }
  async syncWithDevice(deviceId) {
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
      mediaSourceLinks: parsed.mediaSourceLinks || []
    });
    this.storage.upsertPairedDevice({
      ...dev,
      lastSyncedAt: Date.now()
    });
    return summary;
  }
  async syncAllPairedDevices() {
    const devices = this.storage.getPairedDevices();
    const outcomes = [];
    for (let i = 0; i < devices.length; i += 1) {
      const d = devices[i];
      try {
        const summary = await this.syncWithDevice(d.id);
        outcomes.push({
          deviceId: d.id,
          deviceName: d.name,
          ok: true,
          summary,
          error: null
        });
      } catch (err) {
        outcomes.push({
          deviceId: d.id,
          deviceName: d.name,
          ok: false,
          summary: null,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
    return outcomes;
  }
  async handleHttp(req, res) {
    const method = (req.method || "GET").toUpperCase();
    const pathName = (req.url || "/").split("?")[0].replace(/^\/api\/v1\//, "/api/");
    if (method === "GET" && pathName === "/api/info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          app: "AtrisStream",
          version: APP_VERSION,
          deviceName: os2.hostname() || "AtrisStream webOS TV",
          platform: "webos",
          port: this.port,
          protocol: 1,
          revision: "r3",
          pairRequired: true
        })
      );
      return;
    }
    const bodyStr = await new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on("data", (chunk) => {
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
      const parsed = JSON.parse(bodyStr || "{}");
      if (typeof (parsed == null ? void 0 : parsed.pin) !== "string" || parsed.pin.trim() !== this.storage.getSyncPin()) {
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
          deviceName: os2.hostname() || "AtrisStream webOS TV"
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
      let parsed;
      try {
        parsed = parseSyncPayload(JSON.parse(bodyStr || "{}"));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : "Invalid sync payload"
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
        mediaSourceLinks: parsed.mediaSourceLinks || []
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(this.buildLocalPayload()));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  }
};

// service-src/storage.ts
var fs2 = __toESM(require("fs"), 1);
var os3 = __toESM(require("os"), 1);
var path2 = __toESM(require("path"), 1);
var crypto3 = __toESM(require("crypto"), 1);
var DEFAULT_PREFERENCES = {
  language: "tr",
  accentTheme: "cyan",
  preferredQuality: "1080p",
  preferredSubtitleLang: "tr",
  subtitleAppearance: {
    fontSizeSp: 24,
    textColorArgb: 4294967295,
    backgroundColorArgb: 2147483648,
    edgeType: 1
  },
  primaryMovieSourceId: null,
  primaryTvSourceId: null,
  primaryAnimeSourceId: null,
  trackSeriesNewEpisodes: true,
  lastPastedSourceUrl: null,
  categoryOrder: null,
  defaultCategory: null,
  hasSeenCategoryOrderHint: false
};
function generatePin() {
  const num = crypto3.randomInt ? crypto3.randomInt(1e5, 1e6) : Math.floor(1e5 + Math.random() * 9e5);
  return String(num);
}
function resolveDefaultDataDir() {
  if (process.env.ATRIS_WEBOS_DATA_DIR && process.env.ATRIS_WEBOS_DATA_DIR.trim()) {
    return process.env.ATRIS_WEBOS_DATA_DIR.trim();
  }
  const home = os3.homedir();
  if (!home) throw new Error("STORAGE_UNAVAILABLE");
  return path2.join(home, ".atrisstream-webos");
}
function watchProgressKey(p) {
  var _a, _b;
  return `${p.sourceId}::${p.mediaId}::${(_a = p.seasonNumber) != null ? _a : ""}::${(_b = p.episodeNumber) != null ? _b : ""}`;
}
function deriveCanonicalId(mediaType, title, ext, fallbackSourceId, fallbackMediaId) {
  if (ext == null ? void 0 : ext.anilistId) return `anilist:${ext.anilistId}`;
  if (ext == null ? void 0 : ext.malId) return `mal:${ext.malId}`;
  if (ext == null ? void 0 : ext.tmdbId) return `tmdb:${mediaType.toLowerCase()}:${ext.tmdbId}`;
  if (ext == null ? void 0 : ext.imdbId) return `imdb:${ext.imdbId.trim().toLowerCase()}`;
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug ? `title:${mediaType.toLowerCase()}:${slug}` : `src:${fallbackSourceId}:${fallbackMediaId}`;
}
var ServiceStorage = class {
  filePath;
  state;
  get checkpointPath() {
    return this.filePath + ".progress";
  }
  constructor(dataDir) {
    const dir = dataDir || resolveDefaultDataDir();
    fs2.mkdirSync(dir, { recursive: true });
    this.filePath = path2.join(dir, "atrisstream-tv-state.json");
    this.state = this.loadFromDisk();
  }
  createEmptyState() {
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
        subtitleAppearance: { ...DEFAULT_PREFERENCES.subtitleAppearance }
      },
      defaultRepoSeeded: false
    };
  }
  loadFromDisk() {
    var _a;
    try {
      if (!fs2.existsSync(this.filePath)) {
        return this.createEmptyState();
      }
      const raw = fs2.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed.revision && fs2.existsSync(this.checkpointPath)) {
        const delta = JSON.parse(fs2.readFileSync(this.checkpointPath, "utf8"));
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
        syncServerPin: typeof parsed.syncServerPin === "string" && /^\d{6}$/.test(parsed.syncServerPin) ? parsed.syncServerPin : base.syncServerPin,
        authorizedSyncTokens: Array.isArray(parsed.authorizedSyncTokens) ? parsed.authorizedSyncTokens.slice(-32) : [],
        preferences: {
          ...base.preferences,
          ...parsed.preferences || {},
          subtitleAppearance: {
            ...base.preferences.subtitleAppearance,
            ...((_a = parsed.preferences) == null ? void 0 : _a.subtitleAppearance) || {}
          }
        },
        defaultRepoSeeded: Boolean(parsed.defaultRepoSeeded)
      };
    } catch {
      throw new Error("STORAGE_UNAVAILABLE");
    }
  }
  flush(checkpoint = false) {
    const small = checkpoint && !!this.state.revision;
    const destination = small ? this.checkpointPath : this.filePath;
    const tmpPath = `${destination}.${process.pid}.tmp`;
    try {
      if (!small) this.state.revision = crypto3.randomBytes(12).toString("hex");
      const data = small ? { revision: this.state.revision, watchProgress: this.state.watchProgress } : this.state;
      fs2.writeFileSync(tmpPath, JSON.stringify(data), "utf8");
      fs2.renameSync(tmpPath, destination);
      if (!small && fs2.existsSync(this.checkpointPath)) {
        try {
          fs2.unlinkSync(this.checkpointPath);
        } catch {
        }
      }
    } catch {
      this.state = this.loadFromDisk();
      throw new Error("STORAGE_UNAVAILABLE");
    }
  }
  isDefaultRepoSeeded() {
    return Boolean(this.state.defaultRepoSeeded);
  }
  setDefaultRepoSeeded(seeded) {
    this.state.defaultRepoSeeded = seeded;
    this.flush();
  }
  getAllSources() {
    return this.state.sources.slice();
  }
  getEnabledSources() {
    return this.state.sources.filter((s) => s.enabled);
  }
  getSourceById(id) {
    return this.state.sources.find((s) => s.id === id);
  }
  upsertSource(source) {
    const idx = this.state.sources.findIndex((s) => s.id === source.id);
    if (idx >= 0) {
      this.state.sources[idx] = source;
    } else {
      this.state.sources.push(source);
    }
    this.flush();
  }
  setSourceEnabled(id, enabled) {
    const src = this.state.sources.find((s) => s.id === id);
    if (src) {
      src.enabled = enabled;
      this.flush();
    }
  }
  removeSource(id) {
    const before = this.state.sources.length;
    this.state.sources = this.state.sources.filter((s) => s.id !== id);
    if (this.state.sources.length !== before) {
      this.flush();
      return true;
    }
    return false;
  }
  getRepositories() {
    return this.state.repositories.map((r) => ({
      repository: { ...r.repository },
      cachedIndexJson: r.cachedIndexJson
    }));
  }
  getRepositoryByUrl(url) {
    const entry = this.state.repositories.find((r) => r.repository.url === url);
    if (!entry) return void 0;
    return {
      repository: { ...entry.repository },
      cachedIndexJson: entry.cachedIndexJson
    };
  }
  upsertRepository(repository, cachedIndexJson) {
    const idx = this.state.repositories.findIndex((r) => r.repository.url === repository.url);
    const record = {
      repository,
      cachedIndexJson: cachedIndexJson !== void 0 ? cachedIndexJson : void 0
    };
    if (idx >= 0) {
      this.state.repositories[idx] = {
        repository,
        cachedIndexJson: cachedIndexJson !== void 0 ? cachedIndexJson : this.state.repositories[idx].cachedIndexJson
      };
    } else {
      this.state.repositories.push(record);
    }
    this.flush();
  }
  removeRepository(url, removeInstalledSources) {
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
  getAllWatchProgress() {
    return this.state.watchProgress.slice();
  }
  getContinueWatching(limit = 20) {
    const byMedia = /* @__PURE__ */ new Map();
    const sorted = this.state.watchProgress.slice().sort((a, b) => b.updatedAt - a.updatedAt);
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
  getLatestProgress(sourceId, mediaId) {
    const list = this.state.watchProgress.filter((p) => p.sourceId === sourceId && p.mediaId === mediaId).sort((a, b) => b.updatedAt - a.updatedAt);
    return list[0] || null;
  }
  getProgressForMedia(sourceId, mediaId) {
    return this.state.watchProgress.filter(
      (p) => p.sourceId === sourceId && p.mediaId === mediaId
    );
  }
  upsertWatchProgress(progress, checkpoint = false) {
    var _a;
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
        wl.lastWatchedSeason = (_a = progress.seasonNumber) != null ? _a : 1;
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
  markWatchProgressCompleted(sourceId, mediaId, seasonNumber, episodeNumber) {
    const existing = this.state.watchProgress.find(
      (p) => {
        var _a, _b;
        return p.sourceId === sourceId && p.mediaId === mediaId && ((_a = p.seasonNumber) != null ? _a : null) === (seasonNumber != null ? seasonNumber : null) && ((_b = p.episodeNumber) != null ? _b : null) === (episodeNumber != null ? episodeNumber : null);
      }
    );
    if (existing) {
      existing.isCompleted = true;
      existing.updatedAt = Date.now();
      this.flush();
    }
  }
  setEpisodeCompleted(params) {
    var _a, _b;
    const existing = this.state.watchProgress.find(
      (p) => {
        var _a2, _b2, _c, _d;
        return p.sourceId === params.sourceId && p.mediaId === params.mediaId && ((_a2 = p.seasonNumber) != null ? _a2 : null) === ((_b2 = params.seasonNumber) != null ? _b2 : null) && ((_c = p.episodeNumber) != null ? _c : null) === ((_d = params.episodeNumber) != null ? _d : null);
      }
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
        seasonNumber: (_a = params.seasonNumber) != null ? _a : null,
        episodeNumber: (_b = params.episodeNumber) != null ? _b : null,
        positionMs: 1,
        durationMs: 1,
        updatedAt: Date.now(),
        isCompleted: true
      });
    }
    this.flush();
  }
  deleteWatchProgress(sourceId, mediaId, seasonNumber, episodeNumber) {
    const key = watchProgressKey({ sourceId, mediaId, seasonNumber, episodeNumber });
    const next = this.state.watchProgress.filter((p) => watchProgressKey(p) !== key);
    if (next.length !== this.state.watchProgress.length) {
      this.state.watchProgress = next;
      this.flush();
    }
  }
  removeFromContinueWatching(sourceId, mediaId) {
    var _a, _b;
    const canonicalId = ((_a = this.state.mediaSourceLinks.find(
      (l) => l.sourceId === sourceId && l.mediaId === mediaId
    )) == null ? void 0 : _a.canonicalId) || ((_b = this.state.watchProgress.find(
      (p) => p.sourceId === sourceId && p.mediaId === mediaId && Boolean(p.canonicalId)
    )) == null ? void 0 : _b.canonicalId) || null;
    const next = this.state.watchProgress.filter(
      (p) => p.isCompleted || !(p.sourceId === sourceId && p.mediaId === mediaId || canonicalId !== null && p.canonicalId === canonicalId)
    );
    if (next.length !== this.state.watchProgress.length) {
      this.state.watchProgress = next;
      this.flush();
    }
  }
  getWatchlist() {
    return this.state.watchlist.slice().sort((a, b) => {
      const aNew = a.hasNewEpisode ? 1 : 0;
      const bNew = b.hasNewEpisode ? 1 : 0;
      if (aNew !== bNew) return bNew - aNew;
      return b.addedAt - a.addedAt;
    });
  }
  isSavedToWatchlist(sourceId, mediaId) {
    return this.state.watchlist.some(
      (w) => w.sourceId === sourceId && w.mediaId === mediaId
    );
  }
  toggleWatchlist(item) {
    var _a;
    let idx = this.state.watchlist.findIndex(
      (w) => w.sourceId === item.sourceId && w.mediaId === item.mediaId
    );
    if (idx < 0 && item.sourceId === "anilist" && ((_a = item.externalIds) == null ? void 0 : _a.anilistId)) {
      idx = this.state.watchlist.findIndex(
        (w) => {
          var _a2, _b;
          return w.type === "ANIME" && ((_a2 = w.externalIds) == null ? void 0 : _a2.anilistId) === ((_b = item.externalIds) == null ? void 0 : _b.anilistId);
        }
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
  upsertWatchlistItem(item) {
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
  getCanonicalMedia() {
    return this.state.canonicalMedia.slice();
  }
  getMediaSourceLinks(sourceId, mediaId) {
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
  switchMediaSource(params) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j;
    const now = Date.now();
    const existingFromLink = this.state.mediaSourceLinks.find(
      (l) => l.sourceId === params.fromSourceId && l.mediaId === params.fromMediaId
    );
    const canonicalId = (existingFromLink == null ? void 0 : existingFromLink.canonicalId) || deriveCanonicalId(
      params.mediaType,
      params.toTitle,
      params.externalIds,
      params.toSourceId,
      params.toMediaId
    );
    const cmIdx = this.state.canonicalMedia.findIndex((c) => c.canonicalId === canonicalId);
    const cmRecord = {
      canonicalId,
      mediaType: params.mediaType,
      primaryTitle: params.toTitle,
      posterUrl: params.toPosterUrl || null,
      anilistId: (_b = (_a = params.externalIds) == null ? void 0 : _a.anilistId) != null ? _b : null,
      malId: (_d = (_c = params.externalIds) == null ? void 0 : _c.malId) != null ? _d : null,
      tmdbId: (_f = (_e = params.externalIds) == null ? void 0 : _e.tmdbId) != null ? _f : null,
      imdbId: (_h = (_g = params.externalIds) == null ? void 0 : _g.imdbId) != null ? _h : null,
      livechartId: (_j = (_i = params.externalIds) == null ? void 0 : _i.livechartId) != null ? _j : null,
      preferredSourceId: params.toSourceId,
      preferredMediaId: params.toMediaId,
      updatedAt: now
    };
    if (cmIdx >= 0) this.state.canonicalMedia[cmIdx] = cmRecord;
    else this.state.canonicalMedia.push(cmRecord);
    const upsertLink = (srcId, mId, title) => {
      const idx = this.state.mediaSourceLinks.findIndex(
        (l) => l.sourceId === srcId && l.mediaId === mId
      );
      const rec = {
        sourceId: srcId,
        mediaId: mId,
        canonicalId,
        mediaType: params.mediaType,
        sourceTitle: title || null,
        matchKind: "manual",
        episodeOffset: 0,
        linkedAt: now
      };
      if (idx >= 0) this.state.mediaSourceLinks[idx] = rec;
      else this.state.mediaSourceLinks.push(rec);
    };
    upsertLink(params.fromSourceId, params.fromMediaId, params.toTitle);
    upsertLink(params.toSourceId, params.toMediaId, params.toTitle);
    const fromProg = this.state.watchProgress.filter(
      (p) => p.sourceId === params.fromSourceId && p.mediaId === params.fromMediaId
    );
    let migratedProgressCount = 0;
    for (let i = 0; i < fromProg.length; i += 1) {
      const p = fromProg[i];
      const copied = {
        ...p,
        sourceId: params.toSourceId,
        mediaId: params.toMediaId,
        title: params.toTitle,
        posterUrl: params.toPosterUrl || p.posterUrl || null,
        canonicalId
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
        canonicalId
      };
      watchlistUpdated = true;
    }
    this.flush();
    return {
      canonicalId,
      newSourceId: params.toSourceId,
      newMediaId: params.toMediaId,
      migratedProgressCount,
      watchlistUpdated
    };
  }
  getPreferences() {
    return {
      ...this.state.preferences,
      subtitleAppearance: { ...this.state.preferences.subtitleAppearance },
      categoryOrder: Array.isArray(this.state.preferences.categoryOrder) ? [...this.state.preferences.categoryOrder] : null
    };
  }
  savePreferences(prefs) {
    this.state.preferences = {
      ...this.state.preferences,
      ...prefs,
      subtitleAppearance: {
        ...this.state.preferences.subtitleAppearance,
        ...prefs.subtitleAppearance || {}
      }
    };
    this.flush();
    return this.getPreferences();
  }
  getSyncPin() {
    return this.state.syncServerPin;
  }
  regenerateSyncPin() {
    this.state.syncServerPin = generatePin();
    this.flush();
    return this.state.syncServerPin;
  }
  isAuthorizedSyncToken(token) {
    if (!token) return false;
    return this.state.authorizedSyncTokens.indexOf(token) >= 0;
  }
  issueSyncToken() {
    const token = crypto3.randomBytes(24).toString("hex");
    this.state.authorizedSyncTokens.push(token);
    if (this.state.authorizedSyncTokens.length > 32) {
      this.state.authorizedSyncTokens = this.state.authorizedSyncTokens.slice(-32);
    }
    this.flush();
    return token;
  }
  getPairedDevices() {
    return this.state.pairedDevices.slice();
  }
  upsertPairedDevice(device) {
    const idx = this.state.pairedDevices.findIndex((d) => d.id === device.id);
    if (idx >= 0) {
      this.state.pairedDevices[idx] = device;
    } else {
      this.state.pairedDevices.push(device);
    }
    this.flush();
  }
  removePairedDevice(id) {
    this.state.pairedDevices = this.state.pairedDevices.filter((d) => d.id !== id);
    this.flush();
  }
  mergeIncomingSync(incoming) {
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
      } else if (compareSemver(rem.version, loc.version) > 0 || compareSemver(rem.version, loc.version) === 0 && rem.addedAt > loc.addedAt) {
        const idx = this.state.sources.findIndex((s) => s.id === rem.id);
        this.state.sources[idx] = {
          ...rem,
          rawConfig: rem.rawConfig || loc.rawConfig || null,
          sha256: rem.sha256 || loc.sha256 || null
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
          ...remRepo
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
        const shouldTake = rem.updatedAt > loc.updatedAt || rem.updatedAt === loc.updatedAt && rem.isCompleted && !loc.isCompleted;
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
      mergedWatchlist
    };
  }
};

// service-src/streamProxy.ts
var crypto4 = __toESM(require("crypto"), 1);
var http3 = __toESM(require("http"), 1);
var zlib2 = __toESM(require("zlib"), 1);
var import_url2 = require("url");
var MAX_REGISTRY_SIZE = 48;
var MAX_SNIFFED_HLS_BYTES = 2 * 1024 * 1024;
var XOR_KEY_HEADER = "x-atris-playlist-xor-key";
function findHeaderCaseInsensitive(headers, targetLower) {
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === targetLower) {
      return headers[keys[i]];
    }
  }
  return void 0;
}
function decodeBase64StrippingWhitespace(raw) {
  const cleaned = (raw || "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!cleaned) return null;
  try {
    return Buffer.from(cleaned, "base64");
  } catch {
    return null;
  }
}
function maybeDecryptHlsPlaylist(playlistText, customHeaders) {
  if ((playlistText || "").trimLeft().indexOf("#EXTM3U") === 0) {
    return playlistText;
  }
  const keyB64 = findHeaderCaseInsensitive(customHeaders, XOR_KEY_HEADER);
  if (!keyB64) return playlistText;
  const keyBuf = decodeBase64StrippingWhitespace(keyB64);
  if (!keyBuf || keyBuf.length === 0) return playlistText;
  const cipherBuf = decodeBase64StrippingWhitespace(playlistText);
  if (!cipherBuf || cipherBuf.length === 0) return playlistText;
  for (let i = 0; i < cipherBuf.length; i += 1) {
    cipherBuf[i] ^= keyBuf[i % keyBuf.length];
  }
  const decoded = cipherBuf.toString("utf8");
  return decoded.trimLeft().indexOf("#EXTM3U") === 0 ? decoded : playlistText;
}
function isHlsHeaderOrUrl(url, contentType) {
  const ct = (contentType || "").toLowerCase();
  if (ct.indexOf("mpegurl") >= 0 || ct.indexOf("m3u8") >= 0) return true;
  const pathPart = url.split("?")[0].split("#")[0].toLowerCase();
  return pathPart.slice(-5) === ".m3u8";
}
var BINARY_SEGMENT_SUFFIXES = [
  ".ts",
  ".png",
  ".jpg",
  ".jpeg",
  ".mp4",
  ".m4s",
  ".aac",
  ".vtt",
  ".srt",
  ".key",
  ".webp"
];
function hasBinarySegmentSuffix(url) {
  const pathPart = url.split("?")[0].split("#")[0].toLowerCase();
  for (let i = 0; i < BINARY_SEGMENT_SUFFIXES.length; i += 1) {
    const ext = BINARY_SEGMENT_SUFFIXES[i];
    if (pathPart.slice(-ext.length) === ext) return true;
  }
  return false;
}
function isPlaylistMimeOrUrl(url, contentType) {
  if (isHlsHeaderOrUrl(url, contentType)) return true;
  const ct = (contentType || "").toLowerCase();
  if (ct.indexOf("text/plain") >= 0) return true;
  if (ct.indexOf("octet-stream") >= 0 && !hasBinarySegmentSuffix(url)) return true;
  return false;
}
function shouldSniffPayload(url, contentType, contentLength) {
  if (contentLength !== void 0 && contentLength > MAX_SNIFFED_HLS_BYTES) {
    return false;
  }
  const ct = (contentType || "").toLowerCase();
  if (ct.indexOf("video/") === 0 || ct.indexOf("audio/") === 0 || ct.indexOf("image/") === 0) {
    return false;
  }
  if (isHlsHeaderOrUrl(url, contentType)) return true;
  if (hasBinarySegmentSuffix(url)) return false;
  return true;
}
function looksLikeHlsMagic(buf) {
  const slice = buf.length >= 3 && buf[0] === 239 && buf[1] === 187 && buf[2] === 191 ? buf.slice(3) : buf;
  return slice.toString("utf8", 0, Math.min(slice.length, 64)).trimLeft().indexOf("#EXTM3U") === 0;
}
function rewriteM3u8Manifest(manifestText, baseUrl, token, proxyBaseUrl, streamId) {
  const sidParam = streamId ? `&sid=${encodeURIComponent(streamId)}` : "";
  const lines = manifestText.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.charAt(0) === "#") {
      const rewrittenTag = line.replace(/URI="([^"]+)"/gi, (_m, rawUri) => {
        try {
          const abs = new import_url2.URL(rawUri, baseUrl).toString();
          const proxied = `${proxyBaseUrl}/proxy-asset?token=${encodeURIComponent(token)}${sidParam}&u=${encodeURIComponent(abs)}`;
          return `URI="${proxied}"`;
        } catch {
          return `URI="${rawUri}"`;
        }
      });
      out.push(rewrittenTag);
      continue;
    }
    try {
      const abs = new import_url2.URL(trimmed, baseUrl).toString();
      out.push(
        `${proxyBaseUrl}/proxy-asset?token=${encodeURIComponent(token)}${sidParam}&u=${encodeURIComponent(abs)}`
      );
    } catch {
      out.push(line);
    }
  }
  return out.join("\n");
}
function pad2(n) {
  return n.length < 2 ? `0${n}` : n;
}
function padMs(ms) {
  const digits = ms.replace(/\D/g, "");
  if (!digits) return "000";
  if (digits.length === 1) return `${digits}00`;
  if (digits.length === 2) return `${digits}0`;
  return digits.slice(0, 3);
}
function normalizeVttTimestampToken(token) {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const fourPart = /^(\d{1,2}):(\d{1,2}):(\d{1,2}):(\d{1,3})$/.exec(trimmed);
  if (fourPart) {
    return `${pad2(fourPart[1])}:${pad2(fourPart[2])}:${pad2(fourPart[3])}.${padMs(fourPart[4])}`;
  }
  const normalized = trimmed.replace(",", ".");
  const dotIdx = normalized.indexOf(".");
  const hms = dotIdx >= 0 ? normalized.slice(0, dotIdx) : normalized;
  const msRaw = dotIdx >= 0 ? normalized.slice(dotIdx + 1) : "000";
  const parts = hms.split(":");
  let hh;
  let mm;
  let ss;
  if (parts.length === 2) {
    hh = "00";
    mm = parts[0].trim();
    ss = parts[1].trim();
  } else if (parts.length === 3) {
    hh = parts[0].trim();
    mm = parts[1].trim();
    ss = parts[2].trim();
  } else {
    return null;
  }
  if (!/^\d+$/.test(hh) || !/^\d+$/.test(mm) || !/^\d+$/.test(ss)) {
    return null;
  }
  if (dotIdx >= 0 && !/^\d+$/.test(msRaw.trim())) {
    return null;
  }
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}.${padMs(msRaw)}`;
}
function convertTimestampLine(line) {
  const arrowIdx = line.indexOf("-->");
  if (arrowIdx < 0) return line;
  const left = line.slice(0, arrowIdx).trim();
  const right = line.slice(arrowIdx + 3).trim();
  const wsMatch = /\s/.exec(right);
  const endTok = wsMatch ? right.slice(0, wsMatch.index) : right;
  const rest = wsMatch ? right.slice(wsMatch.index).trim() : "";
  const start = normalizeVttTimestampToken(left);
  const end = normalizeVttTimestampToken(endTok);
  if (start && end) {
    return rest ? `${start} --> ${end} ${rest}` : `${start} --> ${end}`;
  }
  return line.replace(/(\d),(\d)/g, "$1.$2").replace(/\s*-->\s*/g, " --> ");
}
function stripAssOverrides(line) {
  return line.replace(/\{\\[^}]*\}/g, "");
}
function isHtmlOrNonSubtitlePayload(rawText, contentType) {
  const ct = (contentType || "").toLowerCase();
  if (ct.indexOf("text/html") >= 0 || ct.indexOf("application/xhtml+xml") >= 0) {
    return true;
  }
  const head = (rawText || "").replace(/^\uFEFF/, "").trimStart().slice(0, 512).toLowerCase();
  if (/^(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>]|<script[\s>]|<title[\s>]|<meta[\s>]|<h1[\s>])/.test(
    head
  )) {
    return true;
  }
  if ((head.indexOf("<html") >= 0 || head.indexOf("<!doctype html") >= 0) && rawText.indexOf("-->") < 0 && rawText.indexOf("Dialogue:") < 0) {
    return true;
  }
  if (head.charAt(0) === "{" && rawText.indexOf("-->") < 0 && rawText.indexOf("Dialogue:") < 0) {
    return true;
  }
  return false;
}
function convertSubtitleToVtt(raw, format) {
  const cleaned = (raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (cleaned.indexOf("WEBVTT") === 0) {
    const lines = cleaned.split("\n");
    const out = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.indexOf("-->") >= 0) {
        out.push(convertTimestampLine(line.trim()));
      } else {
        out.push(stripAssOverrides(line));
      }
    }
    return `${out.join("\n")}
`;
  }
  const looksLikeAss = format === "ASS" || cleaned.indexOf("[Script Info]") >= 0 || cleaned.indexOf("[Events]") >= 0 || cleaned.indexOf("Dialogue:") >= 0;
  if (looksLikeAss) {
    const lines = cleaned.split("\n");
    const cues = [];
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i].trim();
      if (l.indexOf("Dialogue:") !== 0) continue;
      const parts = l.slice("Dialogue:".length).split(",");
      if (parts.length < 10) continue;
      const start = formatAssTime(parts[1].trim());
      const end = formatAssTime(parts[2].trim());
      const text = parts.slice(9).join(",").replace(/\{[^}]*\}/g, "").replace(/\\N/g, "\n").replace(/\\n/g, "\n").trim();
      if (text) {
        cues.push(`${start} --> ${end}
${text}`);
      }
    }
    return `WEBVTT

${cues.join("\n\n")}
`;
  }
  if (format === "SRT" || cleaned.indexOf("-->") >= 0) {
    const lines = cleaned.split("\n");
    const out = ["WEBVTT", ""];
    let inCue = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        if (inCue) {
          out.push("");
          inCue = false;
        }
        continue;
      }
      if (/^\d+$/.test(trimmed) && i + 1 < lines.length && lines[i + 1].indexOf("-->") >= 0) {
        if (inCue) {
          out.push("");
          inCue = false;
        }
        continue;
      }
      if (line.indexOf("-->") >= 0) {
        if (inCue && out[out.length - 1] !== "") {
          out.push("");
        }
        out.push(convertTimestampLine(trimmed));
        inCue = true;
      } else {
        const cleanLine = stripAssOverrides(line);
        if (cleanLine.trim()) {
          out.push(cleanLine);
          inCue = true;
        }
      }
    }
    if (out[out.length - 1] !== "") {
      out.push("");
    }
    return out.join("\n");
  }
  return `WEBVTT

${stripAssOverrides(cleaned)}
`;
}
function formatAssTime(ts) {
  const m = /^(\d+):(\d{2}):(\d{2})[.,](\d{2})$/.exec(ts);
  if (!m) return ts;
  const h = m[1].length < 2 ? `0${m[1]}` : m[1];
  return `${h}:${m[2]}:${m[3]}.${m[4]}0`;
}
var LocalStreamProxy = class {
  token;
  streams = /* @__PURE__ */ new Map();
  streamOrder = [];
  subtitles = /* @__PURE__ */ new Map();
  subtitleOrder = [];
  server = null;
  port = 0;
  constructor() {
    this.token = crypto4.randomBytes(16).toString("hex");
  }
  starting;
  ensureStarted() {
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = void 0;
      });
    }
    return this.starting;
  }
  async start() {
    if (this.server && this.port > 0) {
      return this.port;
    }
    this.server = http3.createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(502, {
            "Content-Type": "text/plain; charset=utf-8",
            "Access-Control-Allow-Origin": "*"
          });
        }
        res.end(err instanceof Error ? err.message : "Proxy error");
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        const addr = this.server.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolve();
      });
    });
    return this.port;
  }
  getPort() {
    return this.port;
  }
  getBaseUrl() {
    return `http://127.0.0.1:${this.port}`;
  }
  registerStream(url, headers) {
    const id = crypto4.randomBytes(10).toString("hex");
    this.streams.set(id, { url, headers: headers || {} });
    this.streamOrder.push(id);
    if (this.streamOrder.length > MAX_REGISTRY_SIZE) {
      const oldest = this.streamOrder.shift();
      if (oldest) this.streams.delete(oldest);
    }
    return `${this.getBaseUrl()}/stream/${id}?token=${encodeURIComponent(this.token)}`;
  }
  registerSubtitle(url, headers, format) {
    const id = crypto4.randomBytes(10).toString("hex");
    this.subtitles.set(id, { url, headers: headers || {}, format });
    this.subtitleOrder.push(id);
    if (this.subtitleOrder.length > MAX_REGISTRY_SIZE) {
      const oldest = this.subtitleOrder.shift();
      if (oldest) this.subtitles.delete(oldest);
    }
    return `${this.getBaseUrl()}/subtitle/${id}.vtt?token=${encodeURIComponent(this.token)}`;
  }
  registerInlineSubtitle(content, format) {
    const id = crypto4.randomBytes(10).toString("hex");
    this.subtitles.set(id, {
      url: "",
      inlineContent: content,
      headers: {},
      format
    });
    this.subtitleOrder.push(id);
    if (this.subtitleOrder.length > MAX_REGISTRY_SIZE) {
      const oldest = this.subtitleOrder.shift();
      if (oldest) this.subtitles.delete(oldest);
    }
    return `${this.getBaseUrl()}/subtitle/${id}.vtt?token=${encodeURIComponent(this.token)}`;
  }
  async stop() {
    if (!this.server) return;
    await new Promise((resolve) => {
      this.server.close(() => resolve());
    });
    this.server = null;
    this.port = 0;
  }
  setCorsHeaders(res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Type, Content-Length, Content-Range, Accept-Ranges"
    );
  }
  async handleRequest(req, res) {
    var _a;
    this.setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const reqUrl = new import_url2.URL(req.url || "/", `http://127.0.0.1:${this.port || 80}`);
    const token = reqUrl.searchParams.get("token");
    if (token !== this.token) {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end("Unauthorized");
      return;
    }
    const pathName = reqUrl.pathname;
    if (pathName.indexOf("/stream/") === 0) {
      const id = pathName.slice("/stream/".length);
      const item = this.streams.get(id);
      if (!item) {
        res.writeHead(404);
        res.end("Stream not found");
        return;
      }
      await this.proxyTarget(item.url, item.headers, req, res, id);
      return;
    }
    if (pathName === "/proxy-asset") {
      const rawTarget = reqUrl.searchParams.get("u") || "";
      if (!rawTarget) {
        res.writeHead(400);
        res.end("Missing url");
        return;
      }
      const sid = reqUrl.searchParams.get("sid") || void 0;
      const streamHeaders = sid ? ((_a = this.streams.get(sid)) == null ? void 0 : _a.headers) || {} : {};
      await this.proxyTarget(rawTarget, streamHeaders, req, res, sid);
      return;
    }
    if (pathName.indexOf("/subtitle/") === 0) {
      const rawId = pathName.slice("/subtitle/".length);
      const id = rawId.slice(-4) === ".vtt" ? rawId.slice(0, -4) : rawId;
      const sub = this.subtitles.get(id);
      if (!sub) {
        res.writeHead(404);
        res.end("Subtitle not found");
        return;
      }
      let rawText = sub.inlineContent || "";
      if (!rawText && sub.url) {
        const fetched = await this.fetchSubtitleWithFallback(sub.url, sub.headers || {});
        if (!fetched.ok) {
          res.writeHead(502, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store"
          });
          res.end(fetched.isHtml ? "Upstream returned HTML instead of subtitle" : "Subtitle fetch failed");
          return;
        }
        rawText = fetched.text;
      } else if (rawText && isHtmlOrNonSubtitlePayload(rawText)) {
        res.writeHead(502, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store"
        });
        res.end("Upstream returned HTML instead of subtitle");
        return;
      }
      const vtt = convertSubtitleToVtt(rawText, sub.format);
      res.writeHead(200, {
        "Content-Type": "text/vtt; charset=utf-8",
        "Cache-Control": "no-store"
      });
      res.end(vtt);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  }
  async proxyTarget(targetUrl, customHeaders, req, res, streamId) {
    const incomingRange = typeof req.headers.range === "string" ? req.headers.range : void 0;
    const upstreamHeaders = mergeRequestHeaders(
      customHeaders,
      incomingRange ? { Range: incomingRange } : {}
    );
    const isHead = (req.method || "GET").toUpperCase() === "HEAD";
    const opened = await httpOpenStream(targetUrl, {
      method: isHead ? "HEAD" : "GET",
      headers: upstreamHeaders,
      timeoutMs: 2e4,
      // Only request gzip for text/playlists if not streaming binary range
      acceptEncoding: incomingRange ? "identity" : "gzip, deflate"
    });
    const contentType = opened.headers["content-type"];
    const contentLengthHeader = opened.headers["content-length"];
    const contentLength = contentLengthHeader && /^\d+$/.test(contentLengthHeader) ? Number(contentLengthHeader) : void 0;
    const isOk = opened.status >= 200 && opened.status < 300;
    const encoding = (opened.headers["content-encoding"] || "").toLowerCase();
    if (!isHead && isOk && !incomingRange && shouldSniffPayload(opened.finalUrl, contentType, contentLength)) {
      const chunks = [];
      let total = 0;
      let exceeded = false;
      const playlistCandidate = isPlaylistMimeOrUrl(opened.finalUrl, contentType);
      await new Promise((resolve, reject) => {
        const stream = opened.stream;
        stream.on("data", (chunk) => {
          total += chunk.length;
          chunks.push(chunk);
          if (total > 64 * 1024 && !playlistCandidate && !looksLikeHlsMagic(chunks[0])) {
            exceeded = true;
            stream.pause();
            resolve();
            return;
          }
          if (total > MAX_SNIFFED_HLS_BYTES) {
            exceeded = true;
            stream.pause();
            resolve();
          }
        });
        stream.on("end", resolve);
        stream.on("error", reject);
      });
      const firstJoined = Buffer.concat(chunks);
      if (!exceeded) {
        let plainBuf = firstJoined;
        try {
          if (encoding.indexOf("gzip") >= 0) plainBuf = zlib2.gunzipSync(firstJoined);
          else if (encoding.indexOf("deflate") >= 0) plainBuf = zlib2.inflateSync(firstJoined);
        } catch {
        }
        const rawText = plainBuf.toString("utf8");
        const decryptedText = maybeDecryptHlsPlaylist(rawText, customHeaders);
        const isHls = isHlsHeaderOrUrl(opened.finalUrl, contentType) || decryptedText.trimLeft().indexOf("#EXTM3U") === 0;
        if (isHls) {
          const rewritten = rewriteM3u8Manifest(
            decryptedText,
            opened.finalUrl,
            this.token,
            this.getBaseUrl(),
            streamId
          );
          res.writeHead(200, {
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Cache-Control": "no-store"
          });
          res.end(rewritten);
          return;
        }
        const outHdrs2 = {
          "Content-Type": contentType || "application/octet-stream",
          "Cache-Control": "no-store",
          "Content-Length": String(firstJoined.length)
        };
        if (opened.headers["content-encoding"]) {
          outHdrs2["Content-Encoding"] = opened.headers["content-encoding"];
        }
        res.writeHead(opened.status || 200, outHdrs2);
        res.end(firstJoined);
        return;
      }
      const outHdrs = buildPassthroughHeaders(opened.headers, contentType);
      res.writeHead(opened.status || 200, outHdrs);
      res.write(firstJoined);
      req.on("close", () => opened.stream.destroy());
      opened.stream.pipe(res);
      opened.stream.resume();
      return;
    }
    const outHeaders = buildPassthroughHeaders(opened.headers, contentType);
    res.writeHead(opened.status || 200, outHeaders);
    if (isHead) {
      opened.stream.resume();
      res.end();
      return;
    }
    req.on("close", () => opened.stream.destroy());
    opened.stream.pipe(res);
  }
  async fetchSubtitleWithFallback(url, headers) {
    const attempt = async (reqHeaders) => {
      try {
        const res = await httpRequestRaw(url, {
          headers: reqHeaders,
          maxBytes: 2 * 1024 * 1024,
          timeoutMs: 2e4
        });
        const isOk = res.status >= 200 && res.status < 300;
        const text = res.buffer.toString("utf8");
        const isHtml = isHtmlOrNonSubtitlePayload(text, res.headers["content-type"]);
        return { ok: isOk && !isHtml, isHtml, text };
      } catch {
        return { ok: false, isHtml: false, text: "" };
      }
    };
    const primary = await attempt(headers);
    if (primary.ok) {
      return primary;
    }
    if (Object.keys(headers).length > 0) {
      return attempt({});
    }
    return primary;
  }
};
function buildPassthroughHeaders(upstreamHeaders, contentType) {
  const normalizedCt = contentType && contentType.toLowerCase().indexOf("image/") === 0 ? "video/mp2t" : contentType || "application/octet-stream";
  const out = {
    "Content-Type": normalizedCt,
    "Cache-Control": "no-store"
  };
  const copyKeys = ["content-range", "accept-ranges", "content-length", "content-encoding"];
  for (let i = 0; i < copyKeys.length; i += 1) {
    const k = copyKeys[i];
    if (upstreamHeaders[k]) {
      out[k] = upstreamHeaders[k];
    }
  }
  return out;
}

// service-src/subtitles.ts
function normalizeImdbId(raw) {
  if (!raw) return null;
  const m = /(tt\d+)/i.exec(raw.trim());
  return m ? m[1].toLowerCase() : null;
}
function inferFormat(url) {
  const lower = url.split("?")[0].toLowerCase();
  if (lower.slice(-4) === ".srt") return "SRT";
  if (lower.slice(-4) === ".ass" || lower.slice(-4) === ".ssa") return "ASS";
  return "VTT";
}
async function resolveImdbId(query) {
  var _a;
  const direct = normalizeImdbId(query.imdbId);
  if (direct) return direct;
  if (query.anilistId) {
    try {
      const raw = await httpGetText(
        `https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(String(query.anilistId))}`
      );
      const parsed = JSON.parse(raw);
      const mapped = normalizeImdbId((_a = parsed == null ? void 0 : parsed.mappings) == null ? void 0 : _a.imdb_id);
      if (mapped) return mapped;
    } catch {
    }
  }
  const trimmed = (query.title || "").trim();
  if (!trimmed) return null;
  const catalog = query.mediaType === "MOVIE" ? "movie" : "series";
  try {
    const raw = await httpGetText(
      `https://v3-cinemeta.strem.io/catalog/${catalog}/top/search=${encodeURIComponent(trimmed)}.json`
    );
    const parsed = JSON.parse(raw);
    const first = parsed.metas && parsed.metas[0];
    return normalizeImdbId((first == null ? void 0 : first.imdb_id) || (first == null ? void 0 : first.id));
  } catch {
    return null;
  }
}
async function searchExternalSubtitles(query) {
  if (query.mediaType === "LIVE") return [];
  const targetLang = (query.lang || "tr").trim().toLowerCase() || "tr";
  const imdbId = await resolveImdbId(query);
  if (!imdbId) return [];
  const isMovie = query.mediaType === "MOVIE";
  const videoId = isMovie ? imdbId : `${imdbId}:${query.season || 1}:${query.episode || 1}`;
  const kind = isMovie ? "movie" : "series";
  const urls = [
    `https://opensubtitles-v3.strem.io/subtitles/${kind}/${videoId}.json`,
    `https://sub.wyzie.ru/search?id=${encodeURIComponent(imdbId)}${!isMovie ? `&season=${query.season || 1}&episode=${query.episode || 1}` : ""}`
  ];
  const tracks = [];
  const seen = /* @__PURE__ */ new Set();
  for (let u = 0; u < urls.length; u += 1) {
    try {
      const raw = await httpGetText(urls[u]);
      const data = JSON.parse(raw);
      const list = Array.isArray(data) ? data.map((s) => ({
        url: s.url || "",
        lang: s.language || "und",
        label: s.display || s.language || "Subtitle",
        fmt: s.format
      })) : (data.subtitles || []).map((s) => ({
        url: s.url || "",
        lang: s.lang || "und",
        label: s.lang || "Subtitle",
        fmt: void 0
      }));
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (!item.url || seen.has(item.url)) continue;
        seen.add(item.url);
        tracks.push({
          url: item.url,
          language: item.lang.toLowerCase(),
          label: item.label,
          format: item.fmt ? item.fmt.toUpperCase() : inferFormat(item.url),
          headers: {},
          isExternal: true
        });
      }
    } catch {
    }
  }
  tracks.sort((a, b) => {
    const aMatch = a.language.indexOf(targetLang) >= 0 ? 0 : 1;
    const bMatch = b.language.indexOf(targetLang) >= 0 ? 0 : 1;
    return aMatch - bMatch;
  });
  return tracks.slice(0, 25);
}

// service-src/rpcRouter.ts
var ServiceRuntime = class {
  storage;
  proxy;
  sourceEngine;
  lanSync;
  cloudSync;
  constructor(dataDir) {
    this.storage = new ServiceStorage(dataDir);
    this.proxy = new LocalStreamProxy();
    this.sourceEngine = new SourceEngine(this.storage);
    this.lanSync = new LanSyncManager(this.storage);
    this.cloudSync = new CloudSyncManager(this.storage);
  }
  lanStart;
  syncPort = 8787;
  ensureLan() {
    if (!this.lanStart) {
      this.lanStart = this.lanSync.startServer(this.syncPort).catch(() => {
        throw new Error("LAN_UNAVAILABLE");
      }).finally(() => {
        this.lanStart = void 0;
      });
    }
    return this.lanStart;
  }
  async initialize(syncPort = 8787) {
    this.syncPort = syncPort;
    await Promise.all([this.proxy.ensureStarted(), this.ensureLan()]);
  }
  async shutdown() {
    await this.sourceEngine.plugins.close();
    await this.proxy.stop();
    await this.lanSync.stopServer();
  }
  async dispatch(method, params) {
    switch (method) {
      case "setSessionActivity":
        return this.proxy.getPort();
      case "ping":
        return {
          ok: true,
          version: APP_VERSION,
          proxyPort: this.proxy.getPort(),
          syncServer: this.lanSync.getServerInfo()
        };
      // Sources & Repositories
      case "getLibrarySnapshot": {
        this.sourceEngine.prepareDefaultRepository();
        const sources = this.storage.getAllSources().map(({ rawConfig, ...metadata }) => metadata);
        return {
          sources,
          prefs: this.storage.getPreferences(),
          repos: this.sourceEngine.getSourceRepositories(),
          paired: this.storage.getPairedDevices().length > 0,
          needsIndex: this.storage.getRepositories().some((r) => !r.cachedIndexJson)
        };
      }
      case "getHomeHistory":
        return {
          progress: this.storage.getContinueWatching(15),
          episodes: this.storage.getWatchlist().filter((item) => item.hasNewEpisode)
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
          String(params.mediaType || "MOVIE")
        );
      case "browseMedia":
        return this.sourceEngine.browseMedia(
          String(params.sourceId || ""),
          String(params.mediaType || "MOVIE"),
          Number(params.page || 1),
          params.filter || null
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
          String(params.mediaType || "MOVIE")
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
          String(params.mediaType || "MOVIE"),
          typeof params.season === "number" ? params.season : null,
          typeof params.episode === "number" ? params.episode : null
        );
      // Source Switching & Canonical Links
      case "searchSourceSwitchCandidates":
        return this.sourceEngine.searchSourceSwitchCandidates({
          currentSourceId: String(params.currentSourceId || ""),
          mediaType: String(params.mediaType || "MOVIE"),
          title: String(params.title || ""),
          targetSourceId: typeof params.targetSourceId === "string" ? params.targetSourceId : null
        });
      case "switchMediaSource":
        return this.storage.switchMediaSource({
          fromSourceId: String(params.fromSourceId || ""),
          fromMediaId: String(params.fromMediaId || ""),
          toSourceId: String(params.toSourceId || ""),
          toMediaId: String(params.toMediaId || ""),
          mediaType: String(params.mediaType || "MOVIE"),
          toTitle: String(params.toTitle || ""),
          toPosterUrl: typeof params.toPosterUrl === "string" ? params.toPosterUrl : null,
          externalIds: params.externalIds || null
        });
      case "getMediaSourceLinks":
        return this.storage.getMediaSourceLinks(
          typeof params.sourceId === "string" ? params.sourceId : void 0,
          typeof params.mediaId === "string" ? params.mediaId : void 0
        );
      // Anime Schedule
      case "getSeasonalAnime":
        return fetchSeasonalAnime(
          this.storage,
          String(params.season || "WINTER"),
          Number(params.year || (/* @__PURE__ */ new Date()).getFullYear())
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
        this.storage.upsertWatchProgress(params.progress, params.checkpoint === true);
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
          mediaType: String(params.mediaType || "TV"),
          title: String(params.title || ""),
          posterUrl: typeof params.posterUrl === "string" ? params.posterUrl : null,
          seasonNumber: typeof params.seasonNumber === "number" ? params.seasonNumber : null,
          episodeNumber: typeof params.episodeNumber === "number" ? params.episodeNumber : null,
          completed: Boolean(params.completed)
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
        return this.storage.toggleWatchlist(params.item);
      case "refreshWatchlistEpisodes":
        return this.sourceEngine.refreshWatchlistEpisodes();
      // Preferences
      case "getPreferences":
        return this.storage.getPreferences();
      case "savePreferences":
        return this.storage.savePreferences(params.prefs || {});
      // Proxy & External Subtitles
      case "proxyEnsureAlive": {
        const port = await this.proxy.ensureStarted();
        return {
          alive: true,
          restarted: false,
          port,
          baseUrl: this.proxy.getBaseUrl()
        };
      }
      case "registerProxyStream": {
        await this.proxy.ensureStarted();
        return this.proxy.registerStream(
          String(params.url || ""),
          params.headers || {}
        );
      }
      case "registerProxySubtitle": {
        await this.proxy.ensureStarted();
        return this.proxy.registerSubtitle(
          String(params.url || ""),
          params.headers || {},
          String(params.format || "VTT").toUpperCase()
        );
      }
      case "registerInlineSubtitle": {
        await this.proxy.ensureStarted();
        return this.proxy.registerInlineSubtitle(
          String(params.content || ""),
          String(params.format || "VTT").toUpperCase()
        );
      }
      case "searchExternalSubtitles":
        return searchExternalSubtitles(params);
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
        if (typeof params.host !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(params.host) || !Number.isInteger(params.port) || Number(params.port) < 1 || Number(params.port) > 65535 || typeof params.pin !== "string" || !/^\d{4,8}$/.test(params.pin)) throw new Error("INVALID_ARGUMENTS");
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
          typeof params.deviceName === "string" ? params.deviceName : void 0
        );
      case "cloudPollDeviceLogin":
        return this.cloudSync.pollDeviceLogin(
          typeof params.code === "string" ? params.code : void 0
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
};

// service-src/index.ts
var RPC_METHODS = [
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
  "cloudSyncNow"
];
function startHttpRpcServer(runtime, port) {
  const srv = http4.createServer((req, res) => {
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
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size <= 2 * 1024 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      if (size > 2 * 1024 * 1024) {
        res.writeHead(413);
        res.end();
        return;
      }
      let params = {};
      const bodyStr = Buffer.concat(chunks).toString("utf8").trim();
      if (bodyStr) {
        try {
          params = JSON.parse(bodyStr);
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ returnValue: false, errorText: "Invalid JSON body" }));
          return;
        }
      }
      runtime.dispatch(method, params).then((result) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ returnValue: true, result }));
      }).catch((err) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            returnValue: false,
            errorText: err instanceof Error ? err.message : String(err)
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
function registerLunaService() {
  try {
    const Service = require("webos-service");
    const service = new Service("com.atrishub.atrisstream.webos.service");
    const activity = sessionActivity(service.activityManager);
    let runtime;
    for (let i = 0; i < RPC_METHODS.length; i += 1) {
      const method = RPC_METHODS[i];
      service.register(method, (message) => {
        const handle = async () => {
          var _a;
          const params = (_a = message.payload) != null ? _a : {};
          if (typeof params !== "object" || Array.isArray(params) || Buffer.byteLength(JSON.stringify(params)) > 2 * 1024 * 1024) {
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
          (result) => message.respond({ returnValue: true, result }),
          (err) => {
            const category = /^(STORAGE_UNAVAILABLE|INVALID_ARGUMENTS|REPO_[A-Z0-9_]+|LAN_UNAVAILABLE|LAN_PIN|LAN_TOKEN|LAN_INFO_FAILED|LAN_HTTP_[0-9]+|CLOUD_[A-Z0-9_]+)$/.test(err == null ? void 0 : err.message) ? err.message : "RPC_FAILURE";
            console.error("[webOS]", method, category);
            message.respond({
              returnValue: false,
              errorCode: -1,
              errorText: category === "RPC_FAILURE" ? method + ": RPC_FAILURE" : category
            });
          }
        ).catch(() => console.error("[webOS]", method, "RESPONSE_FAILED"));
      });
    }
  } catch {
    throw new Error("LUNA_REGISTRATION_FAILED");
  }
}
async function main() {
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
function workerMode() {
  var _a;
  try {
    const wt = require("worker_threads");
    return wt.isMainThread ? void 0 : (_a = wt.workerData) == null ? void 0 : _a.mode;
  } catch {
    return void 0;
  }
}
var mode = workerMode();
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
