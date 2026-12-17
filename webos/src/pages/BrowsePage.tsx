import { Bookmark, BookmarkCheck, ChevronLeft, ChevronRight, Film } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MediaCardTile } from "../components/MediaCardTile";
import { SeasonalAnimeModal } from "../components/SeasonalAnimeModal";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { setTvFocus } from "../lib/spatialNav";
import { AnimeTab, useTvStore } from "../store/tvStore";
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

export function BrowsePage({ mediaType }: BrowsePageProps) {
  const sources = useTvStore((s) => s.sources);
  const prefs = useTvStore((s) => s.preferences);
  const browseState = useTvStore((s) => s.browseState);
  const setBrowseState = useTvStore((s) => s.setBrowseState);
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

  const sourceId = browseState.sourceIdByType[mediaType] || "";
  const setSourceId = useCallback(
    (nextId: string) => {
      const prev = useTvStore.getState().browseState.sourceIdByType;
      setBrowseState({ sourceIdByType: { ...prev, [mediaType]: nextId } });
    },
    [mediaType, setBrowseState]
  );

  const animeTab: AnimeTab = mediaType === "ANIME" ? browseState.animeTab : "discover";
  const setAnimeTab = useCallback(
    (nextTab: AnimeTab) => setBrowseState({ animeTab: nextTab }),
    [setBrowseState]
  );

  const [presets, setPresets] = useState<BrowsePreset[]>([]);
  const presetId = browseState.presetIdByType[mediaType] ?? null;
  const setPresetId = useCallback(
    (nextPresetId: string | null) => {
      const prev = useTvStore.getState().browseState.presetIdByType;
      setBrowseState({ presetIdByType: { ...prev, [mediaType]: nextPresetId } });
    },
    [mediaType, setBrowseState]
  );

  const [loadedKey, setLoadedKey] = useState("");
  const page = browseState.pageByType[mediaType] ?? 1;
  const setPage = useCallback(
    (updater: number | ((prev: number) => number)) => {
      const prevMap = useTvStore.getState().browseState.pageByType;
      const curPage = prevMap[mediaType] ?? 1;
      const nextPage = typeof updater === "function" ? updater(curPage) : updater;
      setBrowseState({ pageByType: { ...prevMap, [mediaType]: nextPage } });
    },
    [mediaType, setBrowseState]
  );

  const [items, setItems] = useState<MediaCard[]>([]);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Anime seasonal / schedule state
  const season = browseState.season;
  const setSeason = useCallback(
    (nextSeason: AnimeSeason) => setBrowseState({ season: nextSeason }),
    [setBrowseState]
  );
  const seasonYear = browseState.seasonYear;
  const [scheduleItems, setScheduleItems] = useState<AnimeScheduleItem[]>([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [selectedScheduleItemId, setSelectedScheduleItemId] = useState<string | null>(null);
  const [togglingWatchlistId, setTogglingWatchlistId] = useState<string | null>(null);
  const lastModalTriggerRef = useRef<HTMLElement | null>(null);
  const restoredFocusRef = useRef(false);

  const selectedScheduleItem = useMemo(
    () => scheduleItems.find((i) => i.id === selectedScheduleItemId) || null,
    [scheduleItems, selectedScheduleItemId]
  );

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
    setSelectedScheduleItemId(null);
    if (!sourceId) {
      if (primaryForType && matchingSources.some((s) => s.id === primaryForType)) {
        setSourceId(primaryForType);
      } else if (matchingSources[0]) {
        setSourceId(matchingSources[0].id);
      }
    }
  }, [mediaType, primaryForType, matchingSources, sourceId, setSourceId]);

  const key = JSON.stringify([activeSource?.id, mediaType, activeSource?.sha256, activeSource?.version]);
  useEffect(() => {
    setLoadedKey("");
    if (!activeSource) return;
    let cancelled = false;
    setPresets([]);
    setItems([]);
    setLoading(true);
    tvApi.getBrowsePresets(activeSource.id, mediaType).catch(() => []).then(list => {
      if (cancelled) return;
      setPresets(list);
      const savedPresetId = useTvStore.getState().browseState.presetIdByType[mediaType];
      const hasSaved = savedPresetId && list.some((p) => p.id === savedPresetId);
      if (!hasSaved) {
        const def = list.find(p => p.isDefault) || list[0];
        setPresetId(def?.id || null);
      }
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

  useEffect(() => {
    if (
      mediaType !== "ANIME" ||
      animeTab === "discover" ||
      scheduleLoading ||
      selectedScheduleItemId ||
      restoredFocusRef.current ||
      !browseState.lastFocusedScheduleItemId
    ) {
      return;
    }
    const targetId = browseState.lastFocusedScheduleItemId;
    if (!scheduleItems.some((item) => item.id === targetId)) return;
    const escaped = targetId.replace(/["\\]/g, "\\$&");
    const el = document.querySelector<HTMLElement>(
      `[data-tv-schedule-card-id="${escaped}"]`
    );
    if (el) {
      restoredFocusRef.current = true;
      setTvFocus(el);
    }
  }, [
    mediaType,
    animeTab,
    scheduleLoading,
    scheduleItems,
    selectedScheduleItemId,
    browseState.lastFocusedScheduleItemId,
  ]);

  const handleOpenScheduleModal = useCallback(
    (itemId: string) => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        lastModalTriggerRef.current = active;
      }
      setBrowseState({ lastFocusedScheduleItemId: itemId });
      setSelectedScheduleItemId(itemId);
    },
    [setBrowseState]
  );

  const handleCloseScheduleModal = useCallback(() => {
    const closingId = selectedScheduleItemId;
    setSelectedScheduleItemId(null);
    window.setTimeout(() => {
      const trigger = lastModalTriggerRef.current;
      if (trigger && document.body.contains(trigger)) {
        setTvFocus(trigger);
        return;
      }
      if (closingId) {
        const escaped = closingId.replace(/["\\]/g, "\\$&");
        const fallback = document.querySelector<HTMLElement>(
          `[data-tv-schedule-card-id="${escaped}"]`
        );
        if (fallback) setTvFocus(fallback);
      }
    }, 0);
  }, [selectedScheduleItemId]);

  const handleToggleScheduleWatchlist = useCallback(
    async (item: AnimeScheduleItem) => {
      if (togglingWatchlistId === item.id) return;
      setTogglingWatchlistId(item.id);
      try {
        const removeSourceId = item.linkedSourceId || "anilist";
        const removeMediaId = item.linkedMediaId || item.id;
        const next = await tvApi.toggleWatchlist({
          sourceId: item.isInWatchlist ? removeSourceId : "anilist",
          mediaId: item.isInWatchlist ? removeMediaId : item.id,
          type: "ANIME",
          title: item.title,
          posterUrl: item.posterUrl,
          year: item.seasonYear ?? null,
          rating: item.rating ?? null,
          addedAt: Date.now(),
          externalIds: item.externalIds,
          nextAiringAt: item.nextAiringAt ?? null,
          nextAiringEpisode: item.nextAiringEpisode ?? null,
        });
        setScheduleItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  isInWatchlist: next,
                  linkedSourceId: next ? entry.linkedSourceId || "anilist" : null,
                  linkedMediaId: next ? entry.linkedMediaId || entry.id : null,
                }
              : entry
          )
        );
      } finally {
        setTogglingWatchlistId((cur) => (cur === item.id ? null : cur));
      }
    },
    [togglingWatchlistId]
  );

  const handleOpenScheduleSource = useCallback(
    (item: AnimeScheduleItem) => {
      setBrowseState({ lastFocusedScheduleItemId: item.id });
      setSelectedScheduleItemId(null);
      if (item.linkedSourceId && item.linkedMediaId && item.linkedSourceId !== "anilist") {
        openDetails({
          sourceId: item.linkedSourceId,
          mediaId: item.linkedMediaId,
          mediaType: "ANIME",
          title: item.title,
        });
      } else {
        openSearchWithQuery(item.title);
      }
    },
    [openDetails, openSearchWithQuery, setBrowseState]
  );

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
              <button type="button" className="tv-btn" data-tv-focusable="true" disabled={seasonYear <= 2000}
                onClick={() => setBrowseState({ seasonYear: seasonYear - 1 })}>
                <ChevronLeft size={18} />{seasonYear - 1}
              </button>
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
              <button type="button" className="tv-btn" data-tv-focusable="true"
                disabled={seasonYear >= new Date().getFullYear() + 5}
                onClick={() => setBrowseState({ seasonYear: seasonYear + 1 })}>
                {seasonYear + 1}<ChevronRight size={18} />
              </button>
            </div>
          )}

          {scheduleLoading ? (
            <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
              {t("buffering")}
            </div>
          ) : (
            <div className="tv-grid">
              {scheduleItems.slice(0, 40).map((item) => {
                const cardSubtitle = item.nextAiringEpisode
                  ? `${t("epShort")} ${item.nextAiringEpisode}${
                      item.rating ? ` · ★ ${item.rating}` : ""
                    }`
                  : item.format || undefined;
                return (
                  <div key={item.id} className="tv-card-wrap">
                    <button
                      type="button"
                      data-tv-focusable="true"
                      data-tv-schedule-card-id={item.id}
                      className="tv-card"
                      onClick={() => handleOpenScheduleModal(item.id)}
                    >
                      <div className="tv-card-thumb poster">
                        {item.posterUrl ? (
                          <img
                            src={item.posterUrl}
                            alt={item.title}
                            loading="lazy"
                            decoding="async"
                          />
                        ) : (
                          <div
                            style={{
                              width: "100%",
                              height: "100%",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              color: "var(--tv-text-dim)",
                            }}
                          >
                            <Film size={32} />
                          </div>
                        )}
                      </div>
                      <div className="tv-card-body">
                        <div className="tv-card-title">{item.title}</div>
                        {cardSubtitle && <div className="tv-card-meta">{cardSubtitle}</div>}
                      </div>
                    </button>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      data-tv-schedule-watchlist-id={item.id}
                      className={`tv-card-watchlist-btn${item.isInWatchlist ? " active" : ""}`}
                      aria-pressed={item.isInWatchlist}
                      aria-label={
                        item.isInWatchlist ? t("removeFromWatchlist") : t("addWatchlist")
                      }
                      title={
                        item.isInWatchlist ? t("removeFromWatchlist") : t("addWatchlist")
                      }
                      disabled={togglingWatchlistId === item.id}
                      onClick={() => void handleToggleScheduleWatchlist(item)}
                    >
                      {item.isInWatchlist ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {selectedScheduleItem && (
        <SeasonalAnimeModal
          item={selectedScheduleItem}
          language={prefs.language}
          togglingWatchlist={togglingWatchlistId === selectedScheduleItem.id}
          onToggleWatchlist={(item) => void handleToggleScheduleWatchlist(item)}
          onOpenSource={handleOpenScheduleSource}
          onClose={handleCloseScheduleModal}
        />
      )}
    </div>
  );
}
