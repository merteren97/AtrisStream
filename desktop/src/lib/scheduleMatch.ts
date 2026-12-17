import type { AnimeScheduleItem, WatchlistItem } from "../types/models";
import { normalizeEpochMs } from "./countdown.ts";

function titleKey(value?: string | null) {
  return value?.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

function confidence(row: WatchlistItem, anime: AnimeScheduleItem) {
  let sharedId = false;
  for (const key of ["anilistId", "malId", "livechartId"] as const) {
    const a = row.externalIds?.[key], b = anime.externalIds[key];
    if (!a || !b) continue;
    if (a !== b) return 0;
    sharedId = true;
  }
  if (sharedId || (row.sourceId === anime.linkedSourceId && row.mediaId === anime.linkedMediaId)
      || (row.sourceId === "schedule_pending" && row.mediaId === anime.id)) return 2;
  if (row.year && anime.seasonYear && row.year !== anime.seasonYear) return 0;
  const title = titleKey(row.title);
  return title && [anime.title, anime.englishTitle, anime.romajiTitle, anime.nativeTitle, ...anime.altTitles]
    .some(name => titleKey(name) === title) ? 1 : 0;
}

// Do not persist inferred links or replace the source's playback identity.
export function scheduleLinks(rows: WatchlistItem[], entries: AnimeScheduleItem[]) {
  const links = new Map<WatchlistItem, AnimeScheduleItem>();
  for (const row of rows) {
    if (row.type !== "ANIME") continue;
    let best = 0;
    const matches = new Map<string, AnimeScheduleItem>();
    for (const entry of entries) {
      const score = confidence(row, entry);
      if (!score || score < best) continue;
      if (score > best) matches.clear();
      best = score;
      const previous = matches.get(entry.id);
      if (!previous || (normalizeEpochMs(entry.nextAiringAt) ?? Infinity) < (normalizeEpochMs(previous.nextAiringAt) ?? Infinity)) {
        matches.set(entry.id, entry);
      }
    }
    if (matches.size === 1) links.set(row, Array.from(matches.values())[0]);
  }
  return links;
}

export function upcomingLinks(rows: WatchlistItem[], entries: AnimeScheduleItem[], now: number) {
  return scheduleLinks(rows, entries.filter(entry => (normalizeEpochMs(entry.nextAiringAt) ?? 0) > now));
}
