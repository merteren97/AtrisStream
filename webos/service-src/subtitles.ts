import { httpGetText } from "./httpClient";
import { ExternalSubtitleQuery, SubtitleFormat, SubtitleTrack } from "./types";

function normalizeImdbId(raw?: string | null): string | null {
  if (!raw) return null;
  const m = /(tt\d+)/i.exec(raw.trim());
  return m ? m[1].toLowerCase() : null;
}

function inferFormat(url: string): SubtitleFormat {
  const lower = url.split("?")[0].toLowerCase();
  if (lower.slice(-4) === ".srt") return "SRT";
  if (lower.slice(-4) === ".ass" || lower.slice(-4) === ".ssa") return "ASS";
  return "VTT";
}

async function resolveImdbId(query: ExternalSubtitleQuery): Promise<string | null> {
  const direct = normalizeImdbId(query.imdbId);
  if (direct) return direct;

  if (query.anilistId) {
    try {
      const raw = await httpGetText(
        `https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(String(query.anilistId))}`
      );
      const parsed = JSON.parse(raw) as { mappings?: { imdb_id?: string } };
      const mapped = normalizeImdbId(parsed?.mappings?.imdb_id);
      if (mapped) return mapped;
    } catch {
      // fallback to Cinemeta
    }
  }

  const trimmed = (query.title || "").trim();
  if (!trimmed) return null;
  const catalog = query.mediaType === "MOVIE" ? "movie" : "series";
  try {
    const raw = await httpGetText(
      `https://v3-cinemeta.strem.io/catalog/${catalog}/top/search=${encodeURIComponent(trimmed)}.json`
    );
    const parsed = JSON.parse(raw) as { metas?: Array<{ imdb_id?: string; id?: string }> };
    const first = parsed.metas && parsed.metas[0];
    return normalizeImdbId(first?.imdb_id || first?.id);
  } catch {
    return null;
  }
}

export async function searchExternalSubtitles(
  query: ExternalSubtitleQuery
): Promise<SubtitleTrack[]> {
  if (query.mediaType === "LIVE") return [];
  const targetLang = (query.lang || "tr").trim().toLowerCase() || "tr";
  const imdbId = await resolveImdbId(query);
  if (!imdbId) return [];

  const isMovie = query.mediaType === "MOVIE";
  const videoId = isMovie
    ? imdbId
    : `${imdbId}:${query.season || 1}:${query.episode || 1}`;
  const kind = isMovie ? "movie" : "series";

  const urls = [
    `https://opensubtitles-v3.strem.io/subtitles/${kind}/${videoId}.json`,
    `https://sub.wyzie.ru/search?id=${encodeURIComponent(imdbId)}${
      !isMovie ? `&season=${query.season || 1}&episode=${query.episode || 1}` : ""
    }`,
  ];

  const tracks: SubtitleTrack[] = [];
  const seen = new Set<string>();

  for (let u = 0; u < urls.length; u += 1) {
    try {
      const raw = await httpGetText(urls[u]);
      const data = JSON.parse(raw) as
        | { subtitles?: Array<{ url?: string; lang?: string; id?: string }> }
        | Array<{ url?: string; language?: string; display?: string; format?: string }>;

      const list = Array.isArray(data)
        ? data.map((s) => ({
            url: s.url || "",
            lang: s.language || "und",
            label: s.display || s.language || "Subtitle",
            fmt: s.format,
          }))
        : (data.subtitles || []).map((s) => ({
            url: s.url || "",
            lang: s.lang || "und",
            label: s.lang || "Subtitle",
            fmt: undefined,
          }));

      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (!item.url || seen.has(item.url)) continue;
        seen.add(item.url);
        tracks.push({
          url: item.url,
          language: item.lang.toLowerCase(),
          label: item.label,
          format: item.fmt ? (item.fmt.toUpperCase() as SubtitleFormat) : inferFormat(item.url),
          headers: {},
          isExternal: true,
        });
      }
    } catch {
      // Ignore individual provider error
    }
  }

  // Sort target language first
  tracks.sort((a, b) => {
    const aMatch = a.language.indexOf(targetLang) >= 0 ? 0 : 1;
    const bMatch = b.language.indexOf(targetLang) >= 0 ? 0 : 1;
    return aMatch - bMatch;
  });

  return tracks.slice(0, 25);
}
