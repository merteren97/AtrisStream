import type { SubtitleTrack } from "../types";
import { tvApi } from "./lunaClient";

export async function prepareSubtitles(tracks: SubtitleTrack[], cancelled = () => false) {
  type Registered = SubtitleTrack & { proxiedUrl: string };
  const result: Registered[] = [];
  let index = 0;
  async function next() {
    while (!cancelled() && index < tracks.length) {
      const i = index++;
      const sub = tracks[i];
      try {
        const proxiedUrl = await tvApi.registerProxySubtitle(sub.url, sub.headers || {}, sub.format || "VTT");
        result[i] = { ...sub, proxiedUrl };
      } catch {
        // A broken track should not suppress the other languages.
      }
    }
  }
  await Promise.all([next(), next(), next()]);
  return result.filter(Boolean);
}
