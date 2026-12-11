import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MediaCardTile } from "../components/MediaCardTile";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { useTvStore } from "../store/tvStore";
import { WatchlistItem } from "../types";

type WatchlistFilter = "ALL" | "NEW" | "ANIME" | "TV" | "MOVIE";

export function WatchlistPage() {
  const openDetails = useTvStore((s) => s.openDetails);
  const lang = useTvStore((s) => s.preferences.language);
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);

  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [filter, setFilter] = useState<WatchlistFilter>("ALL");
  const [refreshing, setRefreshing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    void tvApi.getWatchlist().then(setItems).catch(() => setItems([]));
  }, []);

  const filtered = useMemo(() => {
    switch (filter) {
      case "NEW":
        return items.filter((i) => i.hasNewEpisode);
      case "ANIME":
        return items.filter((i) => i.type === "ANIME");
      case "TV":
        return items.filter((i) => i.type === "TV");
      case "MOVIE":
        return items.filter((i) => i.type === "MOVIE");
      default:
        return items;
    }
  }, [items, filter]);

  const handleRefreshNewEpisodes = async () => {
    setRefreshing(true);
    setStatusMsg(null);
    try {
      const updated = await tvApi.refreshWatchlistEpisodes();
      setItems(updated);
      const count = updated.filter((i) => i.hasNewEpisode).length;
      setStatusMsg(
        count > 0 ? `${count} ${t("newEpisodesFound")}` : t("watchlistUpToDate")
      );
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div>
      <div className="tv-header">
        <div>
          <h1 className="tv-title">{t("watchlist")}</h1>
          {statusMsg && (
            <p className="tv-subtitle" style={{ color: "var(--accent)" }}>
              {statusMsg}
            </p>
          )}
        </div>
        <button
          type="button"
          data-tv-focusable="true"
          className="tv-btn"
          disabled={refreshing}
          onClick={() => void handleRefreshNewEpisodes()}
        >
          <RefreshCw size={16} />
          <span>{refreshing ? t("refreshingWatchlist") : t("refreshWatchlist")}</span>
        </button>
      </div>

      {items.length > 0 && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 20 }}>
          {(
            [
              ["ALL", t("filterAll")],
              ["NEW", t("filterNewEpisode")],
              ["ANIME", t("filterAnime")],
              ["TV", t("filterSeries")],
              ["MOVIE", t("filterMovies")],
            ] as Array<[WatchlistFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              data-tv-focusable="true"
              className={`tv-btn${filter === key ? " tv-btn-primary" : ""}`}
              onClick={() => setFilter(key)}
            >
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}

      {items.length === 0 ? (
        <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
          {t("watchlistEmpty")}
        </div>
      ) : filtered.length === 0 ? (
        <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
          {t("watchlistEmptyFilter")}
        </div>
      ) : (
        <div className="tv-grid">
          {filtered.map((item) => (
            <MediaCardTile
              key={`${item.sourceId}-${item.mediaId}`}
              title={item.title}
              subtitle={
                item.unwatchedAheadCount && item.unwatchedAheadCount > 0
                  ? `+${item.unwatchedAheadCount} ${t("epShort")}`
                  : item.year
                  ? String(item.year)
                  : item.type
              }
              posterUrl={item.posterUrl}
              onSelect={() =>
                openDetails({
                  sourceId: item.sourceId,
                  mediaId: item.mediaId,
                  mediaType: item.type,
                  title: item.title,
                })
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
