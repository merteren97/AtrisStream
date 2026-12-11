import * as http from "http";
import * as https from "https";
import * as zlib from "zlib";
import { execFileSync } from "child_process";
import { URL } from "url";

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
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  if (!jar[hostname]) jar[hostname] = {};
  for (let i = 0; i < list.length; i += 1) {
    const firstPart = String(list[i] || "").split(";")[0];
    const eq = firstPart.indexOf("=");
    if (eq > 0) {
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (name) jar[hostname][name] = val;
    }
  }
}

function buildCookieHeaderFromJar(
  jar: Record<string, Record<string, string>> | undefined,
  hostname: string
): string | undefined {
  if (!jar || !jar[hostname]) return undefined;
  const map = jar[hostname];
  const keys = Object.keys(map);
  if (keys.length === 0) return undefined;
  return keys.map((k) => `${k}=${map[k]}`).join("; ");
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
      "Accept-Encoding": opts.acceptEncoding !== undefined ? opts.acceptEncoding : "gzip, deflate",
    };
    if (jarCookie) {
      defaultHdrs["Cookie"] = jarCookie;
    }
    const reqHeaders = mergeRequestHeaders(opts.headers, defaultHdrs);

    const bodyStr = typeof opts.body === "string" ? opts.body : undefined;
    if (bodyStr !== undefined) {
      reqHeaders["Content-Length"] = String(Buffer.byteLength(bodyStr, "utf8"));
    }

    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      {
        protocol: parsed.protocol,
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
          let nextUrl: string;
          try {
            nextUrl = new URL(loc, parsed.toString()).toString();
          } catch {
            reject(new Error("Invalid redirect location"));
            return;
          }
          const nextMethod = status === 303 ? "GET" : opts.method || "GET";
          const nextBody = status === 303 ? undefined : bodyStr;
          httpOpenStream(
            nextUrl,
            {
              ...opts,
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
    const chunks: Buffer[] = [];
    let total = 0;
    opened.stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        opened.stream.destroy(new Error(`Response exceeded ${maxBytes} byte limit`));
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

export function runSyncHttpBridge(payload: {
  action: "get" | "post" | "getResponse" | "postResponse";
  url: string;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  cookieJar?: Record<string, Record<string, string>>;
}): string {
  const entryPath = process.env.ATRIS_HTTP_WORKER_ENTRY || __filename;
  const raw = execFileSync(process.execPath, [entryPath, "--http-worker"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 18000,
    maxBuffer: 6 * 1024 * 1024,
  });
  const parsed = JSON.parse(raw) as {
    ok: boolean;
    data?: string;
    error?: string;
    cookieJar?: Record<string, Record<string, string>>;
  };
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
    const req = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      action: "get" | "post" | "getResponse" | "postResponse";
      url: string;
      body?: string;
      contentType?: string;
      headers?: Record<string, string>;
      cookieJar?: Record<string, Record<string, string>>;
    };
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
      process.stdout.write(
        JSON.stringify({ ok: true, data: JSON.stringify(dto), cookieJar: jar })
      );
      return;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} for ${req.url}`);
    }
    process.stdout.write(JSON.stringify({ ok: true, data: text, cookieJar: jar }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(JSON.stringify({ ok: false, error: message }));
  }
}
