import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  Clock,
  ExternalLink,
  Globe,
  Link2,
  Play,
  RefreshCw,
  Star,
  X,
} from "lucide-react";
import { SourceSwitcherSheet } from "../components/SourceSwitcherSheet";
import { usePreferences } from "../hooks/usePreferences";
import { formatEpisodeTag } from "../lib/episodeFormat";
import { scheduleCloudSync } from "../lib/cloudAutoSync";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";
import type { Episode, WatchProgress } from "../types/models";

export function DetailsPage() {
  const { prefs, t } = usePreferences();
  const queryClient = useQueryClient();
  const target = useAppStore((s) => s.detailsTarget);
  const openDetails = useAppStore((s) => s.openDetails);
  const goBack = useAppStore((s) => s.goBackFromDetails);
  const openPlayer = useAppStore((s) => s.openPlayer);

  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [descExpanded, setDescExpanded] = useState(false);
  const initializedSeasonKeyRef = useRef<string | null>(null);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  const [sourceSwitcherOpen, setSourceSwitcherOpen] = useState(false);
  const [switchToast, setSwitchToast] = useState<string | null>(null);

  useEffect(() => {
    if (!switchToast) return;
    const timer = window.setTimeout(() => setSwitchToast(null), 4500);
    return () => window.clearTimeout(timer);
  }, [switchToast]);

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const activeSourceName = useMemo(() => {
    if (!target) return "";
    return (
      sources.find((s) => s.id === target.sourceId)?.name ?? target.sourceId
    );
  }, [sources, target]);

  const { data: sourceLinks = [] } = useQuery({
    queryKey: ["mediaSourceLinks", target?.sourceId, target?.mediaId],
    queryFn: () => api.getMediaSourceLinks(target!.sourceId, target!.mediaId),
    enabled: Boolean(target),
  });

  const {
    data: details,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["details", target?.sourceId, target?.mediaId, target?.mediaType],
    queryFn: () =>
      api.getDetails(target!.sourceId, target!.mediaId, target!.mediaType),
    enabled: Boolean(target),
  });

  const { data: allProgress = [], isLoading: isLoadingProgress } = useQuery({
    queryKey: ["allProgress", target?.sourceId, target?.mediaId],
    queryFn: () => api.getAllProgress(target!.sourceId, target!.mediaId),
    enabled: Boolean(target),
  });

  const { data: latestProgress } = useQuery({
    queryKey: ["latestProgress", target?.sourceId, target?.mediaId],
    queryFn: () => api.getLatestProgress(target!.sourceId, target!.mediaId),
    enabled: Boolean(target),
  });

  const { data: isSaved = false } = useQuery({
    queryKey: ["watchlistSaved", target?.sourceId, target?.mediaId],
    queryFn: () => api.isSavedToWatchlist(target!.sourceId, target!.mediaId),
    enabled: Boolean(target),
  });

  const highestCompleted = useMemo(() => {
    let best: WatchProgress | null = null;
    for (const p of allProgress) {
      if (!p.isCompleted || p.episodeNumber == null) continue;
      const s = p.seasonNumber ?? 1;
      if (s <= 0) continue;
      if (!best) {
        best = p;
      } else {
        const bestS = best.seasonNumber ?? 1;
        const bestE = best.episodeNumber ?? 0;
        if (s > bestS || (s === bestS && p.episodeNumber > bestE)) {
          best = p;
        }
      }
    }
    return best;
  }, [allProgress]);

  const activeResume = useMemo(() => {
    let best: WatchProgress | null = null;
    for (const p of allProgress) {
      if (p.isCompleted || p.positionMs < 10_000) continue;
      if (!best || p.updatedAt > best.updatedAt) {
        best = p;
      }
    }
    return best;
  }, [allProgress]);

  useEffect(() => {
    setDescExpanded(false);
  }, [target?.sourceId, target?.mediaId]);

  const effectiveSeasons = useMemo(() => {
    if (!details) return [];
    if (details.seasons.length > 0) return details.seasons;
    if (details.type === "ANIME" || details.type === "TV") {
      return [
        {
          seasonNumber: 1,
          name: prefs.language === "en" ? "Season 1" : "1. Sezon",
          episodes: [],
        },
      ];
    }
    return [];
  }, [details, prefs.language]);

  useEffect(() => {
    if (!target || !effectiveSeasons.length || isLoadingProgress) return;
    const targetKey = `${target.sourceId}:${target.mediaId}`;
    if (initializedSeasonKeyRef.current === targetKey) return;
    initializedSeasonKeyRef.current = targetKey;

    const firstNonZeroSeason =
      effectiveSeasons.find((s) => s.seasonNumber > 0)?.seasonNumber ??
      effectiveSeasons[0].seasonNumber;
    const preferredSeason =
      (activeResume?.seasonNumber && activeResume.seasonNumber > 0
        ? activeResume.seasonNumber
        : null) ??
      (highestCompleted?.seasonNumber && highestCompleted.seasonNumber > 0
        ? highestCompleted.seasonNumber
        : null) ??
      firstNonZeroSeason;
    setSelectedSeason(preferredSeason);
  }, [target, effectiveSeasons, isLoadingProgress, activeResume, highestCompleted]);

  const currentSeasonObj = effectiveSeasons.find(
    (s) => s.seasonNumber === selectedSeason
  );

  const { data: fetchedEpisodes = [] } = useQuery({
    queryKey: ["episodes", target?.sourceId, target?.mediaId, selectedSeason],
    queryFn: () =>
      api.getEpisodes(target!.sourceId, target!.mediaId, selectedSeason),
    enabled:
      Boolean(target) &&
      Boolean(details) &&
      effectiveSeasons.length > 0 &&
      (currentSeasonObj?.episodes.length ?? 0) === 0,
  });

  const episodes: Episode[] = useMemo(() => {
    if (currentSeasonObj && currentSeasonObj.episodes.length > 0) {
      return currentSeasonObj.episodes;
    }
    return fetchedEpisodes;
  }, [currentSeasonObj, fetchedEpisodes]);

  const allLoadedEpisodes = useMemo(() => {
    if (!details) return [];
    return effectiveSeasons.flatMap((s) =>
      s.seasonNumber === selectedSeason ? episodes : s.episodes
    );
  }, [details, effectiveSeasons, selectedSeason, episodes]);

  const anchorSeason = highestCompleted ? (highestCompleted.seasonNumber ?? 1) : null;
  const anchorSeasonObj =
    anchorSeason != null
      ? effectiveSeasons.find((s) => s.seasonNumber === anchorSeason)
      : undefined;

  const { data: fetchedAnchorEpisodes = [] } = useQuery({
    queryKey: ["episodes", target?.sourceId, target?.mediaId, anchorSeason],
    queryFn: () =>
      api.getEpisodes(target!.sourceId, target!.mediaId, anchorSeason!),
    enabled:
      Boolean(target) &&
      Boolean(details) &&
      anchorSeason != null &&
      (anchorSeasonObj?.episodes.length ?? 0) === 0,
  });

  const anchorEpisodes: Episode[] = useMemo(() => {
    if (anchorSeasonObj && anchorSeasonObj.episodes.length > 0) {
      return anchorSeasonObj.episodes;
    }
    return fetchedAnchorEpisodes;
  }, [anchorSeasonObj, fetchedAnchorEpisodes]);

  const hasNextInAnchor = useMemo(() => {
    if (!highestCompleted || anchorSeason == null) return false;
    const we = highestCompleted.episodeNumber ?? 0;
    return anchorEpisodes.some(
      (e) =>
        e.isReleased !== false &&
        e.seasonNumber === anchorSeason &&
        e.episodeNumber > we
    );
  }, [highestCompleted, anchorSeason, anchorEpisodes]);

  const nextSeasonObj = useMemo(() => {
    if (!details || anchorSeason == null) return undefined;
    return details.seasons
      .filter((s) => s.seasonNumber > anchorSeason)
      .sort((a, b) => a.seasonNumber - b.seasonNumber)[0];
  }, [details, anchorSeason]);

  const nextSeasonNum = nextSeasonObj?.seasonNumber ?? null;

  const { data: fetchedNextSeasonEpisodes = [] } = useQuery({
    queryKey: ["episodes", target?.sourceId, target?.mediaId, nextSeasonNum],
    queryFn: () =>
      api.getEpisodes(target!.sourceId, target!.mediaId, nextSeasonNum!),
    enabled:
      Boolean(target) &&
      Boolean(details) &&
      Boolean(highestCompleted) &&
      !hasNextInAnchor &&
      nextSeasonNum != null &&
      (nextSeasonObj?.episodes.length ?? 0) === 0,
  });

  const nextSeasonEpisodes: Episode[] = useMemo(() => {
    if (nextSeasonObj && nextSeasonObj.episodes.length > 0) {
      return nextSeasonObj.episodes;
    }
    return fetchedNextSeasonEpisodes;
  }, [nextSeasonObj, fetchedNextSeasonEpisodes]);

  const mergedEpisodesForPlayer = useMemo(() => {
    const seen = new Set<string>();
    const result: Episode[] = [];
    for (const ep of [...allLoadedEpisodes, ...anchorEpisodes, ...nextSeasonEpisodes]) {
      const key = `${ep.seasonNumber}_${ep.episodeNumber}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(ep);
      }
    }
    result.sort(
      (a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber
    );
    return result;
  }, [allLoadedEpisodes, anchorEpisodes, nextSeasonEpisodes]);

  const releasedEpisodeCount = useMemo(
    () => allLoadedEpisodes.filter((e) => e.isReleased !== false).length,
    [allLoadedEpisodes]
  );

  const toggleWatchlistMutation = useMutation({
    mutationFn: () =>
      api.toggleWatchlist({
        mediaId: details!.id,
        sourceId: details!.sourceId,
        type: details!.type,
        title: details!.title,
        posterUrl: details!.posterUrl,
        year: details!.year,
        rating: details!.rating,
        externalIds: details!.externalIds,
        addedAt: Date.now(),
        knownEpisodeCount: 0,
        lastWatchedSeason: highestCompleted?.seasonNumber ?? null,
        lastWatchedEpisode: highestCompleted?.episodeNumber ?? null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["watchlistSaved", target?.sourceId, target?.mediaId],
      });
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      scheduleCloudSync("watchlist", 2000);
    },
  });

  const setEpisodeCompletedMutation = useMutation({
    mutationFn: (params: {
      seasonNumber?: number | null;
      episodeNumber?: number | null;
      completed: boolean;
    }) =>
      api.setEpisodeCompleted({
        sourceId: details!.sourceId,
        mediaId: details!.id,
        mediaType: details!.type,
        title: details!.title,
        posterUrl: details!.posterUrl,
        seasonNumber: params.seasonNumber ?? null,
        episodeNumber: params.episodeNumber ?? null,
        completed: params.completed,
        releasedCount: releasedEpisodeCount > 0 ? releasedEpisodeCount : null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["allProgress", target?.sourceId, target?.mediaId],
      });
      queryClient.invalidateQueries({
        queryKey: ["latestProgress", target?.sourceId, target?.mediaId],
      });
      queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      scheduleCloudSync("watchlist", 2000);
    },
  });

  const progressMap = useMemo(() => {
    const map = new Map<string, WatchProgress>();
    for (const p of allProgress) {
      map.set(`${p.seasonNumber ?? 0}_${p.episodeNumber ?? 0}`, p);
    }
    return map;
  }, [allProgress]);

  // Smart Primary CTA computation
  const smartCta = useMemo(() => {
    if (!details) return null;
    const isEpisodic = effectiveSeasons.length > 0;

    if (!isEpisodic) {
      if (activeResume) {
        return {
          label: t.details.resume,
          seasonNumber: null,
          episodeNumber: null,
          resumePositionMs: activeResume.positionMs,
        };
      }
      return {
        label: t.details.play,
        seasonNumber: null,
        episodeNumber: null,
        resumePositionMs: 0,
      };
    }

    if (activeResume) {
      const tag = formatEpisodeTag(
        activeResume.seasonNumber,
        activeResume.episodeNumber,
        details.type,
        prefs.language
      );
      return {
        label: tag ? `${t.details.resume} ${tag}` : t.details.resume,
        seasonNumber: activeResume.seasonNumber ?? 1,
        episodeNumber: activeResume.episodeNumber ?? 1,
        resumePositionMs: activeResume.positionMs,
      };
    }

    if (highestCompleted) {
      const ws = highestCompleted.seasonNumber ?? 1;
      const we = highestCompleted.episodeNumber ?? 0;
      const candidateEps = [...anchorEpisodes, ...nextSeasonEpisodes]
        .filter((e) => e.isReleased !== false && e.seasonNumber > 0)
        .sort((a, b) =>
          a.seasonNumber !== b.seasonNumber
            ? a.seasonNumber - b.seasonNumber
            : a.episodeNumber - b.episodeNumber
        );
      const nextEp = candidateEps.find(
        (e) =>
          e.seasonNumber > ws || (e.seasonNumber === ws && e.episodeNumber > we)
      );
      if (nextEp) {
        const tag = formatEpisodeTag(
          nextEp.seasonNumber,
          nextEp.episodeNumber,
          details.type,
          prefs.language
        );
        return {
          label: tag ? `${t.details.nextEpisode} ${tag}` : t.details.nextEpisode,
          seasonNumber: nextEp.seasonNumber,
          episodeNumber: nextEp.episodeNumber,
          resumePositionMs: 0,
        };
      }
      return {
        label: t.details.caughtUp,
        seasonNumber: ws,
        episodeNumber: we,
        resumePositionMs: 0,
      };
    }

    const firstSeasonObj =
      effectiveSeasons.find((s) => s.seasonNumber > 0) ?? effectiveSeasons[0];
    const firstSeasonPool =
      (firstSeasonObj?.episodes.length ?? 0) > 0
        ? firstSeasonObj!.episodes
        : selectedSeason === firstSeasonObj?.seasonNumber
          ? episodes
          : [];
    const firstEp = firstSeasonPool.find((e) => e.isReleased !== false);
    const firstTag = firstEp
      ? formatEpisodeTag(
          firstEp.seasonNumber,
          firstEp.episodeNumber,
          details.type,
          prefs.language
        )
      : null;
    return {
      label: firstTag ? `${t.details.play} ${firstTag}` : t.details.play,
      seasonNumber: firstEp?.seasonNumber ?? firstSeasonObj?.seasonNumber ?? 1,
      episodeNumber: firstEp?.episodeNumber ?? 1,
      resumePositionMs: 0,
    };
  }, [
    details,
    effectiveSeasons,
    activeResume,
    highestCompleted,
    anchorEpisodes,
    nextSeasonEpisodes,
    selectedSeason,
    episodes,
    prefs.language,
    t,
  ]);

  const browserPlaybackUrl = details?.browserPlaybackUrl?.trim() || null;
  const hasValidBrowserPlayback = Boolean(
    browserPlaybackUrl && browserPlaybackUrl.startsWith("https://")
  );
  const isPreviewBrowserOnly =
    Boolean(details) && details!.seasons.length === 0 && hasValidBrowserPlayback;

  const handleWatchInBrowser = async () => {
    if (!browserPlaybackUrl || !hasValidBrowserPlayback) return;
    setBrowserError(null);
    setOpeningBrowser(true);
    try {
      await api.openExternalUrl(browserPlaybackUrl);
    } catch (err) {
      setBrowserError(`${t.details.browserOpenError}: ${String(err)}`);
    } finally {
      setOpeningBrowser(false);
    }
  };

  if (!target) return null;

  const navTitle = (target as { title?: string }).title?.trim() || "";

  if (isError) {
    return (
      <div className="space-y-6 pb-12">
        <button
          type="button"
          onClick={goBack}
          aria-label={t.player.back}
          title={t.player.back}
          className="btn-obsidian-glass inline-flex h-10 w-10 items-center justify-center rounded-full text-[#CBD5E1] transition-all hover:border-[var(--accent-ice)]/40 hover:text-[#F8FAFC] active:scale-95"
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={2.25} />
        </button>

        <div className="mx-auto max-w-lg rounded-2xl border border-rose-500/30 bg-[#111318] p-8 text-center shadow-2xl">
          <p className="text-sm font-medium text-rose-300">
            {error instanceof Error ? error.message : String(error || t.common.error)}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => void refetch()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--accent-ice)] px-4 py-2 text-xs font-semibold text-[#0B0E14] transition hover:bg-[var(--accent-ice)]/90"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t.common.retry}</span>
            </button>
            {navTitle && (
              <button
                type="button"
                onClick={() => setSourceSwitcherOpen(true)}
                className="btn-obsidian-glass inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
              >
                <ArrowLeftRight className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                <span>{t.sourceSwitch.changeSource}</span>
              </button>
            )}
            <button
              type="button"
              onClick={goBack}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-white/15 hover:text-white"
            >
              <span>{t.player.back}</span>
            </button>
          </div>
        </div>

        {navTitle && (
          <SourceSwitcherSheet
            open={sourceSwitcherOpen}
            onClose={() => setSourceSwitcherOpen(false)}
            currentSourceId={target.sourceId}
            currentMediaId={target.mediaId}
            mediaType={target.mediaType}
            title={navTitle}
            onSwitched={(result) => {
              openDetails({
                sourceId: result.newSourceId,
                mediaId: result.newMediaId,
                mediaType: target.mediaType,
              });
            }}
          />
        )}
      </div>
    );
  }

  if (isLoading || !details) {
    return (
      <div className="space-y-6">
        <button
          type="button"
          onClick={goBack}
          aria-label={t.player.back}
          title={t.player.back}
          className="btn-obsidian-glass inline-flex h-10 w-10 items-center justify-center rounded-full text-[#CBD5E1] transition-all hover:border-[var(--accent-ice)]/40 hover:text-[#F8FAFC] active:scale-95"
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={2.25} />
        </button>
        <div className="h-[320px] w-full animate-pulse rounded-2xl bg-[#111318]" />
        <div className="h-8 w-64 animate-pulse rounded-lg bg-[#111318]" />
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-12">
      {/* Back button */}
      <button
        type="button"
        onClick={goBack}
        aria-label={t.player.back}
        title={t.player.back}
        className="btn-obsidian-glass inline-flex h-10 w-10 items-center justify-center rounded-full text-[#CBD5E1] transition-all hover:border-[var(--accent-ice)]/40 hover:text-[#F8FAFC] active:scale-95"
      >
        <ChevronLeft className="h-5 w-5" strokeWidth={2.25} />
      </button>

      {/* Backdrop Hero */}
      <div className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111318]">
        {(details.backdropUrl || details.posterUrl) && (
          <img
            src={details.backdropUrl ?? details.posterUrl ?? ""}
            alt={details.title}
            className="h-[220px] w-full object-cover opacity-40 sm:h-[340px]"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#08090C] via-[#08090C]/78 to-transparent" />

        <div className="relative z-10 -mt-24 flex flex-col gap-5 p-4 sm:-mt-44 sm:gap-6 sm:p-8 md:flex-row md:items-end">
          {details.posterUrl && (
            <img
              src={details.posterUrl}
              alt={details.title}
              className="h-44 w-28 shrink-0 rounded-xl border border-white/[0.10] object-cover shadow-2xl sm:h-56 sm:w-38"
            />
          )}

          <div className="flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2.5 text-xs font-medium text-[#8B95A7]">
              <span className="rounded-[7px] border border-[var(--accent-ice)]/[0.32] bg-[var(--accent-ice)]/[0.14] px-2 py-0.5 font-semibold text-[#E0F2FE]">
                {details.type}
              </span>
              {details.year && <span>{details.year}</span>}
              {details.rating != null && details.rating > 0 && (
                <span className="flex items-center gap-1 text-amber-400">
                  <Star className="h-3.5 w-3.5 fill-amber-400" />
                  {details.rating.toFixed(1)}
                </span>
              )}
              {details.runtimeMinutes && (
                <span className="flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" />
                  {details.runtimeMinutes} {t.details.minutes}
                </span>
              )}
              {activeSourceName && (
                <button
                  type="button"
                  onClick={() => setSourceSwitcherOpen(true)}
                  className="btn-obsidian-glass inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-0.5 text-[11px] font-medium"
                >
                  <span className="text-[#8B95A7]">
                    {t.sourceSwitch.currentSource}:
                  </span>
                  <span className="font-semibold text-[#F8FAFC]">{activeSourceName}</span>
                  <span className="inline-flex items-center gap-0.5 text-[var(--accent-ice)]">
                    <span>{t.sourceSwitch.changeSource}</span>
                    <ArrowLeftRight className="h-3 w-3" />
                  </span>
                </button>
              )}
              {sourceLinks.length > 1 && (
                <span className="inline-flex items-center gap-1 rounded-[7px] border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  <Link2 className="h-3 w-3" />
                  {t.sourceSwitch.unifiedTracking}
                </span>
              )}
            </div>

            <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC] sm:text-3xl">
              {details.title}
            </h1>

            {details.genres.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {details.genres.map((g) => (
                  <span
                    key={g}
                    className="rounded-[7px] border border-white/[0.08] bg-[#171A21] px-2.5 py-0.5 text-xs text-[#8B95A7]"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}

            {(() => {
              const descText = details.description || t.details.noDescription;
              const isLongDesc =
                Boolean(details.description) &&
                (descText.length > 220 || descText.split("\n").length > 4);
              return (
                <div className="max-w-3xl space-y-1.5">
                  <p
                    className={`whitespace-pre-line text-sm leading-relaxed text-[#8B95A7] ${
                      !descExpanded && isLongDesc ? "line-clamp-4" : ""
                    }`}
                  >
                    {descText}
                  </p>
                  {isLongDesc && (
                    <button
                      type="button"
                      onClick={() => setDescExpanded((prev) => !prev)}
                      className="text-xs font-semibold text-[var(--accent-ice)] transition-colors hover:text-[#7DD3FC]"
                    >
                      {descExpanded
                        ? prefs.language === "en"
                          ? "Show less"
                          : "Daha az göster"
                        : prefs.language === "en"
                          ? "Show more"
                          : "Daha fazla göster"}
                    </button>
                  )}
                </div>
              );
            })()}

            {/* Primary Actions */}
            <div className="flex flex-col gap-2.5 pt-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
              {smartCta && !isPreviewBrowserOnly && (
                <button
                  onClick={() =>
                    openPlayer({
                      sourceId: details.sourceId,
                      mediaId: details.id,
                      mediaType: details.type,
                      title: details.title,
                      posterUrl: details.posterUrl,
                      seasonNumber: smartCta.seasonNumber,
                      episodeNumber: smartCta.episodeNumber,
                      resumePositionMs: smartCta.resumePositionMs,
                      episodes: mergedEpisodesForPlayer,
                      seasons: details.seasons,
                    })
                  }
                  className="btn-obsidian-primary flex min-h-[44px] w-full items-center justify-center gap-2 px-6 py-2.5 text-sm sm:w-auto"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>{smartCta.label}</span>
                </button>
              )}

              <div className="flex flex-wrap items-center gap-2 sm:contents">
                {hasValidBrowserPlayback && (
                  <button
                    type="button"
                    onClick={handleWatchInBrowser}
                    disabled={openingBrowser}
                    className={
                      isPreviewBrowserOnly
                        ? "btn-obsidian-primary flex min-h-[44px] flex-1 items-center justify-center gap-2 px-5 py-2.5 text-sm sm:flex-none"
                        : "btn-obsidian-glass flex min-h-[44px] flex-1 items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold sm:flex-none sm:px-5 sm:text-sm"
                    }
                  >
                    <ExternalLink className={`h-4 w-4 shrink-0 ${isPreviewBrowserOnly ? "" : "text-[var(--accent-ice)]"}`} />
                    <span className="truncate">{t.details.watchInBrowser}</span>
                  </button>
                )}

                {latestProgress && !latestProgress.isCompleted && (
                  <button
                    onClick={() =>
                      setEpisodeCompletedMutation.mutate({
                        seasonNumber: latestProgress.seasonNumber,
                        episodeNumber: latestProgress.episodeNumber,
                        completed: true,
                      })
                    }
                    disabled={setEpisodeCompletedMutation.isPending}
                    className="btn-obsidian-glass flex min-h-[44px] items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold sm:px-4 sm:text-sm"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>{t.details.finishCurrentEpisode}</span>
                  </button>
                )}

                <button
                  onClick={() => toggleWatchlistMutation.mutate()}
                  className={`flex min-h-[44px] flex-1 items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold sm:flex-none sm:px-4 sm:text-sm ${
                    isSaved
                      ? "btn-obsidian-saved"
                      : "btn-obsidian-glass"
                  }`}
                >
                  {isSaved ? (
                    <BookmarkCheck className="h-4 w-4 shrink-0" />
                  ) : (
                    <Bookmark className="h-4 w-4 shrink-0" />
                  )}
                  <span className="truncate">
                    {isSaved ? t.details.inWatchlist : t.details.addToWatchlist}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setSourceSwitcherOpen(true)}
                  className="btn-obsidian-glass flex min-h-[44px] flex-1 items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium sm:flex-none sm:px-4 sm:text-sm"
                >
                  <ArrowLeftRight className="h-4 w-4 shrink-0 text-[var(--accent-ice)]" />
                  <span className="truncate">{t.sourceSwitch.changeSourceFull}</span>
                </button>
              </div>
            </div>

            {hasValidBrowserPlayback && (
              <div className="space-y-1.5 pt-1">
                <div className="inline-flex items-center gap-2 rounded-[8px] border border-white/[0.08] bg-[#171A21]/90 px-3 py-1 text-xs text-[#8B95A7]">
                  <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--accent-ice)]" />
                  <span>{t.details.browserPreviewNotice}</span>
                </div>
                {browserError && (
                  <p className="text-xs text-rose-400">{browserError}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Seasons & Episodes */}
      {effectiveSeasons.length > 0 && (
        <div className="space-y-4">
          <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
            {effectiveSeasons.map((season) => (
              <button
                key={season.seasonNumber}
                onClick={() => setSelectedSeason(season.seasonNumber)}
                className={`min-h-[42px] shrink-0 px-4 py-2 text-sm font-semibold ${
                  selectedSeason === season.seasonNumber
                    ? "btn-obsidian-ice"
                    : "btn-obsidian-chip"
                }`}
              >
                {season.name || `Sezon ${season.seasonNumber}`}
              </button>
            ))}
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {episodes.map((ep) => {
              const prog = progressMap.get(
                `${ep.seasonNumber}_${ep.episodeNumber}`
              );
              const isCompleted = prog?.isCompleted ?? false;
              const isReleased = ep.isReleased !== false;
              const ratio =
                prog && prog.durationMs > 0
                  ? prog.positionMs / prog.durationMs
                  : 0;

              const launchEpisode = () => {
                if (!isReleased) return;
                openPlayer({
                  sourceId: details.sourceId,
                  mediaId: details.id,
                  mediaType: details.type,
                  title: details.title,
                  posterUrl: details.posterUrl,
                  seasonNumber: ep.seasonNumber,
                  episodeNumber: ep.episodeNumber,
                  episodeTitle: ep.title,
                  // Replaying a completed episode starts from 0ms
                  resumePositionMs: isCompleted ? 0 : (prog?.positionMs ?? 0),
                  episodes: mergedEpisodesForPlayer,
                  seasons: effectiveSeasons,
                });
              };

              return (
                <div
                  key={`${ep.seasonNumber}_${ep.episodeNumber}_${ep.id}`}
                  role="button"
                  tabIndex={isReleased ? 0 : -1}
                  aria-disabled={!isReleased}
                  onClick={launchEpisode}
                  onKeyDown={(e) => {
                    if (isReleased && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      launchEpisode();
                    }
                  }}
                  className={`group relative flex items-center gap-4 overflow-hidden rounded-xl border border-white/[0.08] bg-[#111318] p-3.5 text-left transition-colors ${
                    isReleased
                      ? "cursor-pointer hover:border-white/[0.18] hover:bg-[#171A21]"
                      : "cursor-not-allowed opacity-55"
                  }`}
                >
                  <div
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#171A21] text-sm font-bold text-[var(--accent-ice)] transition-colors ${
                      isReleased
                        ? "group-hover:border-transparent group-hover:bg-[#F8FAFC] group-hover:text-[#090B10]"
                        : ""
                    }`}
                  >
                    {ep.episodeNumber}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-[#F8FAFC]">
                        {ep.title || `Bölüm ${ep.episodeNumber}`}
                      </p>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {!isReleased ? (
                          <span className="inline-flex items-center gap-1 rounded-[7px] bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                            {t.details.upcoming}
                          </span>
                        ) : (
                          <>
                            {isCompleted && (
                              <span className="inline-flex items-center gap-1 rounded-[7px] bg-emerald-400/[0.12] px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" />
                                {t.details.watched}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEpisodeCompletedMutation.mutate({
                                  seasonNumber: ep.seasonNumber,
                                  episodeNumber: ep.episodeNumber,
                                  completed: !isCompleted,
                                });
                              }}
                              disabled={setEpisodeCompletedMutation.isPending}
                              title={
                                isCompleted
                                  ? t.details.markUnwatched
                                  : t.details.markFinished
                              }
                              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium ${
                                isCompleted
                                  ? "btn-obsidian-saved"
                                  : "btn-obsidian-glass text-[#8B95A7] hover:text-[#F8FAFC]"
                              }`}
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              <span>
                                {isCompleted
                                  ? t.details.markUnwatched
                                  : t.details.markFinished}
                              </span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {ep.overview && (
                      <p className="mt-0.5 line-clamp-2 text-xs text-[#8B95A7]">
                        {ep.overview}
                      </p>
                    )}
                  </div>

                  {!isCompleted && ratio > 0 && (
                    <div className="absolute bottom-0 left-0 right-0 h-1 bg-[#08090C]">
                      <div
                        className="h-full bg-[var(--accent-ice)]"
                        style={{ width: `${Math.min(100, ratio * 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Source Switcher Sheet / Modal */}
      <SourceSwitcherSheet
        open={sourceSwitcherOpen}
        onClose={() => setSourceSwitcherOpen(false)}
        currentSourceId={details.sourceId}
        currentMediaId={details.id}
        mediaType={details.type}
        title={details.title}
        altTitles={details.altTitles}
        externalIds={details.externalIds}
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
          setSwitchToast(msg);
          openDetails({
            sourceId: result.newSourceId,
            mediaId: result.newMediaId,
            mediaType: details.type,
          });
        }}
      />

      {/* Source Switch Confirmation Toast */}
      {switchToast && (
        <div className="fixed bottom-20 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded-2xl border border-emerald-400/[0.28] bg-[#111318]/95 px-4 py-3 shadow-2xl backdrop-blur-2xl md:bottom-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-400/[0.15] text-emerald-400">
              <Check className="h-4 w-4" />
            </span>
            <p className="text-xs font-medium text-[#F8FAFC]">{switchToast}</p>
          </div>
          <button
            type="button"
            onClick={() => setSwitchToast(null)}
            className="rounded-lg p-1 text-[#8B95A7] hover:text-[#F8FAFC]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
