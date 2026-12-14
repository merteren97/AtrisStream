import { CatalogRows } from "../components/CatalogRows";
import { Info, Package, Play, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MediaCardTile } from "../components/MediaCardTile";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { useTvStore } from "../store/tvStore";
import { HomeSection, WatchlistItem, WatchProgress } from "../types";

export function HomePage() {
  const sources = useTvStore((s) => s.sources);
  const selectedSourceId = useTvStore((s) => s.selectedHomeSourceId);
  const setSelectedSourceId = useTvStore((s) => s.setSelectedHomeSourceId);
  const setRoute = useTvStore((s) => s.setRoute);
  const openDetails = useTvStore((s) => s.openDetails);
  const openPlayer = useTvStore((s) => s.openPlayer);
  const lang = useTvStore((s) => s.preferences.language);
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);

  const [continueList, setContinueList] = useState<WatchProgress[]>([]);
  const [newEpWatchlist, setNewEpWatchlist] = useState<WatchlistItem[]>([]);
  const [sections, setSections] = useState<HomeSection[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [spotlightBroken, setSpotlightBroken] = useState(false);

  const enabledSources = sources.filter((s) => s.enabled);
  const enabledSourceIds = enabledSources.map((s) => s.id).join(",");

  const ready = useTvStore(s => s.bootstrapped);
  const generation = useRef(0);
  const selected = enabledSources.find(s => s.id === selectedSourceId);
  const loadData = async (force = false) => {
    const request = ++generation.current;
    if (!ready || !selectedSourceId) return;
    setLoading(true);
    setErrorMsg(null);
    setSpotlightBroken(false);
    void tvApi.getHomeHistory().then(({ progress, episodes }) => {
      if (request !== generation.current) return;
      setContinueList(progress);
      setNewEpWatchlist(episodes);
    }).catch(() => {});
    try {
      const home = await tvApi.getHome(selectedSourceId, force);
      if (request === generation.current) setSections(home);
    } catch (err) {
      if (request === generation.current) setErrorMsg(err instanceof Error ? err.message : "Failed to load catalog");
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };

  useEffect(() => {
    setSections([]);
    void loadData();
    return () => { generation.current++; };
  }, [ready, selectedSourceId, enabledSourceIds, selected?.sha256, selected?.version]);

  const featured = sections[0]?.items[0] || null;

  return (
    <div>
      <div className="tv-header">
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          {enabledSources.length > 0 && (
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--tv-text-muted)" }}>
              {t("activeSource")}:
            </span>
          )}
          {enabledSources.map((src) => (
            <button
              key={src.id}
              type="button"
              data-tv-focusable="true"
              className={`tv-btn${
                selectedSourceId === src.id ? " tv-btn-primary" : ""
              }`}
              onClick={() => setSelectedSourceId(src.id)}
            >
              <span>{src.name}</span>
            </button>
          ))}
        </div>

        {enabledSources.length > 0 && (
          <button
            type="button"
            data-tv-focusable="true"
            className="tv-btn"
            onClick={() => void loadData(true)}
          >
            <RefreshCw size={16} />
            <span>{t("refreshAll")}</span>
          </button>
        )}
      </div>

      {enabledSources.length === 0 ? (
        <div className="tv-panel" style={{ maxWidth: 820 }}>
          <h2 style={{ fontSize: 24, fontWeight: 700, marginBottom: 8 }}>
            {t("noSourcesBannerTitle")}
          </h2>
          <p style={{ fontSize: 15, color: "var(--tv-text-muted)", marginBottom: 20 }}>
            {t("noSourcesBannerDesc")}
          </p>
          <button
            type="button"
            data-tv-focusable="true"
            className="tv-btn tv-btn-primary"
            onClick={() => setRoute("resources")}
          >
            <Package size={18} />
            <span>{t("goToResources")}</span>
          </button>
        </div>
      ) : (
        <>
          {featured && (
            <section className="tv-spotlight">
              {(featured.backdropUrl || featured.posterUrl) && !spotlightBroken && (
                <img
                  src={featured.backdropUrl || featured.posterUrl || ""}
                  alt={featured.title}
                  className="tv-spotlight-bg"
                  decoding="async"
                  onError={() => setSpotlightBroken(true)}
                />
              )}
              <div className="tv-spotlight-scrim" />
              <div className="tv-spotlight-body">
                <div
                  className="tabular-nums"
                  style={{ fontSize: 13, color: "var(--accent)", fontWeight: 700, marginBottom: 6 }}
                >
                  {[featured.type, featured.year, featured.rating ? `★ ${featured.rating}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                <h1 style={{ fontSize: 34, fontWeight: 800, marginBottom: 16, lineHeight: 1.12 }}>
                  {featured.title}
                </h1>
                <div style={{ display: "flex", gap: 12 }}>
                  <button
                    type="button"
                    data-tv-focusable="true"
                    className="tv-btn tv-btn-primary"
                    onClick={() =>
                      openPlayer({
                        sourceId: featured.sourceId || selectedSourceId!,
                        mediaId: featured.id,
                        mediaType: featured.type,
                        title: featured.title,
                        posterUrl: featured.posterUrl,
                        resumePositionMs: 0,
                      })
                    }
                  >
                    <Play size={18} />
                    <span>{t("spotlightPlay")}</span>
                  </button>
                  <button
                    type="button"
                    data-tv-focusable="true"
                    className="tv-btn"
                    onClick={() =>
                      openDetails({
                        sourceId: featured.sourceId || selectedSourceId!,
                        mediaId: featured.id,
                        mediaType: featured.type,
                        title: featured.title,
                      })
                    }
                  >
                    <Info size={18} />
                    <span>{t("spotlightDetails")}</span>
                  </button>
                </div>
              </div>
            </section>
          )}

          {newEpWatchlist.length > 0 && (
            <section className="tv-section">
              <div className="tv-section-head">
                <h2 className="tv-section-title" style={{ color: "#4ade80" }}>
                  {t("newEpisodesTitle")}
                </h2>
              </div>
              <div className="tv-row">
                {newEpWatchlist.map((wl) => (
                  <MediaCardTile
                    key={`new-${wl.sourceId}-${wl.mediaId}`}
                    title={wl.title}
                    subtitle={
                      wl.unwatchedAheadCount
                        ? `+${wl.unwatchedAheadCount} ${t("epShort")}`
                        : wl.type
                    }
                    posterUrl={wl.posterUrl}
                    onSelect={() =>
                      openDetails({
                        sourceId: wl.sourceId,
                        mediaId: wl.mediaId,
                        mediaType: wl.type,
                        title: wl.title,
                      })
                    }
                  />
                ))}
              </div>
            </section>
          )}

          {continueList.length > 0 && (
            <section className="tv-section">
              <div className="tv-section-head">
                <h2 className="tv-section-title">{t("continueWatching")}</h2>
              </div>
              <div className="tv-row">
                {continueList.map((cw) => {
                  const pct =
                    cw.durationMs > 0 ? (cw.positionMs / cw.durationMs) * 100 : 10;
                  return (
                    <MediaCardTile
                      key={`${cw.sourceId}-${cw.mediaId}-${cw.seasonNumber ?? 0}-${cw.episodeNumber ?? 0}`}
                      title={cw.title}
                      subtitle={
                        cw.episodeNumber
                          ? `S${cw.seasonNumber ?? 1}E${cw.episodeNumber}`
                          : cw.type
                      }
                      posterUrl={cw.posterUrl}
                      progressPct={pct}
                      portrait={false}
                      onSelect={() =>
                        openPlayer({
                          sourceId: cw.sourceId,
                          mediaId: cw.mediaId,
                          mediaType: cw.type,
                          title: cw.title,
                          posterUrl: cw.posterUrl,
                          seasonNumber: cw.seasonNumber,
                          episodeNumber: cw.episodeNumber,
                          resumePositionMs: cw.positionMs,
                        })
                      }
                    />
                  );
                })}
              </div>
            </section>
          )}

          {loading && sections.length === 0 ? (
            <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
              {t("buffering")}
            </div>
          ) : errorMsg ? (
            <div className="tv-panel" style={{ color: "#fda4af" }}>
              {errorMsg}
            </div>
          ) : (
            <CatalogRows key={selectedSourceId} source={selectedSourceId} sections={sections} />
          )}
        </>
      )}
    </div>
  );
}
