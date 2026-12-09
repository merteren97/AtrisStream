import type { AnimeSeason } from "../types/models";

/**
 * Normalizes a timestamp that may be in seconds or milliseconds to milliseconds.
 */
export function normalizeEpochMs(ts: number | null | undefined): number | null {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null;
  return ts < 1_000_000_000_000 ? ts * 1000 : ts;
}

/**
 * Formats a compact relative countdown such as "1g 4s" (TR) or "1d 4h" (EN).
 */
export function formatAiringCountdown(
  airingAt: number | null | undefined,
  lang: string,
  nowMs: number = Date.now()
): string | null {
  const targetMs = normalizeEpochMs(airingAt);
  if (!targetMs) return null;
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return null;

  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);

  const isEn = lang === "en";
  const dUnit = isEn ? "d" : "g";
  const hUnit = isEn ? "h" : "s";
  const mUnit = isEn ? "m" : "dk";

  if (days > 0) {
    return hours > 0 ? `${days}${dUnit} ${hours}${hUnit}` : `${days}${dUnit}`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}${hUnit} ${mins}${mUnit}` : `${hours}${hUnit}`;
  }
  return `${Math.max(1, mins)}${mUnit}`;
}

/**
 * Formats "Ep 8 · 1g 4s" (TR) or "Ep 8 · 1d 4h" (EN) for cards and badges.
 */
export function formatNextAiringBadge(
  nextEpisode: number | null | undefined,
  airingAt: number | null | undefined,
  lang: string,
  nowMs: number = Date.now()
): string | null {
  const countdown = formatAiringCountdown(airingAt, lang, nowMs);
  if (!countdown) return null;
  if (nextEpisode && nextEpisode > 0) {
    return `Ep ${nextEpisode} · ${countdown}`;
  }
  return countdown;
}

/**
 * Formats local clock time like "18:30".
 */
export function formatLocalAirTime(
  airingAt: number | null | undefined
): string | null {
  const targetMs = normalizeEpochMs(airingAt);
  if (!targetMs) return null;
  const date = new Date(targetMs);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * Returns 0 = Monday .. 6 = Sunday in local time.
 */
export function getLocalWeekdayIndex(ts: number | null | undefined): number {
  const targetMs = normalizeEpochMs(ts) ?? Date.now();
  const jsDay = new Date(targetMs).getDay(); // 0 = Sun, 1 = Mon, ...
  return (jsDay + 6) % 7;
}

/**
 * Returns the current anime season & year based on current month.
 */
export function getCurrentAnimeSeason(): { season: AnimeSeason; year: number } {
  const now = new Date();
  const month = now.getMonth() + 1; // 1..12
  const year = now.getFullYear();
  if (month <= 3) return { season: "WINTER", year };
  if (month <= 6) return { season: "SPRING", year };
  if (month <= 9) return { season: "SUMMER", year };
  return { season: "FALL", year };
}
