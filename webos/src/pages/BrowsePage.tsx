import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MediaCardTile } from "../components/MediaCardTile";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { useTvStore } from "../store/tvStore";
import {
  AnimeScheduleItem,
  AnimeSeason,
  BrowsePreset,
  MediaCard,
  MediaType,
} from "../types";

interface BrowsePageProps {
  mediaType: MediaType;
}

type AnimeTab = "discover" | "seasonal" | "schedule";

export function BrowsePage({ mediaType }: BrowsePageProps) {
  const sources = useTvStore((s) => s.sources);
  const prefs = useTvStore((s) => s.preferences);
  const openDetails = useTvStore((s) => s.openDetails);
  const openSearchWithQuery = useTvStore((s) => s.openSearchWithQuery);
  const t = (k: Parameters<typeof translate>[1]) => translate(prefs.language, k);

  const primaryForType =
    mediaType === "MOVIE"
      ? prefs.primaryMovieSourceId
      : mediaType === "TV"
      ? prefs.primaryTvSourceId
      : mediaType === "ANIME"
      ? prefs.primaryAnimeSourceId
      : null;

  const matchingSources = useMemo(
    () =>
      sources.filter(
        (s) =>
          s.enabled &&
          (s.supportedTypes.length === 0 || s.supportedTypes.indexOf(mediaType) >= 0)
      ),
    [sources, mediaType]
  );

  const [sourceId, setSourceId] = useState<string>("");
  const [animeTab, setAnimeTab] = useState<AnimeTab>("discover");
  const [presets, setPresets] = useState<BrowsePreset[]>([]);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<MediaCard[]>([]);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Anime seasonal / schedule state
  const [season, setSeason] = useState<AnimeSeason>("FALL");
  const [seasonYear] = useState<number>(new Date().getFullYear());
  const [scheduleItems, setScheduleItems] = useState<AnimeScheduleItem[]>([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);

  const activeSource = useMemo(() => {
    if (matchingSources.length === 0) return undefined;
    const picked = matchingSources.find((s) => s.id === sourceId);
    if (picked) return picked;
    const primary = primaryForType
      ? matchingSources.find((s) => s.id === primaryForType)
      : undefined;
    return primary || matchingSources[0];
  }, [matchingSources, sourceId, primaryForType]);

  useEffect(() => {
    setAnimeTab("discover");
    setPage(1);
    setPresetId(null);
    if (primaryForType && matchingSources.some((s) => s.id === primaryForType)) {
      setSourceId(primaryForType);
    } else if (matchingSources[0]) {
      setSourceId(matchingSources[0].id);
    }
  }, [mediaType]);

  const key = JSON.stringify([activeSource?.id, mediaType, activeSource?.sha256, activeSource?.version]);
  useEffect(() => {
    setLoadedKey("");
    if (!activeSource) return;
    let cancelled = false;
    setPresets([]);
    setItems([]);
    setPage(1);
    setLoading(true);
    tvApi.getBrowsePresets(activeSource.id, mediaType).catch(() => []).then(list => {
      if (cancelled) return;
      setPresets(list);
      const def = list.find(p => p.isDefault) || list[0];
      setPresetId(def?.id || null);
      setLoadedKey(key);
    });
    return () => { cancelled = true; };
  }, [key]);

  useEffect(() => {
    if (!activeSource || animeTab !== "discover" || loadedKey !== key) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    tvApi
      .browseMedia(
        activeSource.id,
        mediaType,
        page,
        presetId ? { presetId } : null
      )
      .then((res) => {
        if (cancelled) return;
        setItems(res.items || []);
        setHasNextPage(Boolean(res.hasNextPage));
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : "Failed to browse");
        setItems([]);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [key, loadedKey, presetId, page, animeTab]);

  useEffect(() => {
    if (mediaType !== "ANIME" || animeTab === "discover") return;
    let cancelled = false;
    setScheduleLoading(true);
    const req =
      animeTab === "seasonal"
        ? tvApi.getSeasonalAnime(season, seasonYear)
        : tvApi.getWeeklyAnimeSchedule();
    req
      .then((res) => {
        if (!cancelled) {
          setScheduleItems(res.items || []);
          setScheduleLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setScheduleItems([]);
          setScheduleLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mediaType, animeTab, season, seasonYear]);

  const title =
    mediaType === "MOVIE"
      ? t("movies")
      : mediaType === "TV"
      ? t("series")
      : t("anime");

  return (
    <div>
      <div className="tv-header">
        <div style={{ display: "flex", alignItems: "center", gap: 22, flexWrap: "wrap" }}>
          <h1 className="tv-title">{title}</h1>

          {mediaType === "ANIME" && (
            <div style={{ display: "flex", gap: 18 }}>
              <button
                type="button"
                data-tv-focusable="true"
                className={`tv-underline-tab${animeTab === "discover" ? " active" : ""}`}
                onClick={() => setAnimeTab("discover")}
              >
                {t("discoverTab")}
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                className={`tv-underline-tab${animeTab === "seasonal" ? " active" : ""}`}
                onClick={() => setAnimeTab("seasonal")}
              >
                {t("seasonalTab")}
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                className={`tv-underline-tab${animeTab === "schedule" ? " active" : ""}`}
                onClick={() => setAnimeTab("schedule")}
              >
                {t("scheduleTab")}
              </button>
            </div>
          )}
        </div>

        {animeTab === "discover" && activeSource && (
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              data-tv-focusable="true"
              className="tv-btn"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft size={16} />
              <span>{t("prevPage")}</span>
            </button>
            <span className="tabular-nums" style={{ fontSize: 14, color: "var(--tv-text-muted)" }}>
              {t("pageLabel")} {page}
            </span>
            <button
              type="button"
              data-tv-focusable="true"
              className="tv-btn"
              disabled={!hasNextPage || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              <span>{t("nextPage")}</span>
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>

      {animeTab === "discover" && (
        <>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
            {matchingSources.map((src) => (
              <button
                key={src.id}
                type="button"
                data-tv-focusable="true"
                className={`tv-btn${activeSource?.id === src.id ? " tv-btn-primary" : ""}`}
                onClick={() => {
                  setSourceId(src.id);
                  setPage(1);
                }}
              >
                <span>{src.name}</span>
              </button>
            ))}
          </div>

          {presets.length > 0 && (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 18 }}>
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${presetId === p.id ? " tv-btn-primary" : ""}`}
                  onClick={() => {
                    setPresetId(p.id);
                    setPage(1);
                  }}
                >
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          )}

          {!activeSource ? (
            <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
              {t("browseEmpty")}
            </div>
          ) : loading ? (
            <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
              {t("buffering")}
            </div>
          ) : errorMsg ? (
            <div className="tv-panel" style={{ color: "#fda4af" }}>
              {errorMsg}
            </div>
          ) : items.length === 0 ? (
            <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
              {t("noResults")}
            </div>
          ) : (
            <div className="tv-grid">
              {items.slice(0, 36).map((card) => (
                <MediaCardTile
                  key={`${activeSource.id}-${card.id}`}
                  title={card.title}
                  subtitle={
                    card.year
                      ? `${card.year}${card.rating ? ` · ★ ${card.rating}` : ""}`
                      : card.subtitle
                  }
                  posterUrl={card.posterUrl}
                  onSelect={() =>
                    openDetails({
                      sourceId: card.sourceId || activeSource.id,
                      mediaId: card.id,
                      mediaType: card.type || mediaType,
                      title: card.title,
                    })
                  }
                />
              ))}
            </div>
          )}
        </>
      )}

      {animeTab !== "discover" && (
        <>
          {animeTab === "seasonal" && (
            <div style={{ display: "flex", gap: 10, marginBottom: 18 }}>
              {(["WINTER", "SPRING", "SUMMER", "FALL"] as AnimeSeason[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${season === s ? " tv-btn-primary" : ""}`}
                  onClick={() => setSeason(s)}
                >
                  <span>
                    {s === "WINTER"
                      ? t("winter")
                      : s === "SPRING"
                      ? t("spring")
                      : s === "SUMMER"
                      ? t("summer")
                      : t("fall")}{" "}
                    {seasonYear}
                  </span>
                </button>
              ))}
            </div>
          )}

          {scheduleLoading ? (
            <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
              {t("buffering")}
            </div>
          ) : (
            <div className="tv-grid">
              {scheduleItems.slice(0, 40).map((item) => (
                <MediaCardTile
                  key={item.id}
                  title={item.title}
                  subtitle={
                    item.nextAiringEpisode
                      ? `${t("epShort")} ${item.nextAiringEpisode}${
                          item.rating ? ` · ★ ${item.rating}` : ""
                        }`
                      : item.format || undefined
                  }
                  posterUrl={item.posterUrl}
                  onSelect={() => {
                    if (item.linkedSourceId && item.linkedMediaId) {
                      openDetails({
                        sourceId: item.linkedSourceId,
                        mediaId: item.linkedMediaId,
                        mediaType: "ANIME",
                        title: item.title,
                      });
                    } else {
                      openSearchWithQuery(item.title);
                    }
                  }}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
