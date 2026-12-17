import { ScheduleDetails } from "./ScheduleDetails";
import { scheduleLinks } from "../lib/scheduleMatch";
import { useCallback, useRef, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  BookmarkCheck,
  Calendar,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import {
  formatLocalAirTime,
  formatNextAiringBadge,
  getCurrentAnimeSeason,
  getLocalWeekdayIndex,
  normalizeEpochMs,
} from "../lib/countdown";
import { useIsMobileLayout } from "../lib/platform";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";
import type {
  AddScheduleAnimeResult,
  AnimeScheduleItem,
  AnimeSeason,
} from "../types/models";
import { SourceSwitcherSheet } from "./SourceSwitcherSheet";

interface AnimeScheduleViewProps {
  mode: "seasonal" | "weekly";
}

type FormatFilter = "ALL" | "TV" | "MOVIE" | "OVA";
type SortMode = "popularity" | "rating" | "airing";

const SEASONS: AnimeSeason[] = ["WINTER", "SPRING", "SUMMER", "FALL"];

interface ToastState {
  message: string;
  switchContext?: {
    sourceId: string;
    mediaId: string;
    title: string;
    altTitles: string[];
    externalIds: AnimeScheduleItem["externalIds"];
  };
}

let filters = {
  ...getCurrentAnimeSeason(),
  formatFilter: "ALL" as FormatFilter,
  sortMode: "popularity" as SortMode,
  selectedDay: getLocalWeekdayIndex(Date.now()),
  watchlistOnly: false,
};

export function AnimeScheduleView({ mode }: AnimeScheduleViewProps) {
  const { prefs, t } = usePreferences();
  const isMobile = useIsMobileLayout();
  const queryClient = useQueryClient();
  const openDetails = useAppStore((s) => s.openDetails);

  const [season, setSeason] = useState<AnimeSeason>(filters.season);
  const [year, setYear] = useState<number>(filters.year);
  const [formatFilter, setFormatFilter] = useState<FormatFilter>(filters.formatFilter);
  const [sortMode, setSortMode] = useState<SortMode>(filters.sortMode);

  const todayWeekday = useMemo(() => getLocalWeekdayIndex(Date.now()), []);
  const [selectedDay, setSelectedDay] = useState<number>(filters.selectedDay);
  const [watchlistOnly, setWatchlistOnly] = useState<boolean>(filters.watchlistOnly);
  useEffect(() => {
    filters = { season, year, formatFilter, sortMode, selectedDay, watchlistOnly };
  }, [season, year, formatFilter, sortMode, selectedDay, watchlistOnly]);

  // Live minute ticker for countdown badges
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Toast & Match Sheet state
  const [toast, setToast] = useState<ToastState | null>(null);
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [matchSheet, setMatchSheet] = useState<{
    item: AnimeScheduleItem;
    result: AddScheduleAnimeResult;
  } | null>(null);
  const [switchSheetCtx, setSwitchSheetCtx] = useState<
    ToastState["switchContext"] | null
  >(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const seasonalQuery = useQuery({
    queryKey: ["animeSeasonal", season, year],
    queryFn: () => api.getSeasonalAnime(season, year, false),
    enabled: mode === "seasonal",
  });

  const weeklyQuery = useQuery({
    queryKey: ["animeWeekly"],
    queryFn: () => api.getWeeklyAnimeSchedule(false),
    enabled: mode === "weekly",
  });

  const activeQuery = mode === "seasonal" ? seasonalQuery : weeklyQuery;
  const watchlist = useQuery({ queryKey: ["watchlist"], queryFn: api.getWatchlist });
  const response = useMemo(() => {
    const data = activeQuery.data;
    if (!data || !watchlist.data) return data;
    const saved = new Map(Array.from(scheduleLinks(watchlist.data, data.items), ([row, entry]) => [entry.id, row]));
    return { ...data, items: data.items.map(item => {
      const row = saved.get(item.id);
      const linked = row && row.sourceId !== "schedule_pending";
      return {
        ...item, isInWatchlist: !!row,
        linkedSourceId: linked ? row.sourceId : item.linkedSourceId,
        linkedMediaId: linked ? row.mediaId : item.linkedMediaId,
      };
    }) };
  }, [activeQuery.data, watchlist.data]);

  const refreshMutation = useMutation({
    mutationFn: () =>
      mode === "seasonal"
        ? api.getSeasonalAnime(season, year, true)
        : api.getWeeklyAnimeSchedule(true),
    onSuccess: (fresh) => {
      if (mode === "seasonal") {
        queryClient.setQueryData(["animeSeasonal", season, year], fresh);
      } else {
        queryClient.setQueryData(["animeWeekly"], fresh);
      }
    },
  });

  const addMutation = useMutation({
    mutationFn: (vars: { item: AnimeScheduleItem; forcePending?: boolean }) =>
      api.addScheduleAnimeToWatchlist(
        vars.item,
        prefs.primaryAnimeSourceId ?? null,
        vars.forcePending ?? false
      ),
    onMutate: (vars) => {
      setPendingItemId(vars.item.id);
    },
    onSuccess: (res, vars) => {
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      queryClient.invalidateQueries({ queryKey: ["watchlistSaved"] });
      queryClient.invalidateQueries({ queryKey: ["animeSeasonal"] });
      queryClient.invalidateQueries({ queryKey: ["animeWeekly"] });

      const st = (res.status || "").toUpperCase();
      if ((st === "MATCHED" || st === "LINKED") && res.matchedSourceId && res.matchedMediaId) {
        setMatchSheet(null);
        const msg = t.schedule.matchedToast
          .replace("{title}", res.matchedTitle || vars.item.title)
          .replace("{source}", res.matchedSourceName || res.matchedSourceId);
        setToast({
          message: msg,
          switchContext: {
            sourceId: res.matchedSourceId,
            mediaId: res.matchedMediaId,
            title: res.matchedTitle || vars.item.title,
            altTitles: vars.item.altTitles,
            externalIds: vars.item.externalIds,
          },
        });
      } else if (st === "SAVED_PENDING" || vars.forcePending) {
        setMatchSheet(null);
        setToast({
          message: t.schedule.pendingToast.replace("{title}", vars.item.title),
        });
      } else {
        setMatchSheet({ item: vars.item, result: res });
      }
    },
    onSettled: () => {
      setPendingItemId(null);
    },
  });

  const linkCandidateMutation = useMutation({
    mutationFn: (vars: {
      item: AnimeScheduleItem;
      sourceId: string;
      mediaId: string;
      title: string;
      posterUrl?: string | null;
    }) =>
      api.linkScheduleAnimeCandidate(
        vars.item,
        vars.sourceId,
        vars.mediaId,
        vars.title,
        vars.posterUrl ?? null
      ),
    onSuccess: (res, vars) => {
      setMatchSheet(null);
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      queryClient.invalidateQueries({ queryKey: ["watchlistSaved"] });
      queryClient.invalidateQueries({ queryKey: ["animeSeasonal"] });
      queryClient.invalidateQueries({ queryKey: ["animeWeekly"] });
      const msg = t.schedule.matchedToast
        .replace("{title}", vars.title)
        .replace("{source}", res.matchedSourceName || vars.sourceId);
      setToast({
        message: msg,
        switchContext: {
          sourceId: vars.sourceId,
          mediaId: vars.mediaId,
          title: vars.title,
          altTitles: vars.item.altTitles,
          externalIds: vars.item.externalIds,
        },
      });
    },
  });

  // Filtered & sorted seasonal list
  const seasonalItems = useMemo(() => {
    const raw = response?.items ?? [];
    const filtered = raw.filter((it) => {
      if (formatFilter === "ALL") return true;
      const fmt = (it.format || "TV").toUpperCase();
      if (formatFilter === "OVA") return fmt === "OVA" || fmt === "ONA" || fmt === "SPECIAL";
      return fmt === formatFilter;
    });

    return [...filtered].sort((a, b) => {
      if (sortMode === "rating") {
        return (b.rating ?? 0) - (a.rating ?? 0);
      }
      if (sortMode === "airing") {
        const atA = normalizeEpochMs(a.nextAiringAt) ?? Number.MAX_SAFE_INTEGER;
        const atB = normalizeEpochMs(b.nextAiringAt) ?? Number.MAX_SAFE_INTEGER;
        return atA - atB;
      }
      return (b.popularity ?? 0) - (a.popularity ?? 0);
    });
  }, [response?.items, formatFilter, sortMode]);

  // Weekly list grouped by selected day
  const weeklyItems = useMemo(() => {
    const raw = response?.items ?? [];
    return raw
      .filter((it) => {
        if (watchlistOnly && !it.isInWatchlist) return false;
        if (!it.nextAiringAt) return false;
        return getLocalWeekdayIndex(it.nextAiringAt) === selectedDay;
      })
      .sort((a, b) => {
        const atA = normalizeEpochMs(a.nextAiringAt) ?? Number.MAX_SAFE_INTEGER;
        const atB = normalizeEpochMs(b.nextAiringAt) ?? Number.MAX_SAFE_INTEGER;
        return atA - atB;
      });
  }, [response?.items, selectedDay, watchlistOnly]);

  const seasonLabel = (s: AnimeSeason) => {
    switch (s) {
      case "WINTER":
        return t.schedule.seasonWINTER;
      case "SPRING":
        return t.schedule.seasonSPRING;
      case "SUMMER":
        return t.schedule.seasonSUMMER;
      case "FALL":
        return t.schedule.seasonFALL;
    }
  };

  const dayLabels = [
    t.schedule.dayMon,
    t.schedule.dayTue,
    t.schedule.dayWed,
    t.schedule.dayThu,
    t.schedule.dayFri,
    t.schedule.daySat,
    t.schedule.daySun,
  ];

  const providerBadgeLabel =
    response?.providerUsed?.toLowerCase().includes("livechart")
      ? t.schedule.providerLivechart
      : t.schedule.providerAnilist;

  const handleCardAction = (item: AnimeScheduleItem) => {
    if (item.isInWatchlist) {
      if (item.linkedSourceId && item.linkedMediaId) {
        openDetails({
          sourceId: item.linkedSourceId,
          mediaId: item.linkedMediaId,
          mediaType: "ANIME",
        });
      } else {
        setSwitchSheetCtx({
          sourceId: "schedule_pending",
          mediaId: item.id,
          title: item.title,
          altTitles: item.altTitles,
          externalIds: item.externalIds,
        });
      }
      return;
    }
    if (addMutation.isPending || linkCandidateMutation.isPending) {
      return;
    }
    addMutation.mutate({ item });
  };

  const [selected, setSelected] = useState<string | null>(null);
  const detail = response?.items.find(item => item.id === selected);
  const afterClose = useRef<(() => void) | null>(null);
  const close = useCallback(() => {
    if (window.history.state?.scheduleDetail) window.history.back();
    else setSelected(null);
  }, []);
  useEffect(() => {
    const back = () => {
      if (selected === null) return;
      setSelected(null);
      afterClose.current?.();
      afterClose.current = null;
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [selected]);
  const handleCardClick = (item: AnimeScheduleItem) => {
    window.history.pushState({ scheduleDetail: true }, "");
    setSelected(item.id);
  };
  const remove = useMutation({
    mutationFn: api.toggleWatchlist,
    onSuccess: async () => {
      await Promise.all(["watchlist", "watchlistSaved", "animeSeasonal", "animeWeekly"]
        .map(key => queryClient.invalidateQueries({ queryKey: [key] })));
    },
  });
  const busy = addMutation.isPending || linkCandidateMutation.isPending || remove.isPending || watchlist.isFetching;
  const toggle = (item: AnimeScheduleItem) => {
    if (busy) return;
    if (!item.isInWatchlist) {
      handleCardAction(item);
      return;
    }
    const links = scheduleLinks(watchlist.data ?? [], activeQuery.data?.items ?? []);
    const row = Array.from(links).find(([, entry]) => entry.id === item.id)?.[0];
    if (row) remove.mutate(row);
  };

  return (
    <div className="space-y-4">
      {detail && (
        <ScheduleDetails item={detail} season={mode === "seasonal" ? seasonLabel(season) + " " + year : ""}
          now={nowMs} busy={busy} onClose={close}
          onAction={() => {
            close();
            toggle(detail);
          }}
          onSource={detail.isInWatchlist ? () => {
            afterClose.current = () => handleCardAction(detail);
            close();
          } : undefined}
        />
      )}
      {(addMutation.isError || remove.isError || linkCandidateMutation.isError) && (
        <p role="alert" className="text-sm text-red-300">{t.common.error}</p>
      )}
      {/* Controls Bar */}
      {mode === "seasonal" ? (
        <div className="space-y-3">
          {/* Row 1: Season pills + Year stepper + Provider/Refresh */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-xl border border-white/[0.08] bg-white/[0.04] p-1">
                {SEASONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSeason(s)}
                    className={`min-h-[34px] rounded-[9px] px-2.5 py-1 text-xs font-semibold transition-all sm:px-3 ${
                      season === s
                        ? "bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                        : "text-[#8B95A7] hover:text-[#F8FAFC]"
                    }`}
                  >
                    {seasonLabel(s)}
                  </button>
                ))}
              </div>

              {/* Year Stepper */}
              <div className="inline-flex items-center rounded-xl border border-white/[0.08] bg-[#111318] p-1">
                <button
                  type="button"
                  onClick={() => setYear((y) => Math.max(2000, y - 1))}
                  aria-label="Previous year"
                  className="flex h-[34px] w-8 items-center justify-center rounded-lg text-[#8B95A7] transition-colors hover:bg-[#171A21] hover:text-[#F8FAFC]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="min-w-[48px] text-center text-xs font-bold tabular-nums text-[#F8FAFC]">
                  {year}
                </span>
                <button
                  type="button"
                  onClick={() => setYear((y) => Math.min(2030, y + 1))}
                  aria-label="Next year"
                  className="flex h-[34px] w-8 items-center justify-center rounded-lg text-[#8B95A7] transition-colors hover:bg-[#171A21] hover:text-[#F8FAFC]"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Provider badge + Refresh */}
            <div className="flex items-center gap-2">
              {response?.providerUsed && (
                <span className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.10] px-2.5 py-1 text-[11px] font-semibold text-[#E0F2FE]">
                  <Calendar className="h-3 w-3 text-[var(--accent-ice)]" />
                  {providerBadgeLabel}
                </span>
              )}
              <button
                type="button"
                onClick={() => refreshMutation.mutate()}
                disabled={refreshMutation.isPending || activeQuery.isFetching}
                className="btn-obsidian-glass inline-flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    refreshMutation.isPending ? "animate-spin text-[var(--accent-ice)]" : "text-[#8B95A7]"
                  }`}
                />
                <span className="hidden sm:inline">
                  {refreshMutation.isPending ? t.schedule.refreshing : t.schedule.refresh}
                </span>
              </button>
            </div>
          </div>

          {/* Row 2: Format filter + Sort */}
          <div className="no-scrollbar flex items-center justify-between gap-3 overflow-x-auto pb-0.5">
            <div className="flex shrink-0 items-center gap-1.5">
              {(
                [
                  { id: "ALL", label: t.schedule.formatAll },
                  { id: "TV", label: t.schedule.formatTV },
                  { id: "MOVIE", label: t.schedule.formatMOVIE },
                  { id: "OVA", label: t.schedule.formatOVA },
                ] as { id: FormatFilter; label: string }[]
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFormatFilter(f.id)}
                  className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-[9px] border px-3 py-1 text-xs font-semibold transition-all ${
                    formatFilter === f.id
                      ? "border-white/[0.15] bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                      : "border-white/[0.08] bg-[#111318] text-[#8B95A7] hover:bg-[#171A21] hover:text-[#F8FAFC]"
                  }`}
                >
                  <span>{f.label}</span>
                </button>
              ))}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {(
                [
                  { id: "popularity", label: t.schedule.sortPopularity },
                  { id: "rating", label: t.schedule.sortRating },
                  { id: "airing", label: t.schedule.sortAiring },
                ] as { id: SortMode; label: string }[]
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSortMode(s.id)}
                  className={`min-h-[34px] shrink-0 rounded-[9px] px-3 py-1 text-xs font-medium transition-all ${
                    sortMode === s.id
                      ? "btn-obsidian-ice"
                      : "text-[#8B95A7] hover:bg-[#171A21] hover:text-[#F8FAFC]"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Weekly Timetable Controls */
        <div className="space-y-3">
          {/* 7-day horizontal strip */}
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1">
            {dayLabels.map((label, idx) => {
              const isToday = idx === todayWeekday;
              const isSelected = idx === selectedDay;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedDay(idx)}
                  className={`flex min-h-[42px] shrink-0 items-center gap-1.5 px-3.5 py-2 text-xs font-semibold ${
                    isSelected
                      ? "btn-obsidian-ice"
                      : "btn-obsidian-chip"
                  }`}
                >
                  <span>{label}</span>
                  {isToday && (
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                        isSelected
                          ? "bg-[var(--accent-ice)]/[0.25] text-[#F8FAFC]"
                          : "bg-[var(--accent-ice)]/[0.12] text-[var(--accent-ice)]"
                      }`}
                    >
                      {t.schedule.today}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Watchlist-only toggle + Provider badge + Refresh */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setWatchlistOnly((v) => !v)}
              className={`inline-flex min-h-[38px] items-center gap-2 px-3.5 py-1.5 text-xs font-semibold ${
                watchlistOnly
                  ? "btn-obsidian-ice"
                  : "btn-obsidian-chip"
              }`}
            >
              <BookmarkCheck className={`h-3.5 w-3.5 ${watchlistOnly ? "text-[var(--accent-ice)]" : ""}`} />
              <span>{t.schedule.watchlistOnly}</span>
            </button>

            <div className="flex items-center gap-2">
              {response?.providerUsed && (
                <span className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.10] px-2.5 py-1 text-[11px] font-semibold text-[#E0F2FE]">
                  <CalendarClock className="h-3 w-3 text-[var(--accent-ice)]" />
                  {providerBadgeLabel}
                </span>
              )}
              <button
                type="button"
                onClick={() => refreshMutation.mutate()}
                disabled={refreshMutation.isPending || activeQuery.isFetching}
                className="btn-obsidian-glass inline-flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    refreshMutation.isPending ? "animate-spin text-[var(--accent-ice)]" : "text-[#8B95A7]"
                  }`}
                />
                <span className="hidden sm:inline">
                  {refreshMutation.isPending ? t.schedule.refreshing : t.schedule.refresh}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Content Grid / List */}
      {activeQuery.isLoading ? (
        <div
          className={
            mode === "seasonal"
              ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
              : "grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
          }
        >
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-36 animate-pulse rounded-2xl border border-white/[0.08] bg-[#111318]"
            />
          ))}
        </div>
      ) : mode === "seasonal" ? (
        seasonalItems.length === 0 ? (
          <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-12 text-center text-sm text-[#8B95A7]">
            {t.schedule.emptySeasonal}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {seasonalItems.map((item) => {
              const countdownBadge = formatNextAiringBadge(
                item.nextAiringEpisode,
                item.nextAiringAt,
                prefs.language,
                nowMs
              );
              const isAddingThis =
                addMutation.isPending && pendingItemId === item.id;

              return (
                <div
                  key={item.id}

                  className="group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111318] transition-colors hover:border-white/[0.18]"
                >
                  <div className="flex gap-3 p-3">
                    {item.posterUrl ? (
                      <img
                        src={item.posterUrl}
                        alt={item.title}
                        loading="lazy"
                        className="h-28 w-20 shrink-0 rounded-xl border border-white/[0.08] object-cover"
                      />
                    ) : (
                      <div className="flex h-28 w-20 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#171A21] p-2 text-center text-[10px] text-[#8B95A7]">
                        {item.title}
                      </div>
                    )}

                    <div className="flex min-w-0 flex-1 flex-col justify-between gap-1.5">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="rounded border border-white/[0.08] bg-[#171A21] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--accent-ice)]">
                            {item.format || "TV"}
                          </span>
                          {item.rating != null && item.rating > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums text-amber-400">
                              <Star className="h-3 w-3 fill-amber-400" />
                              {item.rating.toFixed(1)}
                            </span>
                          )}
                        </div>

                        <h3 className="line-clamp-2 text-sm font-bold leading-snug text-[#F8FAFC] group-hover:text-[var(--accent-ice)]">
                          <button className="text-left after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-[var(--accent-ice)]" onClick={() => handleCardClick(item)}>{item.title}</button>
                        </h3>

                        {item.studios.length > 0 && (
                          <p className="truncate text-[11px] text-[#8B95A7]">
                            {item.studios[0]}
                            {item.episodes ? ` · ${item.episodes} ${t.schedule.episodesShort}` : ""}
                          </p>
                        )}
                      </div>

                      {countdownBadge && (
                        <div className="inline-flex w-fit items-center gap-1 rounded-md border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.10] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-ice)]">
                          <Clock className="h-3 w-3 shrink-0" />
                          <span>{countdownBadge}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Footer action */}
                  <div className="relative mt-auto border-t border-white/[0.07] bg-[#0B0C10]/60 px-3 py-2">
                    <button
                      type="button"
                      disabled={busy}
                      title={item.isInWatchlist ? t.watchlist.remove : t.schedule.addToWatchlist}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(item);
                      }}
                      className={`flex min-h-[38px] w-full items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold ${
                        item.isInWatchlist
                          ? "btn-obsidian-saved"
                          : "btn-obsidian-glass"
                      }`}
                    >
                      {isAddingThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : item.isInWatchlist ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {item.isInWatchlist
                          ? t.schedule.inWatchlist
                          : t.schedule.addToWatchlist}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : /* Weekly Timetable View */
      weeklyItems.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-12 text-center text-sm text-[#8B95A7]">
          {watchlistOnly ? t.schedule.emptyWeeklyWatchlist : t.schedule.emptyWeekly}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {weeklyItems.map((item) => {
            const airTime = formatLocalAirTime(item.nextAiringAt) ?? t.schedule.unknownTime;
            const countdownBadge = formatNextAiringBadge(
              item.nextAiringEpisode,
              item.nextAiringAt,
              prefs.language,
              nowMs
            );
            const isAddingThis =
              addMutation.isPending && addMutation.variables?.item.id === item.id;

            return (
              <div
                key={item.id}

                className="group relative flex cursor-pointer items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#111318] p-3 transition-colors hover:border-white/[0.18]"
              >
                {/* Poster */}
                {item.posterUrl ? (
                  <img
                    src={item.posterUrl}
                    alt={item.title}
                    loading="lazy"
                    className="h-20 w-14 shrink-0 rounded-xl border border-white/[0.08] object-cover"
                  />
                ) : (
                  <div className="flex h-20 w-14 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#171A21] text-[10px] text-[#8B95A7]">
                    ANIME
                  </div>
                )}

                {/* Middle info */}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded-md border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.12] px-2 py-0.5 text-xs font-bold tabular-nums text-[var(--accent-ice)]">
                      {airTime}
                    </span>
                    {item.nextAiringEpisode && (
                      <span className="text-xs font-semibold tabular-nums text-[#8B95A7]">
                        {t.schedule.episodePrefix} {item.nextAiringEpisode}
                      </span>
                    )}
                    {item.rating != null && item.rating > 0 && (
                      <span className="ml-auto inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums text-amber-400">
                        <Star className="h-3 w-3 fill-amber-400" />
                        {item.rating.toFixed(1)}
                      </span>
                    )}
                  </div>

                  <h3 className="truncate text-sm font-bold text-[#F8FAFC] group-hover:text-[var(--accent-ice)]">
                    <button className="text-left after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-[var(--accent-ice)]" onClick={() => handleCardClick(item)}>{item.title}</button>
                  </h3>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#8B95A7]">
                    {item.studios[0] && (
                      <span className="truncate">{item.studios[0]}</span>
                    )}
                    {countdownBadge && (
                      <span className="inline-flex items-center gap-1 font-medium tabular-nums text-[var(--accent-ice)]">
                        <Clock className="h-3 w-3" />
                        {countdownBadge}
                      </span>
                    )}
                  </div>
                </div>

                {/* Right compact action */}
                <button
                  type="button"
                  disabled={busy}
                      title={item.isInWatchlist ? t.watchlist.remove : t.schedule.addToWatchlist}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(item);
                  }}
                  className={`relative flex min-h-[44px] shrink-0 items-center justify-center gap-1 px-3 text-xs font-semibold ${
                    item.isInWatchlist
                      ? "btn-obsidian-saved"
                      : "btn-obsidian-glass"
                  }`}
                >
                  {isAddingThis ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : item.isInWatchlist ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <>
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t.schedule.addShort}</span>
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Schedule Source Match Sheet (NEEDS_SELECTION / SAVED_PENDING) */}
      {matchSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-md md:items-center md:p-4"
          onClick={() => setMatchSheet(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.schedule.matchSheetTitle}
            onClick={(e) => e.stopPropagation()}
            className={`flex w-full flex-col overflow-hidden border border-white/[0.10] bg-[#111318]/95 shadow-2xl backdrop-blur-2xl ${
              isMobile
                ? "max-h-[85vh] rounded-t-3xl"
                : "max-h-[80vh] max-w-xl rounded-2xl"
            }`}
          >
            {isMobile && (
              <div className="flex justify-center pt-2.5 pb-1">
                <div className="h-1 w-10 rounded-full bg-white/[0.16]" />
              </div>
            )}

            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3.5 sm:px-5">
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-[#F8FAFC]">
                  {t.schedule.matchSheetTitle}
                </h2>
                <p className="truncate text-xs text-[#8B95A7]">
                  {matchSheet.item.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMatchSheet(null)}
                className="btn-obsidian-glass flex h-9 w-9 shrink-0 items-center justify-center text-[#8B95A7] hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4 sm:px-5">
              <p className="text-xs text-[#8B95A7]">
                {t.schedule.matchSheetSubtitle}
              </p>

              {matchSheet.result.candidates.length === 0 ? (
                <div className="rounded-xl border border-white/[0.08] bg-[#0B0C10]/70 p-4 text-center text-xs text-[#8B95A7]">
                  {t.schedule.noCandidates}
                </div>
              ) : (
                <div className="space-y-2">
                  {matchSheet.result.candidates.map((cand) => (
                    <button
                      key={`${cand.card.sourceId}_${cand.card.id}`}
                      type="button"
                      disabled={linkCandidateMutation.isPending}
                      onClick={() =>
                        linkCandidateMutation.mutate({
                          item: matchSheet.item,
                          sourceId: cand.card.sourceId,
                          mediaId: cand.card.id,
                          title: cand.card.title,
                          posterUrl: cand.card.posterUrl ?? matchSheet.item.posterUrl,
                        })
                      }
                      className="group flex w-full items-center gap-3 rounded-xl border border-white/[0.08] bg-[#171A21]/80 p-2.5 text-left transition-colors hover:border-[var(--accent-ice)]/50 hover:bg-[#1F242E]"
                    >
                      {cand.card.posterUrl && (
                        <img
                          src={cand.card.posterUrl}
                          alt={cand.card.title}
                          className="h-14 w-10 shrink-0 rounded-lg border border-white/[0.08] object-cover"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-[#F8FAFC] group-hover:text-[var(--accent-ice)]">
                          {cand.card.title}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#8B95A7]">
                          <span className="rounded border border-white/[0.08] bg-[#0B0C10] px-1.5 py-0.5 font-medium text-[var(--accent-ice)]">
                            {cand.sourceName}
                          </span>
                          {cand.isExactIdMatch ? (
                            <span className="inline-flex items-center gap-1 rounded-[7px] border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-2 py-0.5 font-semibold text-emerald-300">
                              <Sparkles className="h-3 w-3" />
                              {t.sourceSwitch.exactMatch}
                            </span>
                          ) : (
                            <span className="tabular-nums">
                              {Math.round(cand.matchScore * 100)}%
                            </span>
                          )}
                        </div>
                      </div>
                      <Plus className="h-4 w-4 shrink-0 text-[#8B95A7] group-hover:text-[var(--accent-ice)]" />
                    </button>
                  ))}
                </div>
              )}

              {/* Pending schedule-tracked option */}
              <button
                type="button"
                disabled={addMutation.isPending}
                onClick={() =>
                  addMutation.mutate({ item: matchSheet.item, forcePending: true })
                }
                className="flex min-h-[52px] w-full items-center gap-3 rounded-xl border border-dashed border-[var(--accent-ice)]/[0.36] bg-[var(--accent-ice)]/[0.07] p-3 text-left transition-colors hover:border-[var(--accent-ice)]/60 hover:bg-[var(--accent-ice)]/[0.12]"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-ice)]/[0.14] text-[var(--accent-ice)]">
                  <CalendarClock className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[#F8FAFC]">
                    {t.schedule.pendingOption}
                  </p>
                  <p className="text-[11px] text-[#8B95A7]">
                    {t.schedule.pendingOptionDesc}
                  </p>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Toast Notification */}
      {toast && (
        <div className="fixed bottom-20 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 items-center justify-between gap-3 rounded-2xl border border-white/[0.12] bg-[#111318]/95 px-4 py-3 shadow-2xl backdrop-blur-2xl md:bottom-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-400/[0.15] text-emerald-400">
              <Check className="h-4 w-4" />
            </span>
            <p className="line-clamp-2 text-xs font-medium text-[#F8FAFC]">
              {toast.message}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {toast.switchContext && (
              <button
                type="button"
                onClick={() => {
                  setSwitchSheetCtx(toast.switchContext!);
                  setToast(null);
                }}
                className="btn-obsidian-ice inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold"
              >
                <ArrowLeftRight className="h-3 w-3 text-[var(--accent-ice)]" />
                <span>{t.schedule.switchSourceAction}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setToast(null)}
              className="rounded-lg p-1 text-[#8B95A7] hover:text-[#F8FAFC]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Quick Source Switcher launched from Toast */}
      {switchSheetCtx && (
        <SourceSwitcherSheet
          open={Boolean(switchSheetCtx)}
          onClose={() => setSwitchSheetCtx(null)}
          currentSourceId={switchSheetCtx.sourceId}
          currentMediaId={switchSheetCtx.mediaId}
          mediaType="ANIME"
          title={switchSheetCtx.title}
          altTitles={switchSheetCtx.altTitles}
          externalIds={switchSheetCtx.externalIds}
          onSwitched={(_res, cand) => {
            queryClient.invalidateQueries({ queryKey: ["animeSeasonal"] });
            queryClient.invalidateQueries({ queryKey: ["animeWeekly"] });
            setToast({
              message: t.sourceSwitch.switchedToastNoProgress.replace(
                "{source}",
                cand.sourceName
              ),
            });
          }}
        />
      )}
    </div>
  );
}
