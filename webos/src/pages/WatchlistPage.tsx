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
  const openSearchWithQuery = useTvStore((s) => s.openSearchWithQuery);
  const lang = useTvStore((s) => s.preferences.language);
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);

  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [filter, setFilter] = useState<WatchlistFilter>("ALL");
  const [refreshing, setRefreshing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void tvApi.getWatchlist().then(async saved => {
      if (cancelled) return;
      setItems(saved);
      if (!saved.some(row => row.type === "ANIME" && (row.nextAiringAt ?? 0) <= Date.now())) return;
      const schedule = await tvApi.getWeeklyAnimeSchedule();
      if (cancelled) return;
      setItems(rows => rows.map(row => {
        if (row.type !== "ANIME" || (row.nextAiringAt ?? 0) > Date.now()) return row;
        const next = schedule.items.find(entry => entry.linkedSourceId === row.sourceId &&
          entry.linkedMediaId === row.mediaId && (entry.nextAiringAt ?? 0) > Date.now());
        return next ? { ...row, nextAiringAt: next.nextAiringAt, nextAiringEpisode: next.nextAiringEpisode } : row;
      }));
    }).catch(() => { /* Keep the local list available offline. */ });
    return () => { cancelled = true; };
  }, []);

  const subtitle = (row: WatchlistItem) => {
    const parts = [];
    if (row.unwatchedAheadCount) parts.push(`+${row.unwatchedAheadCount} ${t("epShort")}`);
    if (row.nextAiringAt && row.nextAiringAt > Date.now()) {
      if (row.nextAiringEpisode) parts.push(`${t("epShort")} ${row.nextAiringEpisode}`);
      parts.push(new Date(row.nextAiringAt).toLocaleString(lang, {
        day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
      }));
    } else if (!row.nextAiringAt && row.nextAiringEpisode) {
      parts.push(`${t("nextAiringShort")} ${row.nextAiringEpisode}`);
    }
    return parts.join(" · ") || String(row.year || row.type);
  };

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
              subtitle={subtitle(item)}
              posterUrl={item.posterUrl}
              onSelect={() => {
                if (item.sourceId === "anilist") {
                  openSearchWithQuery(item.title);
                } else {
                  openDetails({
                    sourceId: item.sourceId,
                    mediaId: item.mediaId,
                    mediaType: item.type,
                    title: item.title,
                  });
                }
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
