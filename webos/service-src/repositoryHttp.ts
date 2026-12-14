import { httpRequestRaw } from "./httpClient";
import { validateHttpUrl } from "./semver";

export function repositoryUrl(raw: string): string {
  const url = validateHttpUrl(raw);
  if (url.username || url.password ||
      (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new Error("REPO_URL");
  }
  url.hash = "";
  return url.href;
}

export function networkCode(err: NodeJS.ErrnoException): string {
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

// Keep raw URLs as the persistent identity. Only the owner's public index
// and plugin paths can use the alternative GitHub Contents transport.
const rawRoot = "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/";
const apiRoot = "https://api.github.com/repos/merteren97/AtrisStream-Sources/contents/";
let preferApiUntil = 0;

function contentsEndpoint(target: string) {
  if (!target.startsWith(rawRoot)) return null;
  const file = target.slice(rawRoot.length);
  if (!/^(repo\.json|plugins\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(js|json))$/.test(file)) return null;
  return apiRoot + file + "?ref=main";
}

// Only repository GETs are replayed. Never replay RPC mutations or plugin requests.
export async function download(url: string, maxBytes: number): Promise<string> {
  const target = repositoryUrl(url);
  const api = contentsEndpoint(target);
  let useApi = !!api && preferApiUntil > Date.now();
  for (let attempt = 0; ; attempt++) {
    let delay = 250 * 2 ** attempt + Math.random() * 150;
    try {
      const response = await httpRequestRaw(useApi && api ? api : target, {
        headers: useApi ? { Accept: "application/vnd.github.raw+json" } : undefined,
        maxRedirects: api ? 0 : 8,
        maxBytes, acceptEncoding: "identity", timeoutMs: 5000,
        deadline: Date.now() + 5500, validateRedirect: repositoryUrl,
      });
      if (response.status >= 200 && response.status < 300) {
        if (api) preferApiUntil = useApi ? Date.now() + 15 * 60_000 : 0;
        return response.buffer.toString("utf8");
      }
      const retry = response.headers["retry-after"];
      if (retry) {
        const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
        if (Number.isFinite(ms)) delay = Math.max(delay, ms);
      }
      throw new Error("REPO_HTTP_" + response.status);
    } catch (err) {
      const code = networkCode(err as NodeJS.ErrnoException);
      if (attempt >= 2 || delay > 2000 ||
          !/^REPO_(DNS|TIMEOUT|REFUSED|RESET|HTTP_(429|500|502|503|504))$/.test(code)) {
        throw new Error(code);
      }
      if (api && attempt === 0) useApi = !useApi;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}
