import { upcomingLinks } from "../lib/scheduleMatch";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  CalendarClock,
  Check,
  Clock,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { MediaCardView } from "../components/MediaCardView";
import { SourceSwitcherSheet } from "../components/SourceSwitcherSheet";
import { usePreferences } from "../hooks/usePreferences";
import { formatNextAiringBadge } from "../lib/countdown";
import {
  formatNewEpisodeBadge,
  formatWatchedSubtitle,
} from "../lib/episodeFormat";
import { scheduleCloudSync } from "../lib/cloudAutoSync";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";
import type { WatchlistItem } from "../types/models";

type WatchlistFilter = "ALL" | "NEW" | "ANIME" | "TV" | "MOVIE";
const STALE_CHECK_MS = 15 * 60 * 1000;

export function WatchlistPage() {
  const { prefs, t } = usePreferences();
  const queryClient = useQueryClient();
  const openDetails = useAppStore((s) => s.openDetails);
  const [filter, setFilter] = useState<WatchlistFilter>("ALL");
  const [switchingItem, setSwitchingItem] = useState<WatchlistItem | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const autoCheckedRef = useRef(false);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const timer = window.setTimeout(() => setToastMsg(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toastMsg]);

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["watchlist"],
    queryFn: api.getWatchlist,
  });

  const weekly = useQuery({
    queryKey: ["animeWeekly"],
    queryFn: () => api.getWeeklyAnimeSchedule(false),
    enabled: items.some(item => item.type === "ANIME"),
    staleTime: 15 * 60_000,
    refetchInterval: 2 * 60 * 60_000,
  });
  const upcoming = useMemo(() => upcomingLinks(items, weekly.data?.items ?? [], nowMs),
    [items, weekly.data, nowMs]);

  const refreshMutation = useMutation({
    mutationFn: api.refreshWatchlistEpisodes,
    onSuccess: (updated) => {
      queryClient.setQueryData(["watchlist"], updated);
    },
  });

  useEffect(() => {
    if (isLoading || autoCheckedRef.current || items.length === 0) return;
    const now = Date.now();
    const hasStale = items.some((item) => {
      if (item.sourceId === "schedule_pending") return false;
      const trackable =
        item.type === "ANIME" ||
        (item.type === "TV" && Boolean(prefs.trackSeriesNewEpisodes));
      if (!trackable) return false;
      const last = item.lastCheckedAt ?? 0;
      return last === 0 || now - last > STALE_CHECK_MS;
    });
    if (hasStale) {
      autoCheckedRef.current = true;
      refreshMutation.mutate();
    }
  }, [isLoading, items, prefs.trackSeriesNewEpisodes, refreshMutation]);

  const removeMutation = useMutation({
    mutationFn: (item: WatchlistItem) => api.toggleWatchlist(item),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      scheduleCloudSync("watchlist", 2000);
    },
  });

  const newCount = useMemo(
    () => items.filter((i) => i.hasNewEpisode).length,
    [items]
  );

  const filteredItems = useMemo(() => {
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

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC]">
            {t.watchlist.title}
          </h1>
          <span className="rounded-[8px] border border-white/[0.08] bg-[#111318] px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[#8B95A7]">
            {filteredItems.length}
            {newCount > 0 ? ` · ${newCount} ${t.watchlist.newEpisodeBadge}` : ""}
          </span>
        </div>

        <button
          onClick={() => refreshMutation.mutate()}
          disabled={refreshMutation.isPending}
          className="btn-obsidian-glass flex min-h-[40px] items-center gap-2 px-4 py-2 text-xs font-semibold"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${
              refreshMutation.isPending ? "animate-spin text-[var(--accent-ice)]" : "text-[#8B95A7]"
            }`}
          />
          <span>
            {refreshMutation.isPending
              ? t.watchlist.refreshing
              : t.watchlist.refreshEpisodes}
          </span>
        </button>
      </div>

      {/* Filter Pills */}
      {items.length > 0 && (
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
          {(
            [
              { id: "ALL", label: t.watchlist.filterAll },
              {
                id: "NEW",
                label:
                  newCount > 0
                    ? `${t.watchlist.filterNew} (${newCount})`
                    : t.watchlist.filterNew,
              },
              { id: "ANIME", label: t.watchlist.filterAnime },
              { id: "TV", label: t.watchlist.filterSeries },
              { id: "MOVIE", label: t.watchlist.filterMovies },
            ] as { id: WatchlistFilter; label: string }[]
          ).map((pill) => {
            const active = filter === pill.id;
            return (
              <button
                key={pill.id}
                onClick={() => setFilter(pill.id)}
                className={`inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[9px] border px-3.5 py-1.5 text-xs font-semibold transition-all ${
                  active
                    ? "border-white/[0.15] bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                    : "border-white/[0.08] bg-[#111318] text-[#8B95A7] hover:bg-[#171A21] hover:text-[#F8FAFC]"
                }`}
              >
                <span>{pill.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="aspect-[2/3] w-full animate-pulse rounded-xl bg-[#111318]"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-12 text-center text-sm text-[#8B95A7]">
          {t.watchlist.empty}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-12 text-center text-sm text-[#8B95A7]">
          {t.watchlist.emptyFiltered}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {filteredItems.map((item) => {
            const isSchedulePending = item.sourceId === "schedule_pending";
            const highlightBadge = formatNewEpisodeBadge(
              item,
              t.watchlist.newEpisodeBadge,
              prefs.language
            );
            const watchedSubtitle = formatWatchedSubtitle(
              item,
              t.watchlist.watchedProgress,
              prefs.language
            );
            const airing = upcoming.get(item) ?? item;
            const airingBadge = formatNextAiringBadge(
              airing.nextAiringEpisode,
              airing.nextAiringAt,
              prefs.language,
              nowMs
            );

            return (
              <div
                key={`${item.sourceId}_${item.mediaId}`}
                className="group relative min-w-0"
              >
                <MediaCardView
                  fluid
                  title={item.title}
                  posterUrl={item.posterUrl}
                  type={item.type}
                  year={item.year}
                  rating={item.rating}
                  subtitle={watchedSubtitle}
                  highlightBadge={highlightBadge}
                  onClick={() => {
                    if (isSchedulePending) {
                      setSwitchingItem(item);
                      return;
                    }
                    openDetails({
                      sourceId: item.sourceId,
                      mediaId: item.mediaId,
                      mediaType: item.type,
                    });
                  }}
                />

                {/* Bottom-left poster badges: Schedule Pending & Next Airing countdown */}
                {(isSchedulePending || airingBadge) && (
                  <div className="pointer-events-none absolute bottom-14 left-2 right-16 z-10 flex flex-col items-start gap-1">
                    {isSchedulePending && (
                      <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-[#818CF8]/40 bg-[#08090C]/90 px-1.5 py-0.5 text-[10px] font-semibold text-[#818CF8] backdrop-blur-sm">
                        <CalendarClock className="h-3 w-3 shrink-0" />
                        <span className="truncate">
                          {t.watchlist.schedulePendingBadge}
                        </span>
                      </span>
                    )}
                    {airingBadge && (
                      <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md border border-[var(--accent-ice)]/40 bg-[#08090C]/90 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--accent-ice)] backdrop-blur-sm">
                        <Clock className="h-3 w-3 shrink-0" />
                        <span className="truncate">{airingBadge}</span>
                      </span>
                    )}
                  </div>
                )}

                {/* Quick Action Buttons: Switch Source + Remove */}
                <div className="absolute bottom-14 right-2 z-20 flex items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSwitchingItem(item);
                    }}
                    title={
                      isSchedulePending
                        ? t.watchlist.linkSource
                        : t.watchlist.switchSource
                    }
                    className="rounded-lg border border-white/[0.10] bg-[#08090C]/90 p-1.5 text-[var(--accent-ice)] shadow-md backdrop-blur-sm transition-colors hover:bg-[#F8FAFC] hover:text-[#090B10]"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeMutation.mutate(item);
                    }}
                    title={t.watchlist.remove}
                    className="rounded-lg border border-white/[0.10] bg-[#08090C]/90 p-1.5 text-rose-400 shadow-md backdrop-blur-sm transition-colors hover:bg-rose-500 hover:text-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Source Switcher / Link Sheet */}
      {switchingItem && (
        <SourceSwitcherSheet
          open={Boolean(switchingItem)}
          onClose={() => setSwitchingItem(null)}
          currentSourceId={switchingItem.sourceId}
          currentMediaId={switchingItem.mediaId}
          mediaType={switchingItem.type}
          title={switchingItem.title}
          externalIds={switchingItem.externalIds}
          onSwitched={(result, candidate) => {
            const msg =
              result.migratedProgressCount > 0
                ? t.sourceSwitch.switchedToast
                    .replace("{source}", candidate.sourceName)
                    .replace("{count}", String(result.migratedProgressCount))
                : t.sourceSwitch.switchedToastNoProgress.replace(
                    "{source}",
                    candidate.sourceName
                  );
            setToastMsg(msg);
          }}
        />
      )}

      {/* Confirmation Toast */}
      {toastMsg && (
        <div className="fixed bottom-20 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded-2xl border border-emerald-400/[0.28] bg-[#111318]/95 px-4 py-3 shadow-2xl backdrop-blur-2xl md:bottom-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-400/[0.15] text-emerald-400">
              <Check className="h-4 w-4" />
            </span>
            <p className="text-xs font-medium text-[#F8FAFC]">{toastMsg}</p>
          </div>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            className="rounded-lg p-1 text-[#8B95A7] hover:text-[#F8FAFC]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
