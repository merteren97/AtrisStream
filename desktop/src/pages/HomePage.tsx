import { useEffect, useMemo, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Film, Flame, Info, Play, RefreshCw, Server, Sparkles, Tv } from "lucide-react";
import { CategorySwitcherDock } from "../components/CategorySwitcherDock";
import { HorizontalRow } from "../components/HorizontalRow";
import { MediaCardView } from "../components/MediaCardView";
import { usePreferences } from "../hooks/usePreferences";
import { resolveCategoryOrder } from "../lib/categories";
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
  const openReposTab = useAppStore((s) => s.openReposTab);
  const openDetails = useAppStore((s) => s.openDetails);
  const openPlayer = useAppStore((s) => s.openPlayer);

  const { data: sources = [], isLoading: loadingSources } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const homeSourceId = useMemo(() => {
    const enabledSources = sources.filter((s) => s.enabled);
    if (activeSourceId) return activeSourceId;
    if (
      prefs.primaryMovieSourceId &&
      enabledSources.some((s) => s.id === prefs.primaryMovieSourceId)
    ) {
      return prefs.primaryMovieSourceId;
    }

    const orderedCategories = resolveCategoryOrder(sources, prefs.categoryOrder);
    for (const cat of orderedCategories) {
      const preferredId =
        cat === "MOVIE"
          ? prefs.primaryMovieSourceId
          : cat === "TV"
            ? prefs.primaryTvSourceId
            : prefs.primaryAnimeSourceId;
      if (preferredId && enabledSources.some((s) => s.id === preferredId)) {
        return preferredId;
      }
      const matching = enabledSources.find((s) => s.supportedTypes.includes(cat));
      if (matching) return matching.id;
    }

    return enabledSources[0]?.id;
  }, [
    sources,
    activeSourceId,
    prefs.primaryMovieSourceId,
    prefs.primaryTvSourceId,
    prefs.primaryAnimeSourceId,
    prefs.categoryOrder,
  ]);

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
          <div className="relative h-[260px] w-full overflow-hidden rounded-3xl border border-white/[0.08] bg-[#111318] shadow-2xl sm:h-[340px] sm:rounded-2xl">
            {(heroItem.backdropUrl || heroItem.posterUrl) && (
              <img
                src={heroItem.backdropUrl ?? heroItem.posterUrl ?? ""}
                alt={heroItem.title}
                className="h-full w-full object-cover opacity-65 sm:opacity-55"
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-r from-[#08090C] via-[#08090C]/75 to-transparent" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#08090C] via-[#08090C]/45 to-transparent" />

            <div className="absolute bottom-4 left-4 right-4 max-w-xl space-y-2.5 sm:bottom-8 sm:left-8 sm:right-auto sm:space-y-4">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-[7px] border border-[var(--accent-ice)]/[0.32] bg-[var(--accent-ice)]/[0.14] px-2.5 py-0.5 text-xs font-semibold text-[#E0F2FE] backdrop-blur-sm">
                  <HeroTypeIcon className="h-3 w-3 text-[var(--accent-ice)]" />
                  {heroItem.type}
                </span>
                {heroItem.year && (
                  <span className="text-xs font-medium text-[#8B95A7]">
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
                  className="btn-obsidian-primary flex min-h-[44px] items-center gap-2 px-5 py-2.5 text-sm"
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
                  className="btn-obsidian-glass flex min-h-[44px] items-center gap-2 px-4 py-2.5 text-sm font-medium backdrop-blur-md"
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
              <div className="h-6 w-48 animate-pulse rounded-lg bg-[#111318]" />
              <div className="flex gap-4 overflow-hidden">
                {[1, 2, 3, 4, 5, 6].map((card) => (
                  <div
                    key={card}
                    className="h-[255px] w-[170px] shrink-0 animate-pulse rounded-xl bg-[#111318]"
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

      {/* Zero-sources onboarding or empty state */}
      {!loadingSources && sources.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#111318] p-10 text-center sm:p-12">
          <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--accent-ice)]/30 bg-[var(--accent-ice)]/10 text-[var(--accent-ice)]">
            <Server className="h-6 w-6" />
          </span>
          <p className="text-lg font-semibold text-[#F8FAFC]">
            {t.home.noSourcesTitle}
          </p>
          <p className="mt-1.5 max-w-md text-sm text-[#8B95A7]">
            {t.home.noSourcesHint}
          </p>
          <button
            type="button"
            onClick={openReposTab}
            className="btn-obsidian-primary mt-5 flex min-h-[44px] items-center gap-2 px-5 py-2.5 text-sm font-semibold"
          >
            <Server className="h-4 w-4" />
            <span>{t.home.installSourcesBtn}</span>
          </button>
        </div>
      ) : (
        !loadingHome &&
        homeSections.length === 0 && (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#111318] p-12 text-center">
            <p className="text-lg font-semibold text-[#F8FAFC]">
              {t.home.emptyTitle}
            </p>
            <p className="mt-1 max-w-md text-sm text-[#8B95A7]">
              {t.home.emptyHint}
            </p>
            <button
              onClick={() => refetchHome()}
              className="btn-obsidian-primary mt-4 flex items-center gap-2 px-4 py-2 text-sm"
            >
              <RefreshCw className="h-4 w-4" />
              <span>{t.common.retry}</span>
            </button>
          </div>
        )
      )}
    </div>
  );
}
