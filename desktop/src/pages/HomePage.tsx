import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Film, Flame, Info, Play, RefreshCw, Sparkles, Tv } from "lucide-react";
import { CategorySwitcherDock } from "../components/CategorySwitcherDock";
import { HorizontalRow } from "../components/HorizontalRow";
import { MediaCardView } from "../components/MediaCardView";
import { usePreferences } from "../hooks/usePreferences";
import {
  formatNewEpisodeBadge,
  formatWatchedSubtitle,
} from "../lib/episodeFormat";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";
import type { MediaType, WatchProgress } from "../types/models";

function getMediaTypeMeta(type?: MediaType | null) {
  if (type === "MOVIE") {
    return { Icon: Film, route: "movies" as const };
  }
  if (type === "TV") {
    return { Icon: Tv, route: "series" as const };
  }
  if (type === "ANIME") {
    return { Icon: Flame, route: "anime" as const };
  }
  return { Icon: Sparkles, route: null };
}

const WATCHLIST_REFRESH_THROTTLE_MS = 15 * 60 * 1000;
let lastHomeWatchlistRefreshAt = 0;

export function HomePage() {
  const { prefs, t } = usePreferences();
  const queryClient = useQueryClient();
  const activeSourceId = useAppStore((s) => s.activeSourceId);
  const navigate = useAppStore((s) => s.navigate);
  const openDetails = useAppStore((s) => s.openDetails);
  const openPlayer = useAppStore((s) => s.openPlayer);

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const homeSourceId =
    activeSourceId ??
    prefs.primaryMovieSourceId ??
    sources.find((s) => s.enabled)?.id;

  const {
    data: homeSections = [],
    isLoading: loadingHome,
    refetch: refetchHome,
  } = useQuery({
    queryKey: ["home", homeSourceId],
    queryFn: () => api.getHome(homeSourceId ?? undefined),
  });

  const { data: watchlist = [] } = useQuery({
    queryKey: ["watchlist"],
    queryFn: api.getWatchlist,
  });

  const prevTrackSeriesRef = useRef<boolean | undefined>(undefined);

  useEffect(() => {
    if (
      prevTrackSeriesRef.current !== undefined &&
      prevTrackSeriesRef.current !== prefs.trackSeriesNewEpisodes
    ) {
      lastHomeWatchlistRefreshAt = 0;
    }
    prevTrackSeriesRef.current = prefs.trackSeriesNewEpisodes;

    const now = Date.now();
    if (now - lastHomeWatchlistRefreshAt < WATCHLIST_REFRESH_THROTTLE_MS) {
      return;
    }
    lastHomeWatchlistRefreshAt = now;
    api
      .refreshWatchlistEpisodes()
      .then((updated) => {
        queryClient.setQueryData(["watchlist"], updated);
      })
      .catch(() => {
        // Best-effort background refresh
      });
  }, [queryClient, prefs.trackSeriesNewEpisodes]);

  const newEpisodeItems = watchlist.filter((item) => item.hasNewEpisode);

  const { data: continueWatching = [] } = useQuery({
    queryKey: ["continueWatching"],
    queryFn: () => api.getContinueWatching(20),
  });

  const removeMutation = useMutation({
    mutationFn: (item: WatchProgress) =>
      api.deleteWatchProgress(
        item.sourceId,
        item.mediaId,
        item.seasonNumber,
        item.episodeNumber
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
    },
  });

  const markWatchedMutation = useMutation({
    mutationFn: (item: WatchProgress) =>
      api.markWatchProgressCompleted(
        item.sourceId,
        item.mediaId,
        item.seasonNumber,
        item.episodeNumber
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      queryClient.invalidateQueries({ queryKey: ["allProgress"] });
      queryClient.invalidateQueries({ queryKey: ["latestProgress"] });
    },
  });

  const heroItem = homeSections.flatMap((s) => s.items)[0];

  return (
    <div className="space-y-6 pb-8 md:space-y-8 md:pb-12">
      {/* Mobile Iconic Category Switcher Dock */}
      <CategorySwitcherDock activeRoute="home" />

      {/* Hero Spotlight */}
      {heroItem && (() => {
        const heroMeta = getMediaTypeMeta(heroItem.type);
        const HeroTypeIcon = heroMeta.Icon;
        return (
          <div className="relative h-[260px] w-full overflow-hidden rounded-3xl border border-white/10 bg-[#141923] shadow-2xl sm:h-[340px] sm:rounded-2xl">
            {(heroItem.backdropUrl || heroItem.posterUrl) && (
              <img
                src={heroItem.backdropUrl ?? heroItem.posterUrl ?? ""}
                alt={heroItem.title}
                className="h-full w-full object-cover opacity-65 sm:opacity-55"
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-r from-[#0B0E14] via-[#0B0E14]/75 to-transparent" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0B0E14] via-[#0B0E14]/45 to-transparent" />

            <div className="absolute bottom-4 left-4 right-4 max-w-xl space-y-2.5 sm:bottom-8 sm:left-8 sm:right-auto sm:space-y-4">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/20 px-2.5 py-0.5 text-xs font-semibold text-[#38BDF8] backdrop-blur-sm">
                  <HeroTypeIcon className="h-3 w-3" />
                  {heroItem.type}
                </span>
                {heroItem.year && (
                  <span className="text-xs font-medium text-[#94A3B8]">
                    {heroItem.year}
                  </span>
                )}
                {heroItem.rating != null && heroItem.rating > 0 && (
                  <span className="text-xs font-semibold text-amber-400">
                    ★ {heroItem.rating.toFixed(1)}
                  </span>
                )}
              </div>

              <h1 className="line-clamp-2 text-xl font-bold tracking-tight text-[#F8FAFC] sm:text-3xl">
                {heroItem.title}
              </h1>

              <div className="flex items-center gap-2.5 pt-0.5 sm:gap-3 sm:pt-1">
                <button
                  onClick={() =>
                    openDetails({
                      sourceId: heroItem.sourceId,
                      mediaId: heroItem.id,
                      mediaType: heroItem.type,
                    })
                  }
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#38BDF8] px-5 py-2.5 text-sm font-semibold text-[#0B0E14] shadow-lg shadow-[#38BDF8]/25 transition-transform hover:scale-[1.02] active:scale-[0.98]"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>{t.home.watchNow}</span>
                </button>
                <button
                  onClick={() =>
                    openDetails({
                      sourceId: heroItem.sourceId,
                      mediaId: heroItem.id,
                      mediaType: heroItem.type,
                    })
                  }
                  className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-[#1C2331]/90 px-4 py-2.5 text-sm font-medium text-[#F8FAFC] backdrop-blur-md transition-colors hover:border-[#38BDF8]"
                >
                  <Info className="h-4 w-4" />
                  <span>{t.home.details}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* New Episodes in Watchlist */}
      {newEpisodeItems.length > 0 && (
        <HorizontalRow
          title={t.home.newEpisodesInWatchlist}
          icon={<Sparkles className="h-4 w-4" />}
        >
          {newEpisodeItems.map((item) => {
            const badge = formatNewEpisodeBadge(
              item,
              t.home.newEpisodeShort,
              prefs.language
            );
            const watchedSubtitle = formatWatchedSubtitle(
              item,
              t.watchlist.watchedProgress,
              prefs.language
            );

            return (
              <MediaCardView
                key={`new_${item.sourceId}_${item.mediaId}`}
                title={item.title}
                posterUrl={item.posterUrl}
                type={item.type}
                year={item.year}
                rating={item.rating}
                subtitle={watchedSubtitle}
                highlightBadge={badge}
                onClick={() =>
                  openDetails({
                    sourceId: item.sourceId,
                    mediaId: item.mediaId,
                    mediaType: item.type,
                  })
                }
              />
            );
          })}
        </HorizontalRow>
      )}

      {/* Continue Watching */}
      {continueWatching.length > 0 && (
        <HorizontalRow
          title={t.home.continueWatching}
          icon={<Play className="h-4 w-4 fill-current" />}
        >
          {continueWatching.map((item) => {
            const ratio =
              item.durationMs > 0 ? item.positionMs / item.durationMs : 0;
            const epBadge =
              item.seasonNumber != null && item.episodeNumber != null
                ? `S${item.seasonNumber} E${item.episodeNumber}`
                : null;

            return (
              <MediaCardView
                key={`${item.sourceId}_${item.mediaId}_${item.seasonNumber ?? 0}_${item.episodeNumber ?? 0}`}
                title={item.title}
                posterUrl={item.posterUrl}
                type={item.type}
                progressRatio={ratio}
                episodeBadge={epBadge}
                onClick={() =>
                  openPlayer({
                    sourceId: item.sourceId,
                    mediaId: item.mediaId,
                    mediaType: item.type,
                    title: item.title,
                    posterUrl: item.posterUrl,
                    seasonNumber: item.seasonNumber,
                    episodeNumber: item.episodeNumber,
                    resumePositionMs: item.positionMs,
                  })
                }
                contextActions={{
                  markWatchedLabel: t.home.markAsWatched,
                  onMarkWatched: () => markWatchedMutation.mutate(item),
                  removeLabel: t.home.removeFromContinue,
                  onRemove: () => removeMutation.mutate(item),
                }}
              />
            );
          })}
        </HorizontalRow>
      )}

      {/* Loading skeleton */}
      {loadingHome && (
        <div className="space-y-6">
          {[1, 2].map((row) => (
            <div key={row} className="space-y-3">
              <div className="h-6 w-48 animate-pulse rounded-lg bg-[#1C2331]" />
              <div className="flex gap-4 overflow-hidden">
                {[1, 2, 3, 4, 5, 6].map((card) => (
                  <div
                    key={card}
                    className="h-[255px] w-[170px] shrink-0 animate-pulse rounded-xl bg-[#1C2331]"
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Home Sections */}
      {!loadingHome &&
        homeSections.map((section) => {
          const firstType = section.items[0]?.type;
          const lowerTitle = section.title.toLowerCase();
          const inferredType: MediaType | null =
            firstType ??
            (lowerTitle.includes("anime")
              ? "ANIME"
              : lowerTitle.includes("dizi") || lowerTitle.includes("series")
                ? "TV"
                : lowerTitle.includes("film") || lowerTitle.includes("movie")
                  ? "MOVIE"
                  : null);
          const meta = getMediaTypeMeta(inferredType);
          const SectionIcon = meta.Icon;

          return (
            <HorizontalRow
              key={section.title}
              title={section.title}
              icon={<SectionIcon className="h-4 w-4" />}
              actionLabel={meta.route ? t.home.seeAll : undefined}
              onAction={meta.route ? () => navigate(meta.route!) : undefined}
            >
              {section.items.map((item) => (
                <MediaCardView
                  key={`${item.sourceId}_${item.type}_${item.id}`}
                  title={item.title}
                  posterUrl={item.posterUrl}
                  type={item.type}
                  year={item.year}
                  rating={item.rating}
                  subtitle={item.subtitle}
                  onClick={() =>
                    openDetails({
                      sourceId: item.sourceId,
                      mediaId: item.id,
                      mediaType: item.type,
                    })
                  }
                />
              ))}
            </HorizontalRow>
          );
        })}

      {/* Empty state */}
      {!loadingHome && homeSections.length === 0 && (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-[#283347] bg-[#141923] p-12 text-center">
          <p className="text-lg font-semibold text-[#F8FAFC]">
            {t.home.emptyTitle}
          </p>
          <p className="mt-1 max-w-md text-sm text-[#94A3B8]">
            {t.home.emptyHint}
          </p>
          <button
            onClick={() => refetchHome()}
            className="mt-4 flex items-center gap-2 rounded-xl bg-[#38BDF8] px-4 py-2 text-sm font-semibold text-[#0B0E14]"
          >
            <RefreshCw className="h-4 w-4" />
            <span>{t.common.retry}</span>
          </button>
        </div>
      )}
    </div>
  );
}
