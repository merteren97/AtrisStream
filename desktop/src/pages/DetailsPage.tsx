import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Play,
  Star,
} from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { formatEpisodeTag } from "../lib/episodeFormat";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";
import type { Episode, WatchProgress } from "../types/models";

export function DetailsPage() {
  const { prefs, t } = usePreferences();
  const queryClient = useQueryClient();
  const target = useAppStore((s) => s.detailsTarget);
  const goBack = useAppStore((s) => s.goBackFromDetails);
  const openPlayer = useAppStore((s) => s.openPlayer);

  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const initializedSeasonKeyRef = useRef<string | null>(null);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [openingBrowser, setOpeningBrowser] = useState(false);

  const { data: details, isLoading } = useQuery({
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
    if (!target || !details?.seasons?.length || isLoadingProgress) return;
    const targetKey = `${target.sourceId}:${target.mediaId}`;
    if (initializedSeasonKeyRef.current === targetKey) return;
    initializedSeasonKeyRef.current = targetKey;

    const firstNonZeroSeason =
      details.seasons.find((s) => s.seasonNumber > 0)?.seasonNumber ??
      details.seasons[0].seasonNumber;
    const preferredSeason =
      (activeResume?.seasonNumber && activeResume.seasonNumber > 0
        ? activeResume.seasonNumber
        : null) ??
      (highestCompleted?.seasonNumber && highestCompleted.seasonNumber > 0
        ? highestCompleted.seasonNumber
        : null) ??
      firstNonZeroSeason;
    setSelectedSeason(preferredSeason);
  }, [target, details, isLoadingProgress, activeResume, highestCompleted]);

  const currentSeasonObj = details?.seasons.find(
    (s) => s.seasonNumber === selectedSeason
  );

  const { data: fetchedEpisodes = [] } = useQuery({
    queryKey: ["episodes", target?.sourceId, target?.mediaId, selectedSeason],
    queryFn: () =>
      api.getEpisodes(target!.sourceId, target!.mediaId, selectedSeason),
    enabled:
      Boolean(target) &&
      Boolean(details) &&
      (details?.seasons.length ?? 0) > 0 &&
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
    return details.seasons.flatMap((s) =>
      s.seasonNumber === selectedSeason ? episodes : s.episodes
    );
  }, [details, selectedSeason, episodes]);

  const anchorSeason = highestCompleted ? (highestCompleted.seasonNumber ?? 1) : null;
  const anchorSeasonObj =
    anchorSeason != null
      ? details?.seasons.find((s) => s.seasonNumber === anchorSeason)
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
    const isEpisodic = details.seasons.length > 0;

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
      details.seasons.find((s) => s.seasonNumber > 0) ?? details.seasons[0];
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

  if (isLoading || !details) {
    return (
      <div className="space-y-6">
        <div className="h-[320px] w-full animate-pulse rounded-2xl bg-[#1C2331]" />
        <div className="h-8 w-64 animate-pulse rounded-lg bg-[#1C2331]" />
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-12">
      {/* Back button */}
      <button
        onClick={goBack}
        className="inline-flex items-center gap-2 rounded-xl border border-[#283347] bg-[#141923] px-3.5 py-2 text-xs font-medium text-[#94A3B8] transition-colors hover:border-[#38BDF8] hover:text-[#F8FAFC]"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>{t.player.back}</span>
      </button>

      {/* Backdrop Hero */}
      <div className="relative overflow-hidden rounded-2xl border border-[#283347] bg-[#141923]">
        {(details.backdropUrl || details.posterUrl) && (
          <img
            src={details.backdropUrl ?? details.posterUrl ?? ""}
            alt={details.title}
            className="h-[220px] w-full object-cover opacity-40 sm:h-[340px]"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0B0E14] via-[#0B0E14]/75 to-transparent" />

        <div className="relative z-10 -mt-24 flex flex-col gap-5 p-4 sm:-mt-44 sm:gap-6 sm:p-8 md:flex-row md:items-end">
          {details.posterUrl && (
            <img
              src={details.posterUrl}
              alt={details.title}
              className="h-44 w-28 shrink-0 rounded-xl border border-[#283347] object-cover shadow-2xl sm:h-56 sm:w-38"
            />
          )}

          <div className="flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2.5 text-xs font-medium text-[#94A3B8]">
              <span className="rounded-md bg-[#38BDF8]/20 px-2 py-0.5 font-semibold text-[#38BDF8]">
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
            </div>

            <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC] sm:text-3xl">
              {details.title}
            </h1>

            {details.genres.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {details.genres.map((g) => (
                  <span
                    key={g}
                    className="rounded-full border border-[#283347] bg-[#1C2331] px-2.5 py-0.5 text-xs text-[#94A3B8]"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}

            <p className="max-w-3xl text-sm leading-relaxed text-[#94A3B8]">
              {details.description || t.details.noDescription}
            </p>

            {/* Primary Actions */}
            <div className="flex flex-wrap items-center gap-3 pt-2">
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
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#38BDF8] px-6 py-2.5 text-sm font-semibold text-[#0B0E14] shadow-lg shadow-[#38BDF8]/25 transition-transform hover:scale-[1.02] sm:w-auto"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>{smartCta.label}</span>
                </button>
              )}

              {hasValidBrowserPlayback && (
                <button
                  type="button"
                  onClick={handleWatchInBrowser}
                  disabled={openingBrowser}
                  className={
                    isPreviewBrowserOnly
                      ? "flex items-center gap-2 rounded-xl bg-[#38BDF8] px-6 py-2.5 text-sm font-semibold text-[#0B0E14] shadow-lg shadow-[#38BDF8]/25 transition-transform hover:scale-[1.02] disabled:opacity-50"
                      : "flex items-center gap-2 rounded-xl border border-[#38BDF8]/50 bg-[#38BDF8]/15 px-5 py-2.5 text-sm font-semibold text-[#38BDF8] transition-colors hover:bg-[#38BDF8]/25 disabled:opacity-50"
                  }
                >
                  <ExternalLink className="h-4 w-4" />
                  <span>{t.details.watchInBrowser}</span>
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
                  className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-sm font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{t.details.finishCurrentEpisode}</span>
                </button>
              )}

              <button
                onClick={() => toggleWatchlistMutation.mutate()}
                className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-medium transition-colors ${
                  isSaved
                    ? "border-[#818CF8] bg-[#818CF8]/15 text-[#818CF8]"
                    : "border-[#283347] bg-[#1C2331] text-[#F8FAFC] hover:border-[#38BDF8]"
                }`}
              >
                {isSaved ? (
                  <BookmarkCheck className="h-4 w-4" />
                ) : (
                  <Bookmark className="h-4 w-4" />
                )}
                <span>
                  {isSaved ? t.details.inWatchlist : t.details.addToWatchlist}
                </span>
              </button>
            </div>

            {hasValidBrowserPlayback && (
              <div className="space-y-1.5 pt-1">
                <div className="inline-flex items-center gap-2 rounded-full border border-[#38BDF8]/25 bg-[#1C2331]/80 px-3 py-1 text-xs text-[#94A3B8]">
                  <Globe className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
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
      {details.seasons.length > 0 && (
        <div className="space-y-4">
          <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
            {details.seasons.map((season) => (
              <button
                key={season.seasonNumber}
                onClick={() => setSelectedSeason(season.seasonNumber)}
                className={`min-h-[44px] shrink-0 rounded-xl px-4 py-2 text-sm font-medium transition-colors ${
                  selectedSeason === season.seasonNumber
                    ? "bg-[#38BDF8] text-[#0B0E14]"
                    : "border border-[#283347] bg-[#141923] text-[#94A3B8] hover:text-[#F8FAFC]"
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
                  seasons: details.seasons,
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
                  className={`group relative flex items-center gap-4 overflow-hidden rounded-xl border border-[#283347] bg-[#141923] p-3.5 text-left transition-colors ${
                    isReleased
                      ? "cursor-pointer hover:border-[#38BDF8] hover:bg-[#1C2331]"
                      : "cursor-not-allowed opacity-55"
                  }`}
                >
                  <div
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-[#1C2331] text-sm font-bold text-[#38BDF8] ${
                      isReleased
                        ? "group-hover:bg-[#38BDF8] group-hover:text-[#0B0E14]"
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
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                            {t.details.upcoming}
                          </span>
                        ) : (
                          <>
                            {isCompleted && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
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
                              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                                isCompleted
                                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                                  : "border-[#283347] bg-[#1C2331] text-[#94A3B8] hover:border-[#38BDF8] hover:text-[#38BDF8]"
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
                      <p className="mt-0.5 line-clamp-2 text-xs text-[#94A3B8]">
                        {ep.overview}
                      </p>
                    )}
                  </div>

                  {!isCompleted && ratio > 0 && (
                    <div className="absolute bottom-0 left-0 right-0 h-1 bg-[#0B0E14]">
                      <div
                        className="h-full bg-[#38BDF8]"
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
    </div>
  );
}
