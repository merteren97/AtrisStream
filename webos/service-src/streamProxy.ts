import * as crypto from "crypto";
import * as http from "http";
import * as zlib from "zlib";
import { URL } from "url";
import { httpOpenStream, httpRequestRaw, mergeRequestHeaders } from "./httpClient";
import { SubtitleFormat } from "./types";

interface RegisteredStream {
  url: string;
  headers: Record<string, string>;
}

interface RegisteredSubtitle {
  url: string;
  inlineContent?: string;
  headers: Record<string, string>;
  format: SubtitleFormat;
}

const MAX_REGISTRY_SIZE = 48;
const MAX_SNIFFED_HLS_BYTES = 2 * 1024 * 1024;
const XOR_KEY_HEADER = "x-atris-playlist-xor-key";

function findHeaderCaseInsensitive(
  headers: Record<string, string>,
  targetLower: string
): string | undefined {
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === targetLower) {
      return headers[keys[i]];
    }
  }
  return undefined;
}

function decodeBase64StrippingWhitespace(raw: string): Buffer | null {
  const cleaned = (raw || "")
    .replace(/\s+/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  if (!cleaned) return null;
  try {
    return Buffer.from(cleaned, "base64");
  } catch {
    return null;
  }
}

export function maybeDecryptHlsPlaylist(
  playlistText: string,
  customHeaders: Record<string, string>
): string {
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

function isHlsHeaderOrUrl(url: string, contentType?: string): boolean {
  const ct = (contentType || "").toLowerCase();
  if (ct.indexOf("mpegurl") >= 0 || ct.indexOf("m3u8") >= 0) return true;
  const pathPart = url.split("?")[0].split("#")[0].toLowerCase();
  return pathPart.slice(-5) === ".m3u8";
}

const BINARY_SEGMENT_SUFFIXES = [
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
  ".webp",
];

function hasBinarySegmentSuffix(url: string): boolean {
  const pathPart = url.split("?")[0].split("#")[0].toLowerCase();
  for (let i = 0; i < BINARY_SEGMENT_SUFFIXES.length; i += 1) {
    const ext = BINARY_SEGMENT_SUFFIXES[i];
    if (pathPart.slice(-ext.length) === ext) return true;
  }
  return false;
}

function isPlaylistMimeOrUrl(url: string, contentType?: string): boolean {
  if (isHlsHeaderOrUrl(url, contentType)) return true;
  const ct = (contentType || "").toLowerCase();
  if (ct.indexOf("text/plain") >= 0) return true;
  if (ct.indexOf("octet-stream") >= 0 && !hasBinarySegmentSuffix(url)) return true;
  return false;
}

function shouldSniffPayload(
  url: string,
  contentType: string | undefined,
  contentLength: number | undefined
): boolean {
  if (contentLength !== undefined && contentLength > MAX_SNIFFED_HLS_BYTES) {
    return false;
  }
  const ct = (contentType || "").toLowerCase();
  if (
    ct.indexOf("video/") === 0 ||
    ct.indexOf("audio/") === 0 ||
    ct.indexOf("image/") === 0
  ) {
    return false;
  }
  if (isHlsHeaderOrUrl(url, contentType)) return true;
  if (hasBinarySegmentSuffix(url)) return false;
  return true;
}

function looksLikeHlsMagic(buf: Buffer): boolean {
  const slice =
    buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
      ? buf.slice(3)
      : buf;
  return slice.toString("utf8", 0, Math.min(slice.length, 64)).trimLeft().indexOf("#EXTM3U") === 0;
}

export function rewriteM3u8Manifest(
  manifestText: string,
  baseUrl: string,
  token: string,
  proxyBaseUrl: string,
  streamId?: string
): string {
  const sidParam = streamId ? `&sid=${encodeURIComponent(streamId)}` : "";
  const lines = manifestText.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.charAt(0) === "#") {
      const rewrittenTag = line.replace(/URI="([^"]+)"/gi, (_m, rawUri: string) => {
        try {
          const abs = new URL(rawUri, baseUrl).toString();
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
      const abs = new URL(trimmed, baseUrl).toString();
      out.push(
        `${proxyBaseUrl}/proxy-asset?token=${encodeURIComponent(token)}${sidParam}&u=${encodeURIComponent(abs)}`
      );
    } catch {
      out.push(line);
    }
  }
  return out.join("\n");
}

function pad2(n: string): string {
  return n.length < 2 ? `0${n}` : n;
}

function padMs(ms: string): string {
  const digits = ms.replace(/\D/g, "");
  if (!digits) return "000";
  if (digits.length === 1) return `${digits}00`;
  if (digits.length === 2) return `${digits}0`;
  return digits.slice(0, 3);
}

function normalizeVttTimestampToken(token: string): string | null {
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
  let hh: string;
  let mm: string;
  let ss: string;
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

function convertTimestampLine(line: string): string {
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
  return line
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/\s*-->\s*/g, " --> ");
}

function stripAssOverrides(line: string): string {
  return line.replace(/\{\\[^}]*\}/g, "");
}

export function isHtmlOrNonSubtitlePayload(rawText: string, contentType?: string): boolean {
  const ct = (contentType || "").toLowerCase();
  if (ct.indexOf("text/html") >= 0 || ct.indexOf("application/xhtml+xml") >= 0) {
    return true;
  }
  const head = (rawText || "").replace(/^\uFEFF/, "").trimStart().slice(0, 512).toLowerCase();
  if (
    /^(?:<!doctype\s+html\b|<html[\s>]|<head[\s>]|<body[\s>]|<script[\s>]|<title[\s>]|<meta[\s>]|<h1[\s>])/.test(
      head
    )
  ) {
    return true;
  }
  if (
    (head.indexOf("<html") >= 0 || head.indexOf("<!doctype html") >= 0) &&
    rawText.indexOf("-->") < 0 &&
    rawText.indexOf("Dialogue:") < 0
  ) {
    return true;
  }
  if (
    head.charAt(0) === "{" &&
    rawText.indexOf("-->") < 0 &&
    rawText.indexOf("Dialogue:") < 0
  ) {
    return true;
  }
  return false;
}

export function convertSubtitleToVtt(raw: string, format: SubtitleFormat): string {
  const cleaned = (raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (cleaned.indexOf("WEBVTT") === 0) {
    const lines = cleaned.split("\n");
    const out: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.indexOf("-->") >= 0) {
        out.push(convertTimestampLine(line.trim()));
      } else {
        out.push(stripAssOverrides(line));
      }
    }
    return `${out.join("\n")}\n`;
  }
  const looksLikeAss =
    format === "ASS" ||
    cleaned.indexOf("[Script Info]") >= 0 ||
    cleaned.indexOf("[Events]") >= 0 ||
    cleaned.indexOf("Dialogue:") >= 0;
  if (looksLikeAss) {
    const lines = cleaned.split("\n");
    const cues: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i].trim();
      if (l.indexOf("Dialogue:") !== 0) continue;
      const parts = l.slice("Dialogue:".length).split(",");
      if (parts.length < 10) continue;
      const start = formatAssTime(parts[1].trim());
      const end = formatAssTime(parts[2].trim());
      const text = parts
        .slice(9)
        .join(",")
        .replace(/\{[^}]*\}/g, "")
        .replace(/\\N/g, "\n")
        .replace(/\\n/g, "\n")
        .trim();
      if (text) {
        cues.push(`${start} --> ${end}\n${text}`);
      }
    }
    return `WEBVTT\n\n${cues.join("\n\n")}\n`;
  }
  if (format === "SRT" || cleaned.indexOf("-->") >= 0) {
    const lines = cleaned.split("\n");
    const out: string[] = ["WEBVTT", ""];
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
      if (
        /^\d+$/.test(trimmed) &&
        i + 1 < lines.length &&
        lines[i + 1].indexOf("-->") >= 0
      ) {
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
  return `WEBVTT\n\n${stripAssOverrides(cleaned)}\n`;
}

function formatAssTime(ts: string): string {
  const m = /^(\d+):(\d{2}):(\d{2})[.,](\d{2})$/.exec(ts);
  if (!m) return ts;
  const h = m[1].length < 2 ? `0${m[1]}` : m[1];
  return `${h}:${m[2]}:${m[3]}.${m[4]}0`;
}

export class LocalStreamProxy {
  private readonly token: string;
  private readonly streams = new Map<string, RegisteredStream>();
  private readonly streamOrder: string[] = [];
  private readonly subtitles = new Map<string, RegisteredSubtitle>();
  private readonly subtitleOrder: string[] = [];
  private server: http.Server | null = null;
  private port = 0;

  constructor() {
    this.token = crypto.randomBytes(16).toString("hex");
  }

  private starting?: Promise<number>;

  ensureStarted(): Promise<number> {
    if (!this.starting) {
      this.starting = this.start().finally(() => { this.starting = undefined; });
    }
    return this.starting;
  }

  private async start(): Promise<number> {
    if (this.server && this.port > 0) {
      return this.port;
    }
    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(502, {
            "Content-Type": "text/plain; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          });
        }
        res.end(err instanceof Error ? err.message : "Proxy error");
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(0, "127.0.0.1", () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolve();
      });
    });
    return this.port;
  }

  getPort(): number {
    return this.port;
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  registerStream(url: string, headers: Record<string, string>): string {
    const id = crypto.randomBytes(10).toString("hex");
    this.streams.set(id, { url, headers: headers || {} });
    this.streamOrder.push(id);
    if (this.streamOrder.length > MAX_REGISTRY_SIZE) {
      const oldest = this.streamOrder.shift();
      if (oldest) this.streams.delete(oldest);
    }
    return `${this.getBaseUrl()}/stream/${id}?token=${encodeURIComponent(this.token)}`;
  }

  registerSubtitle(
    url: string,
    headers: Record<string, string>,
    format: SubtitleFormat
  ): string {
    const id = crypto.randomBytes(10).toString("hex");
    this.subtitles.set(id, { url, headers: headers || {}, format });
    this.subtitleOrder.push(id);
    if (this.subtitleOrder.length > MAX_REGISTRY_SIZE) {
      const oldest = this.subtitleOrder.shift();
      if (oldest) this.subtitles.delete(oldest);
    }
    return `${this.getBaseUrl()}/subtitle/${id}.vtt?token=${encodeURIComponent(this.token)}`;
  }

  registerInlineSubtitle(content: string, format: SubtitleFormat): string {
    const id = crypto.randomBytes(10).toString("hex");
    this.subtitles.set(id, {
      url: "",
      inlineContent: content,
      headers: {},
      format,
    });
    this.subtitleOrder.push(id);
    if (this.subtitleOrder.length > MAX_REGISTRY_SIZE) {
      const oldest = this.subtitleOrder.shift();
      if (oldest) this.subtitles.delete(oldest);
    }
    return `${this.getBaseUrl()}/subtitle/${id}.vtt?token=${encodeURIComponent(this.token)}`;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve());
    });
    this.server = null;
    this.port = 0;
  }

  private setCorsHeaders(res: http.ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Type, Content-Length, Content-Range, Accept-Ranges"
    );
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    this.setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${this.port || 80}`);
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
      const sid = reqUrl.searchParams.get("sid") || undefined;
      const streamHeaders = sid ? this.streams.get(sid)?.headers || {} : {};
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
            "Cache-Control": "no-store",
          });
          res.end(fetched.isHtml ? "Upstream returned HTML instead of subtitle" : "Subtitle fetch failed");
          return;
        }
        rawText = fetched.text;
      } else if (rawText && isHtmlOrNonSubtitlePayload(rawText)) {
        res.writeHead(502, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end("Upstream returned HTML instead of subtitle");
        return;
      }
      const vtt = convertSubtitleToVtt(rawText, sub.format);
      res.writeHead(200, {
        "Content-Type": "text/vtt; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(vtt);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  }

  private async proxyTarget(
    targetUrl: string,
    customHeaders: Record<string, string>,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    streamId?: string
  ): Promise<void> {
    const incomingRange = typeof req.headers.range === "string" ? req.headers.range : undefined;
    const upstreamHeaders = mergeRequestHeaders(
      customHeaders,
      incomingRange ? { Range: incomingRange } : {}
    );

    const isHead = (req.method || "GET").toUpperCase() === "HEAD";
    const opened = await httpOpenStream(targetUrl, {
      method: isHead ? "HEAD" : "GET",
      headers: upstreamHeaders,
      timeoutMs: 20000,
      // Only request gzip for text/playlists if not streaming binary range
      acceptEncoding: incomingRange ? "identity" : "gzip, deflate",
    });

    const contentType = opened.headers["content-type"];
    const contentLengthHeader = opened.headers["content-length"];
    const contentLength =
      contentLengthHeader && /^\d+$/.test(contentLengthHeader)
        ? Number(contentLengthHeader)
        : undefined;
    const isOk = opened.status >= 200 && opened.status < 300;
    const encoding = (opened.headers["content-encoding"] || "").toLowerCase();

    if (
      !isHead &&
      isOk &&
      !incomingRange &&
      shouldSniffPayload(opened.finalUrl, contentType, contentLength)
    ) {
      // Buffer up to 2 MB ONLY to check if disguised / XOR-encrypted HLS playlist
      const chunks: Buffer[] = [];
      let total = 0;
      let exceeded = false;
      const playlistCandidate = isPlaylistMimeOrUrl(opened.finalUrl, contentType);

      await new Promise<void>((resolve, reject) => {
        const stream = opened.stream;
        stream.on("data", (chunk: Buffer) => {
          total += chunk.length;
          chunks.push(chunk);
          // Early-exit at 64 KB for non-M3U8 binary streams unless MIME/URL indicates a playlist
          if (
            total > 64 * 1024 &&
            !playlistCandidate &&
            !looksLikeHlsMagic(chunks[0])
          ) {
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
          if (encoding.indexOf("gzip") >= 0) plainBuf = zlib.gunzipSync(firstJoined);
          else if (encoding.indexOf("deflate") >= 0) plainBuf = zlib.inflateSync(firstJoined);
        } catch {
          // keep raw
        }

        const rawText = plainBuf.toString("utf8");
        const decryptedText = maybeDecryptHlsPlaylist(rawText, customHeaders);
        const isHls =
          isHlsHeaderOrUrl(opened.finalUrl, contentType) ||
          decryptedText.trimLeft().indexOf("#EXTM3U") === 0;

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
            "Cache-Control": "no-store",
          });
          res.end(rewritten);
          return;
        }

        const outHdrs: Record<string, string> = {
          "Content-Type": contentType || "application/octet-stream",
          "Cache-Control": "no-store",
          "Content-Length": String(firstJoined.length),
        };
        if (opened.headers["content-encoding"]) {
          outHdrs["Content-Encoding"] = opened.headers["content-encoding"];
        }
        res.writeHead(opened.status || 200, outHdrs);
        res.end(firstJoined);
        return;
      }

      // Stream oversized payload directly: flush already-read chunks then pipe remainder
      const outHdrs = buildPassthroughHeaders(opened.headers, contentType);
      res.writeHead(opened.status || 200, outHdrs);
      res.write(firstJoined);
      req.on("close", () => opened.stream.destroy());
      opened.stream.pipe(res);
      opened.stream.resume();
      return;
    }

    // Pure streaming passthrough for MP4 / TS / large media segments (zero RAM buffering!)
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

  private async fetchSubtitleWithFallback(
    url: string,
    headers: Record<string, string>
  ): Promise<{ ok: boolean; isHtml: boolean; text: string }> {
    const attempt = async (
      reqHeaders: Record<string, string>
    ): Promise<{ ok: boolean; isHtml: boolean; text: string }> => {
      try {
        const res = await httpRequestRaw(url, {
          headers: reqHeaders,
          maxBytes: 2 * 1024 * 1024,
          timeoutMs: 20000,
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
}

function buildPassthroughHeaders(
  upstreamHeaders: Record<string, string>,
  contentType?: string
): Record<string, string> {
  const normalizedCt =
    contentType && contentType.toLowerCase().indexOf("image/") === 0
      ? "video/mp2t"
      : contentType || "application/octet-stream";
  const out: Record<string, string> = {
    "Content-Type": normalizedCt,
    "Cache-Control": "no-store",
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
