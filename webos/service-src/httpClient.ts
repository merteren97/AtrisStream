import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as os from "os";
import * as path from "path";
import * as zlib from "zlib";
import { execFileSync } from "child_process";
import { URL } from "url";

// Each service / HTTP helper owns a small socket pool. Avoid unbounded idle
// connections when switching sources; keep the existing per-request deadlines.
const agentOptions = { keepAlive: true, maxFreeSockets: 2, maxSockets: 8, timeout: 20000 };
const plainAgent = new http.Agent(agentOptions);
const secureAgent = new https.Agent(agentOptions);

export interface HttpResponseData {
  status: number;
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface HttpRawResponse {
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  buffer: Buffer;
  cookies?: Record<string, Record<string, string>>;
}

export interface HttpStreamResult {
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  stream: http.IncomingMessage;
  cookies?: Record<string, Record<string, string>>;
}

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  deadline?: number;
  syncToken?: string;
  validateRedirect?: (url: string) => string;
  maxBytes?: number;
  maxRedirects?: number;
  acceptEncoding?: string;
  cookieJar?: Record<string, Record<string, string>>;
}

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function normalizeIncomingHeaders(
  raw: http.IncomingHttpHeaders
): Record<string, string> {
  const out: Record<string, string> = {};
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

export function mergeRequestHeaders(
  customHeaders?: Record<string, string>,
  defaults: Record<string, string> = {}
): Record<string, string> {
  const byLower = new Map<string, { name: string; value: string }>();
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
  const out: Record<string, string> = {};
  byLower.forEach((entry) => {
    out[entry.name] = entry.value;
  });
  return out;
}

function storeSetCookies(
  jar: Record<string, Record<string, string>> | undefined,
  hostname: string,
  setCookieHeader: string | string[] | undefined
): void {
  if (!jar || !setCookieHeader) return;
  const hostLower = hostname.toLowerCase();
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
        if (
          cleanDom &&
          (hostLower === cleanDom ||
            hostLower.slice(-(cleanDom.length + 1)) === `.${cleanDom}`)
        ) {
          storeKey = `.${cleanDom}`;
        }
      }
    }

    if (!jar[storeKey]) jar[storeKey] = {};
    jar[storeKey][name] = val;
  }
}

function buildCookieHeaderFromJar(
  jar: Record<string, Record<string, string>> | undefined,
  hostname: string
): string | undefined {
  if (!jar) return undefined;
  const hostLower = hostname.toLowerCase();
  const merged: Record<string, string> = {};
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
  if (keys.length === 0) return undefined;
  return keys.map((k) => `${k}=${merged[k]}`).join("; ");
}

function stripCookieHeader(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() !== "cookie") {
      out[keys[i]] = headers[keys[i]];
    }
  }
  return out;
}

function decompressBody(buf: Buffer, encoding: string | undefined): Buffer {
  const enc = (encoding || "").toLowerCase();
  try {
    if (enc.indexOf("gzip") !== -1) return zlib.gunzipSync(buf);
    if (enc.indexOf("deflate") !== -1) return zlib.inflateSync(buf);
  } catch {
    // Fall back to raw bytes
  }
  return buf;
}

export function httpOpenStream(
  targetUrl: string,
  options?: HttpRequestOptions,
  redirectCount = 0
): Promise<HttpStreamResult> {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs || 20000;
  const maxRedirects = typeof opts.maxRedirects === "number" ? opts.maxRedirects : 8;

  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new Error(`Invalid URL: ${targetUrl}`));
      return;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
      return;
    }

    const jarCookie = buildCookieHeaderFromJar(opts.cookieJar, parsed.hostname);
    const defaultHdrs: Record<string, string> = {
      "User-Agent": DEFAULT_USER_AGENT,
      Accept: "*/*",
      "Accept-Language": "en-US,en;q=0.9",
      "Accept-Encoding": opts.acceptEncoding !== undefined ? opts.acceptEncoding : "gzip, deflate",
    };
    if (jarCookie) {
      defaultHdrs["Cookie"] = jarCookie;
    }
    const reqHeaders = mergeRequestHeaders(opts.headers, defaultHdrs);

    // Keep internal headers out of plugin requests. LAN credentials are
    // supplied separately and only on a non-redirecting sync request.
    if (opts.syncToken && maxRedirects === 0 && opts.method === "POST") {
      reqHeaders["X-Atris-Token"] = opts.syncToken;
    }

    const bodyStr = typeof opts.body === "string" ? opts.body : undefined;
    if (bodyStr !== undefined) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(bodyStr, "utf8"));
    }

    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
        agent: parsed.protocol === "https:" ? secureAgent : plainAgent,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: parsed.pathname + parsed.search,
        method: opts.method || "GET",
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        storeSetCookies(opts.cookieJar, parsed.hostname, res.headers["set-cookie"]);
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (
          loc &&
          (status === 301 || status === 302 || status === 303 || status === 307 || status === 308)
        ) {
          res.resume();
          if (redirectCount >= maxRedirects) {
            reject(new Error("Too many redirects"));
            return;
          }
          let nextParsed: URL;
          try {
            nextParsed = new URL(loc, parsed.toString());
          } catch {
            reject(new Error("Invalid redirect location"));
            return;
          }
          const nextUrl = nextParsed.toString();
          try {
            opts.validateRedirect?.(nextUrl);
          } catch (err) {
            reject(err);
            return;
          }
          const isCrossHost =
            nextParsed.hostname.toLowerCase() !== parsed.hostname.toLowerCase();
          const nextHeaders = isCrossHost ? stripCookieHeader(opts.headers) : opts.headers;
          const nextMethod = status === 303 ? "GET" : opts.method || "GET";
          const nextBody = status === 303 ? undefined : bodyStr;
          httpOpenStream(
            nextUrl,
            {
              ...opts,
              headers: nextHeaders,
              method: nextMethod,
              body: nextBody,
            },
            redirectCount + 1
          )
            .then(resolve)
            .catch(reject);
          return;
        }

        resolve({
          status,
          finalUrl: parsed.toString(),
          headers: normalizeIncomingHeaders(res.headers),
          stream: res,
          cookies: opts.cookieJar,
        });
      }
    );

    if (opts.deadline) {
      const timer = setTimeout(() => req.destroy(new Error("Request timed out")),
        Math.max(1, opts.deadline - Date.now()));
      req.once("close", () => clearTimeout(timer));
    }
    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    if (bodyStr !== undefined) {
      req.write(bodyStr, "utf8");
    }
    req.end();
  });
}

export async function httpRequestRaw(
  targetUrl: string,
  options?: HttpRequestOptions
): Promise<HttpRawResponse> {
  const opts = options || {};
  const maxBytes = opts.maxBytes || 6 * 1024 * 1024;
  const opened = await httpOpenStream(targetUrl, opts);

  return new Promise((resolve, reject) => {
    if (opts.acceptEncoding === "identity" && opened.headers["content-encoding"] &&
        opened.headers["content-encoding"] !== "identity") {
      opened.stream.destroy();
      throw new Error("REPO_ENCODING");
    }
    opened.stream.once("aborted", () => reject(Object.assign(new Error("Aborted"), { code: "ECONNRESET" })));
    const chunks: Buffer[] = [];
    let total = 0;
    opened.stream.on("data", (chunk: Buffer) => {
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
        buffer: decoded,
      });
    });
    opened.stream.on("error", reject);
  });
}

export async function httpGetText(
  url: string,
  headers?: Record<string, string>,
  maxBytes?: number
): Promise<string> {
  const res = await httpRequestRaw(url, {
    method: "GET",
    headers,
    maxBytes: maxBytes || 4 * 1024 * 1024,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.buffer.toString("utf8");
}

export async function httpPostText(
  url: string,
  body: string,
  contentType?: string,
  headers?: Record<string, string>
): Promise<string> {
  const merged = mergeRequestHeaders(headers, {
    "Content-Type": contentType || "application/json",
  });
  const res = await httpRequestRaw(url, {
    method: "POST",
    headers: merged,
    body,
    maxBytes: 4 * 1024 * 1024,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} for ${url}: ${res.buffer.toString("utf8").slice(0, 160)}`);
  }
  return res.buffer.toString("utf8");
}

interface SyncHttpPayload {
  action: "get" | "post" | "getResponse" | "postResponse";
  url: string;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  cookieJar?: Record<string, Record<string, string>>;
}

interface SyncHttpResult {
  ok: boolean;
  data?: string;
  error?: string;
  cookieJar?: Record<string, Record<string, string>>;
}

async function executeHttpPayload(req: SyncHttpPayload): Promise<SyncHttpResult> {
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
      body: isPost ? req.body || "" : undefined,
      maxBytes: 4 * 1024 * 1024,
      timeoutMs: 15000,
      cookieJar: jar,
    });
    const text = res.buffer.toString("utf8");
    if (req.action === "getResponse" || req.action === "postResponse") {
      const dto: HttpResponseData = {
        status: res.status,
        url: res.finalUrl,
        headers: res.headers,
        body: text,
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

interface WorkerThreadsModule {
  threadId?: number;
  isMainThread: boolean;
  workerData?: { mode?: string };
  parentPort?: {
    on: (ev: string, fn: (msg: WorkerTaskMessage) => void) => void;
  };
  Worker: new (
    filename: string,
    options?: { workerData?: { mode: string } }
  ) => {
    postMessage: (msg: unknown, transferList?: unknown[]) => void;
    unref: () => void;
    on: (ev: string, fn: () => void) => void;
  };
  MessageChannel: new () => {
    port1: { close: () => void };
    port2: { postMessage: (msg: unknown) => void };
  };
  receiveMessageOnPort?: (port: unknown) => { message: SyncHttpResult } | undefined;
}

interface WorkerTaskMessage {
  payload: SyncHttpPayload;
  signalBuf: SharedArrayBuffer;
  port?: { postMessage: (msg: unknown) => void };
  replyFile?: string;
}

let cachedWorker: ReturnType<WorkerThreadsModule["Worker"] extends new (...args: never[]) => infer R ? () => R : never> | null = null;
let workerCounter = 0;

function getWorkerThreadsModule(): WorkerThreadsModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("worker_threads") as WorkerThreadsModule;
  } catch {
    return null;
  }
}

export function runHttpWorkerThread(): void {
  const wt = getWorkerThreadsModule();
  if (!wt || !wt.parentPort) return;
  wt.parentPort.on("message", (msg: WorkerTaskMessage) => {
    executeHttpPayload(msg.payload)
      .then((result) => {
        if (msg.port) {
          msg.port.postMessage(result);
        } else if (msg.replyFile) {
          fs.writeFileSync(msg.replyFile, JSON.stringify(result), "utf8");
        }
      })
      .catch((err) => {
        const fail: SyncHttpResult = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
        if (msg.port) {
          msg.port.postMessage(fail);
        } else if (msg.replyFile) {
          fs.writeFileSync(msg.replyFile, JSON.stringify(fail), "utf8");
        }
      })
      .then(() => {
        const view = new Int32Array(msg.signalBuf);
        Atomics.store(view, 0, 1);
        Atomics.notify(view, 0, 1);
      });
  });
}

function runViaPersistentWorker(payload: SyncHttpPayload, entryPath: string): SyncHttpResult | null {
  if (typeof SharedArrayBuffer === "undefined" || typeof Atomics === "undefined") {
    return null;
  }
  const wt = getWorkerThreadsModule();
  if (!wt || !wt.Worker) return null;

  if (!cachedWorker) {
    const worker = new wt.Worker(entryPath, {
      workerData: { mode: "atris-http-worker" },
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
    const status = Atomics.wait(signalView, 0, 0, 18000);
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
    const status = Atomics.wait(signalView, 0, 0, 18000);
    if (status === "timed-out" && Atomics.load(signalView, 0) === 0) {
      throw new Error("Sync HTTP worker timed out");
    }
    const raw = fs.readFileSync(replyFile, "utf8");
    return JSON.parse(raw) as SyncHttpResult;
  } finally {
    try {
      if (fs.existsSync(replyFile)) fs.unlinkSync(replyFile);
    } catch {
      // ignore cleanup error
    }
  }
}

export function runSyncHttpBridge(payload: SyncHttpPayload): string {
  const entryPath = process.env.ATRIS_HTTP_WORKER_ENTRY || __filename;
  let parsed: SyncHttpResult | null = null;
  try {
    parsed = runViaPersistentWorker(payload, entryPath);
  } catch (err) {
    // If worker itself threw a non-HTTP error before running, fall back only if worker couldn't start
    if (cachedWorker === null) {
      parsed = null;
    } else {
      throw err;
    }
  }

  if (!parsed) {
    const raw = execFileSync(process.execPath, [entryPath, "--http-worker"], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 18000,
      maxBuffer: 6 * 1024 * 1024,
    });
    parsed = JSON.parse(raw) as SyncHttpResult;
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

export async function executeHttpWorkerFromStdin(): Promise<void> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    process.stdin.on("data", (c: Buffer) => chunks.push(c));
    process.stdin.on("end", () => resolve());
    process.stdin.on("error", reject);
  });
  try {
    const req = JSON.parse(Buffer.concat(chunks).toString("utf8")) as SyncHttpPayload;
    const result = await executeHttpPayload(req);
    process.stdout.write(JSON.stringify(result));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(JSON.stringify({ ok: false, error: message }));
  }
}
