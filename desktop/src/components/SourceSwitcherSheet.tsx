import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  CheckCircle2,
  Info,
  Loader2,
  Search,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { useIsMobileLayout } from "../lib/platform";
import { api } from "../lib/tauri";
import type {
  ExternalIds,
  MediaType,
  SourceSwitchCandidate,
  SourceSwitchResult,
} from "../types/models";

export interface SourceSwitcherSheetProps {
  open: boolean;
  onClose: () => void;
  currentSourceId: string;
  currentMediaId: string;
  mediaType: MediaType;
  title: string;
  altTitles?: string[];
  externalIds?: ExternalIds | null;
  onSwitched: (result: SourceSwitchResult, candidate: SourceSwitchCandidate) => void;
}

export function SourceSwitcherSheet({
  open,
  onClose,
  currentSourceId,
  currentMediaId,
  mediaType,
  title,
  altTitles = [],
  externalIds,
  onSwitched,
}: SourceSwitcherSheetProps) {
  const { t } = usePreferences();
  const isMobile = useIsMobileLayout();
  const queryClient = useQueryClient();

  const isPendingLink = currentSourceId === "schedule_pending";

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
    enabled: open,
  });

  const targetSources = useMemo(
    () =>
      sources.filter(
        (s) =>
          s.enabled &&
          s.supportedTypes.includes(mediaType) &&
          (isPendingLink || s.id !== currentSourceId)
      ),
    [sources, mediaType, currentSourceId, isPendingLink]
  );

  const [selectedTargetSourceId, setSelectedTargetSourceId] = useState<string>("");
  const [searchInput, setSearchInput] = useState(title);
  const [debouncedQuery, setDebouncedQuery] = useState(title);
  const [switchError, setSwitchError] = useState<string | null>(null);

  // Deduplicated alt title chips
  const uniqueAltTitles = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of [title, ...altTitles]) {
      const cleaned = raw?.trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        list.push(cleaned);
      }
    }
    return list;
  }, [title, altTitles]);

  useEffect(() => {
    if (!open) return;
    setSearchInput(title);
    setDebouncedQuery(title.trim());
    setSwitchError(null);
  }, [open, title, currentSourceId, currentMediaId]);

  useEffect(() => {
    if (!open) return;
    if (
      selectedTargetSourceId &&
      targetSources.some((s) => s.id === selectedTargetSourceId)
    ) {
      return;
    }
    setSelectedTargetSourceId(targetSources[0]?.id ?? "");
  }, [open, targetSources, selectedTargetSourceId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const {
    data: candidates = [],
    isFetching,
    error: searchError,
  } = useQuery({
    queryKey: [
      "sourceSwitchCandidates",
      mediaType,
      debouncedQuery,
      selectedTargetSourceId,
      isPendingLink ? null : currentSourceId,
      currentMediaId,
      externalIds?.anilistId ?? null,
      externalIds?.tmdbId ?? null,
    ],
    queryFn: () =>
      api.searchSourceSwitchCandidates(
        mediaType,
        debouncedQuery,
        selectedTargetSourceId || null,
        isPendingLink ? null : currentSourceId,
        externalIds ?? null,
        currentMediaId,
        uniqueAltTitles
      ),
    enabled: open && Boolean(selectedTargetSourceId) && debouncedQuery.length >= 1,
    staleTime: 0,
  });

  const switchMutation = useMutation({
    mutationFn: (candidate: SourceSwitchCandidate) =>
      api.switchMediaSource({
        fromSourceId: currentSourceId,
        fromMediaId: currentMediaId,
        toSourceId: candidate.card.sourceId,
        toMediaId: candidate.card.id,
        mediaType,
        toTitle: candidate.card.title,
        toPosterUrl: candidate.card.posterUrl ?? null,
        externalIds: externalIds ?? null,
      }),
    onSuccess: (result, candidate) => {
      queryClient.invalidateQueries({ queryKey: ["details"] });
      queryClient.invalidateQueries({ queryKey: ["allProgress"] });
      queryClient.invalidateQueries({ queryKey: ["latestProgress"] });
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      queryClient.invalidateQueries({ queryKey: ["watchlistSaved"] });
      queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
      queryClient.invalidateQueries({ queryKey: ["mediaSourceLinks"] });
      onSwitched(result, candidate);
      onClose();
    },
    onError: (err) => {
      setSwitchError(String(err));
    },
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-md md:items-center md:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isPendingLink ? t.sourceSwitch.linkTitle : t.sourceSwitch.title}
        onClick={(e) => e.stopPropagation()}
        className={`flex w-full flex-col overflow-hidden border border-white/[0.10] bg-[#111318]/95 shadow-2xl backdrop-blur-2xl ${
          isMobile
            ? "max-h-[85vh] rounded-t-3xl"
            : "max-h-[82vh] max-w-2xl rounded-2xl"
        }`}
      >
        {/* Drag indicator on mobile */}
        {isMobile && (
          <div className="flex justify-center pt-2.5 pb-1">
            <div className="h-1 w-10 rounded-full bg-white/[0.16]" />
          </div>
        )}

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-ice)]/[0.30] bg-[var(--accent-ice)]/[0.12] text-[var(--accent-ice)]">
              <ArrowLeftRight className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold text-[#F8FAFC]">
                {isPendingLink ? t.sourceSwitch.linkTitle : t.sourceSwitch.title}
              </h2>
              <p className="truncate text-xs text-[#8B95A7]">{title}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="btn-obsidian-glass flex h-9 w-9 shrink-0 items-center justify-center text-[#8B95A7] hover:text-[#F8FAFC]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-4 sm:px-5">
          {/* Migration info banner */}
          <div className="flex items-start gap-2.5 rounded-xl border border-[var(--accent-ice)]/[0.24] bg-[var(--accent-ice)]/[0.09] px-3.5 py-2.5 text-xs text-[#F8FAFC]">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-ice)]" />
            <p className="leading-relaxed text-[#F8FAFC]/90">
              {t.sourceSwitch.migrationBanner}
            </p>
          </div>

          {targetSources.length === 0 ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#0B0C10]/80 p-6 text-center text-sm text-[#8B95A7]">
              {t.sourceSwitch.noOtherSources}
            </div>
          ) : (
            <>
              {/* Target source pills */}
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#8B95A7]">
                  {t.sourceSwitch.targetSourceLabel}
                </p>
                <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
                  {targetSources.map((src) => {
                    const isSelected = src.id === selectedTargetSourceId;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        onClick={() => setSelectedTargetSourceId(src.id)}
                        className={`min-h-[38px] shrink-0 px-3.5 py-1.5 text-xs font-semibold ${
                          isSelected
                            ? "btn-obsidian-ice"
                            : "btn-obsidian-chip"
                        }`}
                      >
                        {src.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Search input */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8B95A7]" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={t.sourceSwitch.searchPlaceholder}
                  className="min-h-[44px] w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] py-2.5 pl-10 pr-9 text-sm text-[#F8FAFC] placeholder-[#8B95A7]/70 outline-none transition-colors focus:border-[var(--accent-ice)]/60"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[#8B95A7] hover:text-[#F8FAFC]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Alt title quick chips */}
              {uniqueAltTitles.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-[#8B95A7]">
                    {t.sourceSwitch.altTitlesLabel}:
                  </span>
                  {uniqueAltTitles.map((alt) => {
                    const isCurrent =
                      searchInput.trim().toLowerCase() === alt.toLowerCase();
                    return (
                      <button
                        key={alt}
                        type="button"
                        onClick={() => {
                          setSearchInput(alt);
                          setDebouncedQuery(alt);
                        }}
                        className={`px-2.5 py-1 text-[11px] font-medium ${
                          isCurrent
                            ? "btn-obsidian-ice"
                            : "btn-obsidian-chip"
                        }`}
                      >
                        {alt}
                      </button>
                    );
                  })}
                </div>
              )}

              {(switchError || searchError) && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  {switchError || String(searchError)}
                </div>
              )}

              {/* Results */}
              <div className="space-y-2 pb-2">
                {isFetching ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#8B95A7]">
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-ice)]" />
                    <span>{t.sourceSwitch.searching}</span>
                  </div>
                ) : candidates.length === 0 ? (
                  <div className="rounded-xl border border-white/[0.08] bg-[#0B0C10]/70 p-6 text-center text-xs text-[#8B95A7]">
                    {t.sourceSwitch.noResults}
                  </div>
                ) : (
                  candidates.map((cand) => {
                    const pct = Math.min(100, Math.round(cand.matchScore * 100));
                    return (
                      <button
                        key={`${cand.card.sourceId}_${cand.card.id}`}
                        type="button"
                        disabled={switchMutation.isPending}
                        onClick={() => switchMutation.mutate(cand)}
                        className="group flex w-full items-center gap-3.5 rounded-xl border border-white/[0.08] bg-[#171A21]/75 p-2.5 text-left transition-all hover:border-[var(--accent-ice)]/50 hover:bg-[#1F242E] disabled:opacity-50"
                      >
                        {cand.card.posterUrl ? (
                          <img
                            src={cand.card.posterUrl}
                            alt={cand.card.title}
                            className="h-16 w-11 shrink-0 rounded-lg border border-white/[0.08] object-cover"
                          />
                        ) : (
                          <div className="flex h-16 w-11 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#0B0C10] text-[10px] text-[#8B95A7]">
                            {cand.card.type}
                          </div>
                        )}

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate text-sm font-semibold text-[#F8FAFC] group-hover:text-[var(--accent-ice)]">
                              {cand.card.title}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#8B95A7]">
                            <span className="rounded-md border border-white/[0.08] bg-[#0B0C10] px-1.5 py-0.5 font-medium text-[var(--accent-ice)]">
                              {cand.sourceName}
                            </span>
                            {cand.card.year && <span>{cand.card.year}</span>}
                            {cand.card.rating != null && cand.card.rating > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-amber-400">
                                <Star className="h-3 w-3 fill-amber-400" />
                                {cand.card.rating.toFixed(1)}
                              </span>
                            )}
                            {cand.isExactIdMatch ? (
                              <span className="inline-flex items-center gap-1 rounded-[7px] border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-2 py-0.5 font-semibold text-emerald-300 shadow-[inset_0_1px_0_rgba(110,231,183,0.16)]">
                                <Sparkles className="h-3 w-3" />
                                {t.sourceSwitch.exactMatch}
                              </span>
                            ) : (
                              <span className="tabular-nums text-[#8B95A7]">
                                {pct}% {t.sourceSwitch.matchScoreLabel}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center">
                          {switchMutation.isPending &&
                          switchMutation.variables?.card.id === cand.card.id ? (
                            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-ice)]" />
                          ) : (
                            <span className="flex h-8 w-8 items-center justify-center rounded-[9px] border border-white/[0.08] bg-[#111318] text-[#8B95A7] transition-colors group-hover:border-[var(--accent-ice)]/50 group-hover:bg-[#F8FAFC] group-hover:text-[#090B10]">
                              <CheckCircle2 className="h-4 w-4" />
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
