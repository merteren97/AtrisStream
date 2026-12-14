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

// Only repository GETs are replayed. Never replay RPC mutations or plugin requests.
export async function download(url: string, maxBytes: number): Promise<string> {
  const target = repositoryUrl(url);
  for (let attempt = 0; ; attempt++) {
    let delay = 250 * 2 ** attempt + Math.random() * 150;
    try {
      const response = await httpRequestRaw(target, {
        maxBytes, acceptEncoding: "identity", timeoutMs: 5000,
        deadline: Date.now() + 5500, validateRedirect: repositoryUrl,
      });
      if (response.status >= 200 && response.status < 300) return response.buffer.toString("utf8");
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
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}
