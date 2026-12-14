import {
  ArrowLeft,
  ArrowLeftRight,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  Film,
  Play,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SourceSwitcherOverlay } from "../components/SourceSwitcherOverlay";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { setTvFocus } from "../lib/spatialNav";
import { useTvStore } from "../store/tvStore";
import { Episode, MediaDetails, WatchProgress } from "../types";

export function DetailsPage() {
  const target = useTvStore((s) => s.detailsTarget);
  const sources = useTvStore((s) => s.sources);
  const goBack = useTvStore((s) => s.goBack);
  const openDetails = useTvStore((s) => s.openDetails);
  const openPlayer = useTvStore((s) => s.openPlayer);
  const lang = useTvStore((s) => s.preferences.language);
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);

  const [details, setDetails] = useState<MediaDetails | null>(null);
  const [selectedSeason, setSelectedSeason] = useState(1);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [episodePage, setEpisodePage] = useState(0);
  const [saved, setSaved] = useState(false);
  const [allProgress, setAllProgress] = useState<WatchProgress[]>([]);
  const [latestProgress, setLatestProgress] = useState<WatchProgress | null>(null);
  const [descExpanded, setDescExpanded] = useState(false);
  const [posterBroken, setPosterBroken] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const lastFetchedEpisodesKeyRef = useRef<string | null>(null);

  const sourceName = useMemo(() => {
    if (!target) return "";
    return sources.find((s) => s.id === target.sourceId)?.name || target.sourceId;
  }, [sources, target]);

  const reloadProgress = async (srcId: string, medId: string) => {
    const [prog, list] = await Promise.all([
      tvApi.getLatestProgress(srcId, medId).catch(() => null),
      tvApi.getAllProgress(srcId, medId).catch(() => []),
    ]);
    setLatestProgress(prog);
    setAllProgress(list);
  };

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    setDescExpanded(false);
    setPosterBroken(false);
    setSwitcherOpen(false);
    setEpisodePage(0);
    lastFetchedEpisodesKeyRef.current = null;

    Promise.all([
      tvApi.getDetails(target.sourceId, target.mediaId, target.mediaType),
      tvApi.isSavedToWatchlist(target.sourceId, target.mediaId).catch(() => false),
      tvApi.getLatestProgress(target.sourceId, target.mediaId).catch(() => null),
      tvApi.getAllProgress(target.sourceId, target.mediaId).catch(() => []),
    ])
      .then(([d, isSaved, prog, progList]) => {
        if (cancelled) return;
        setDetails(d);
        setSaved(isSaved);
        setLatestProgress(prog);
        setAllProgress(progList);
        const firstSeason = d.seasons[0]?.seasonNumber ?? 1;
        setSelectedSeason(prog?.seasonNumber ?? firstSeason);
        setEpisodes(d.seasons[0]?.episodes || []);
        setLoading(false);
        window.setTimeout(() => {
          const playBtn = document.querySelector<HTMLElement>("[data-tv-details-play='true']");
          if (playBtn) setTvFocus(playBtn);
        }, 50);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : "Failed to load details");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  // Load the local player chunk after the detail view has painted.
  useEffect(() => {
    if (!details) return;
    const timer = window.setTimeout(() => {
      void import("../components/WebOsVideoPlayer").catch(() => {});
    }, 350);
    return () => window.clearTimeout(timer);
  }, [details]);

  const seasonCount = details?.seasons.length ?? 0;
  const effectiveSeasons = useMemo(() => {
    if (!details) return [];
    if (details.seasons.length > 0) return details.seasons;
    if (details.type === "TV" || details.type === "ANIME") {
      return [
        {
          seasonNumber: 1,
          name: lang === "en" ? "Season 1" : "1. Sezon",
          episodes: [],
        },
      ];
    }
    return [];
  }, [details, seasonCount, lang]);

  useEffect(() => {
    setEpisodePage(0);
    if (!details || effectiveSeasons.length === 0) return;
    const match = effectiveSeasons.find((s) => s.seasonNumber === selectedSeason);
    if (match && match.episodes && match.episodes.length > 0) {
      setEpisodes(match.episodes);
      return;
    }
    const fetchKey = `${details.sourceId}:${details.id}:${selectedSeason}`;
    if (lastFetchedEpisodesKeyRef.current === fetchKey) return;
    lastFetchedEpisodesKeyRef.current = fetchKey;

    let cancelled = false;
    void tvApi
      .getEpisodes(details.sourceId, details.id, selectedSeason)
      .then((list) => {
        if (!cancelled) setEpisodes(list);
      })
      .catch(() => {
        if (!cancelled) setEpisodes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [details?.sourceId, details?.id, details?.type, seasonCount, selectedSeason]);

  const progressByEp = useMemo(() => {
    const map = new Map<string, WatchProgress>();
    for (let i = 0; i < allProgress.length; i += 1) {
      const p = allProgress[i];
      map.set(`${p.seasonNumber ?? 1}:${p.episodeNumber ?? 1}`, p);
    }
    return map;
  }, [allProgress]);

  if (!target) return null;

  const handleToggleWatchlist = async () => {
    if (!details) return;
    const next = await tvApi.toggleWatchlist({
      mediaId: details.id,
      sourceId: details.sourceId,
      type: details.type,
      title: details.title,
      posterUrl: details.posterUrl,
      year: details.year,
      rating: details.rating,
      addedAt: Date.now(),
    });
    setSaved(next);
  };

  const handlePlay = (seasonNum?: number | null, epNum?: number | null, epTitle?: string | null) => {
    if (!details) return;
    const progKey = `${seasonNum ?? 1}:${epNum ?? 1}`;
    const epProg = progressByEp.get(progKey) || latestProgress;
    const resumeMs =
      epProg &&
      epProg.seasonNumber === (seasonNum ?? null) &&
      epProg.episodeNumber === (epNum ?? null) &&
      !epProg.isCompleted
        ? epProg.positionMs
        : 0;
    openPlayer({
      sourceId: details.sourceId,
      mediaId: details.id,
      mediaType: details.type,
      title: details.title,
      posterUrl: details.posterUrl,
      seasonNumber: seasonNum ?? null,
      episodeNumber: epNum ?? null,
      episodeTitle: epTitle ?? null,
      resumePositionMs: resumeMs,
      episodes,
      externalIds: details.externalIds || null,
    });
  };

  const handleToggleEpWatched = async (ep: Episode, currentDone: boolean) => {
    if (!details) return;
    await tvApi.setEpisodeCompleted({
      sourceId: details.sourceId,
      mediaId: details.id,
      mediaType: details.type,
      title: details.title,
      posterUrl: details.posterUrl || null,
      seasonNumber: ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      completed: !currentDone,
    });
    await reloadProgress(details.sourceId, details.id);
  };

  const isLongDesc = Boolean(details?.description && details.description.length > 240);

  return (
    <div>
      <div className="tv-header">
        <button type="button" data-tv-focusable="true" className="tv-btn" onClick={() => goBack()}>
          <ArrowLeft size={18} />
          <span>{t("back")}</span>
        </button>
        {sourceName && <span className="tv-chip tv-chip-accent">{sourceName}</span>}
      </div>

      {loading ? (
        <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
          {t("buffering")}
        </div>
      ) : errorMsg || !details ? (
        <div className="tv-panel" style={{ color: "#fda4af" }}>
          {errorMsg || "Details unavailable"}
        </div>
      ) : (
        <>
          <div className="tv-hero">
            {details.posterUrl && !posterBroken ? (
              <img
                src={details.posterUrl}
                alt={details.title}
                className="tv-hero-poster"
                onError={() => setPosterBroken(true)}
              />
            ) : (
              <div
                className="tv-hero-poster"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--tv-text-dim)",
                }}
              >
                <Film size={44} />
              </div>
            )}

            <div style={{ flex: 1, minWidth: 0 }}>
              <h1 style={{ fontSize: 32, fontWeight: 800, marginBottom: 8 }}>{details.title}</h1>
              <div
                className="tabular-nums"
                style={{ fontSize: 15, color: "var(--tv-text-muted)", marginBottom: 10 }}
              >
                {[
                  details.type,
                  details.year,
                  details.rating ? `★ ${details.rating}` : null,
                  details.runtimeMinutes ? `${details.runtimeMinutes} min` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>

              {details.genres && details.genres.length > 0 && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
                  {details.genres.slice(0, 6).map((g) => (
                    <span key={g} className="tv-chip">
                      {g}
                    </span>
                  ))}
                </div>
              )}

              {details.description && (
                <div style={{ marginBottom: 18, maxWidth: 820 }}>
                  <p
                    className={!descExpanded && isLongDesc ? "tv-desc-clamped" : undefined}
                    style={{
                      fontSize: 15,
                      lineHeight: 1.55,
                      color: "var(--tv-text-muted)",
                    }}
                  >
                    {details.description}
                  </p>
                </div>
              )}

              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                <button
                  type="button"
                  data-tv-focusable="true"
                  data-tv-autofocus="true"
                  data-tv-details-play="true"
                  className="tv-btn tv-btn-primary"
                  onClick={() => {
                    const targetSeason = latestProgress?.seasonNumber ?? selectedSeason;
                    const targetEpNum = latestProgress?.episodeNumber;
                    const matchedEp =
                      episodes.find((e) => e.episodeNumber === targetEpNum) || episodes[0];
                    if (effectiveSeasons.length > 0 && matchedEp) {
                      handlePlay(targetSeason, matchedEp.episodeNumber, matchedEp.title);
                    } else if (details.type === "TV" || details.type === "ANIME") {
                      handlePlay(targetSeason, 1, null);
                    } else {
                      handlePlay(null, null, null);
                    }
                  }}
                >
                  <Play size={18} />
                  <span>{latestProgress ? t("resumePlay") : t("playNow")}</span>
                </button>

                <button
                  type="button"
                  data-tv-focusable="true"
                  className="tv-btn"
                  onClick={() => void handleToggleWatchlist()}
                >
                  {saved ? <BookmarkCheck size={18} /> : <Bookmark size={18} />}
                  <span>{saved ? t("inWatchlist") : t("addWatchlist")}</span>
                </button>

                {sources.filter((s) => s.enabled).length > 1 && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    className="tv-btn"
                    onClick={() => setSwitcherOpen(true)}
                  >
                    <ArrowLeftRight size={18} />
                    <span>{t("sourceSwitch")}</span>
                  </button>
                )}

                {isLongDesc && (
                  <button
                    type="button"
                    data-tv-focusable="true"
                    className="tv-btn"
                    onClick={() => setDescExpanded((v) => !v)}
                  >
                    <span>{descExpanded ? t("showLess") : t("readMore")}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {effectiveSeasons.length > 0 && (
            <div className="tv-section">
              <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
                {effectiveSeasons.map((s) => (
                  <button
                    key={s.seasonNumber}
                    type="button"
                    data-tv-focusable="true"
                    className={`tv-btn${
                      selectedSeason === s.seasonNumber ? " tv-btn-primary" : ""
                    }`}
                    onClick={() => setSelectedSeason(s.seasonNumber)}
                  >
                    <span>{s.name || `S${s.seasonNumber}`}</span>
                  </button>
                ))}
              </div>

              {episodes.length > 80 && (
                <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
                  {Array.from({ length: Math.ceil(episodes.length / 80) }, (_, pageIdx) => {
                    const startNum = pageIdx * 80 + 1;
                    const endNum = Math.min(episodes.length, (pageIdx + 1) * 80);
                    return (
                      <button
                        key={`ep-page-${pageIdx}`}
                        type="button"
                        data-tv-focusable="true"
                        className={`tv-btn${episodePage === pageIdx ? " tv-btn-primary" : ""}`}
                        onClick={() => setEpisodePage(pageIdx)}
                      >
                        <span>
                          {startNum}–{endNum}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))",
                  gap: 14,
                }}
              >
                {episodes.slice(episodePage * 80, (episodePage + 1) * 80).map((ep) => {
                  const prog = progressByEp.get(`${ep.seasonNumber}:${ep.episodeNumber}`);
                  const pct =
                    prog && prog.durationMs > 0
                      ? Math.min(100, (prog.positionMs / prog.durationMs) * 100)
                      : 0;
                  const done = Boolean(prog?.isCompleted);
                  return (
                    <div
                      key={`${ep.seasonNumber}-${ep.episodeNumber}`}
                      className="tv-panel"
                      style={{
                        position: "relative",
                        overflow: "hidden",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <button
                        type="button"
                        data-tv-focusable="true"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          textAlign: "left",
                          background: "transparent",
                          border: "none",
                          cursor: "pointer",
                          padding: 4,
                        }}
                        onClick={() => handlePlay(ep.seasonNumber, ep.episodeNumber, ep.title)}
                      >
                        <div
                          className="tabular-nums"
                          style={{ fontSize: 13, color: "var(--accent)", fontWeight: 700 }}
                        >
                          S{ep.seasonNumber} · E{ep.episodeNumber}
                        </div>
                        <div
                          style={{
                            fontSize: 15,
                            fontWeight: 600,
                            marginTop: 4,
                            color: "var(--tv-text)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {ep.title}
                        </div>
                      </button>

                      <button
                        type="button"
                        data-tv-focusable="true"
                        className={`tv-btn${done ? " tv-btn-primary" : ""}`}
                        style={{ padding: "8px 10px", flexShrink: 0 }}
                        onClick={() => void handleToggleEpWatched(ep, done)}
                        title={t("watched")}
                      >
                        <CheckCircle2 size={16} />
                      </button>

                      {pct > 2 && !done && (
                        <div className="tv-progress-bar">
                          <div className="tv-progress-fill" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {switcherOpen && (
            <SourceSwitcherOverlay
              currentSourceId={details.sourceId}
              currentMediaId={details.id}
              mediaType={details.type}
              title={details.title}
              externalIds={details.externalIds}
              onClose={() => setSwitcherOpen(false)}
              onSwitched={(newSourceId, newMediaId, newTitle) => {
                setSwitcherOpen(false);
                openDetails({
                  sourceId: newSourceId,
                  mediaId: newMediaId,
                  mediaType: details.type,
                  title: newTitle,
                });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
