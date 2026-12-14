import { timings } from "./performance";

const ttl = {
  getHome: 10, browseMedia: 5, getBrowsePresets: 5,
  getDetails: 30, getEpisodes: 5, searchMedia: 3,
};
type ReadMethod = keyof typeof ttl;
type Entry = { value: unknown; until: number; size: number };
const entries = new Map<string, Entry>();
const pending = new Map<string, Promise<unknown>>();
const budget = 2_000_000; // UTF-16 code units of serialized catalog data
let size = 0;

export function clearCatalog() {
  entries.clear();
  pending.clear();
  size = 0;
}

export function readCatalog<T>(method: ReadMethod, params: object, load: () => Promise<T>, force = false): Promise<T> {
  const key = JSON.stringify([method, params]);
  const cached = entries.get(key);
  const lifetime = ttl[method] * 60000;
  function refresh() {
    const current = pending.get(key);
    if (current) return current as Promise<T>;
    const task = load().then(value => {
      if (pending.get(key) !== task) return value;
      const units = JSON.stringify(value)?.length || 0;
      if (units && units <= budget && !(Array.isArray(value) && !value.length && method !== "getBrowsePresets")) {
        size -= entries.get(key)?.size || 0;
        entries.delete(key);
        entries.set(key, { value, until: Date.now() + lifetime, size: units });
        size += units;
        while (size > budget || entries.size > 48) {
          const oldest = entries.keys().next().value!;
          size -= entries.get(oldest)!.size;
          entries.delete(oldest);
        }
      }
      return value;
    }).finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
    pending.set(key, task);
    return task;
  }
  if (!force && cached && cached.until > Date.now()) {
    timings.hits++;
    entries.delete(key);
    entries.set(key, cached);
    if (cached.until - Date.now() < lifetime / 5) void refresh().catch(() => {});
    return Promise.resolve(cached.value as T);
  }
  return refresh();
}
