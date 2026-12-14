import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Calendar,
  CalendarClock,
  Check,
  ChevronDown,
  Compass,
  Film,
  Flame,
  Loader2,
  Server,
  Sparkles,
  Tv,
  X,
} from "lucide-react";
import { AnimeScheduleView } from "../components/AnimeScheduleView";
import { CategorySwitcherDock } from "../components/CategorySwitcherDock";
import { MediaCardView } from "../components/MediaCardView";
import { usePreferences } from "../hooks/usePreferences";
import { resolvePresetLabel } from "../lib/i18n";
import { useIsMobileLayout } from "../lib/platform";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";
import type { MediaCard, MediaType } from "../types/models";

interface BrowsePageProps {
  mediaType: MediaType;
  title: string;
}

type AnimeSubTab = "explore" | "seasonal" | "weekly";

const MAX_BROWSE_ITEMS = 200;

interface CachedBrowseList {
  page: number;
  items: MediaCard[];
  hasNextPage: boolean;
}

const persistedBrowseState: {
  animeTab: AnimeSubTab;
  selectedByType: Partial<Record<MediaType, string>>;
  selectedPresetByKey: Record<string, string>;
  listsByKey: Record<string, CachedBrowseList>;
  sourcesSignature: string;
} = {
  animeTab: "explore",
  selectedByType: {},
  selectedPresetByKey: {},
  listsByKey: {},
  sourcesSignature: "",
};

export function BrowsePage({ mediaType, title }: BrowsePageProps) {
  const { prefs, t } = usePreferences();
  const isMobile = useIsMobileLayout();
  const activeSourceId = useAppStore((s) => s.activeSourceId);
  const openDetails = useAppStore((s) => s.openDetails);
  const openReposTab = useAppStore((s) => s.openReposTab);

  const [animeTab, setAnimeTabState] = useState<AnimeSubTab>(() =>
    mediaType === "ANIME" ? persistedBrowseState.animeTab : "explore"
  );
  const setAnimeTab = (tab: AnimeSubTab) => {
    persistedBrowseState.animeTab = tab;
    setAnimeTabState(tab);
  };
  const [sourceSheetOpen, setSourceSheetOpen] = useState(false);

  // Sync anime sub-tab when navigating between categories
  useEffect(() => {
    if (mediaType === "ANIME") {
      setAnimeTabState(persistedBrowseState.animeTab);
    } else {
      setAnimeTabState("explore");
    }
  }, [mediaType]);

  const { data: sources = [], isLoading: loadingSources } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const sourcesSignature = useMemo(
    () =>
      sources
        .map((s) => `${s.id}:${s.version}:${s.enabled ? 1 : 0}`)
        .sort()
        .join("|"),
    [sources]
  );

  if (sources.length > 0 && persistedBrowseState.sourcesSignature !== sourcesSignature) {
    if (persistedBrowseState.sourcesSignature !== "") {
      persistedBrowseState.listsByKey = {};
    }
    persistedBrowseState.sourcesSignature = sourcesSignature;
  }

  const categorySources = useMemo(
    () =>
      sources.filter(
        (s) => s.enabled && s.supportedTypes.includes(mediaType)
      ),
    [sources, mediaType]
  );

  const primarySourceId = useMemo(() => {
    if (mediaType === "MOVIE") return prefs.primaryMovieSourceId;
    if (mediaType === "TV") return prefs.primaryTvSourceId;
    if (mediaType === "ANIME") return prefs.primaryAnimeSourceId;
    return null;
  }, [mediaType, prefs]);

  const [selectedByType, setSelectedByTypeState] = useState<
    Partial<Record<MediaType, string>>
  >(() => ({ ...persistedBrowseState.selectedByType }));

  const setSelectedByType = (
    updater:
      | Partial<Record<MediaType, string>>
      | ((prev: Partial<Record<MediaType, string>>) => Partial<Record<MediaType, string>>)
  ) => {
    setSelectedByTypeState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      persistedBrowseState.selectedByType = next;
      return next;
    });
  };

  const targetSourceId = useMemo(() => {
    const localOverride = selectedByType[mediaType];
    if (localOverride && categorySources.some((s) => s.id === localOverride)) {
      return localOverride;
    }
    if (activeSourceId && categorySources.some((s) => s.id === activeSourceId)) {
      return activeSourceId;
    }
    if (primarySourceId && categorySources.some((s) => s.id === primarySourceId)) {
      return primarySourceId;
    }
    return categorySources[0]?.id ?? "";
  }, [selectedByType, mediaType, categorySources, activeSourceId, primarySourceId]);

  const activeSourceName = useMemo(
    () =>
      categorySources.find((s) => s.id === targetSourceId)?.name ??
      t.browse.sourceLabel,
    [categorySources, targetSourceId, t.browse.sourceLabel]
  );

  const isExploreMode = mediaType !== "ANIME" || animeTab === "explore";

  // Dynamic source browse presets
  const { data: presets = [] } = useQuery({
    queryKey: ["browsePresets", targetSourceId, mediaType],
    queryFn: () => api.getBrowsePresets(targetSourceId, mediaType),
    enabled: Boolean(targetSourceId) && isExploreMode,
  });

  const [selectedPresetByKey, setSelectedPresetByKeyState] = useState<
    Record<string, string>
  >(() => ({ ...persistedBrowseState.selectedPresetByKey }));

  const setSelectedPresetByKey = (
    updater:
      | Record<string, string>
      | ((prev: Record<string, string>) => Record<string, string>)
  ) => {
    setSelectedPresetByKeyState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      persistedBrowseState.selectedPresetByKey = next;
      return next;
    });
  };
  const presetKey = `${targetSourceId}:${mediaType}`;

  const activePresetId = useMemo(() => {
    const chosen = selectedPresetByKey[presetKey];
    if (chosen && presets.some((p) => p.id === chosen)) {
      return chosen;
    }
    const def = presets.find((p) => p.isDefault) ?? presets[0];
    return def?.id ?? null;
  }, [selectedPresetByKey, presetKey, presets]);

  const targetSourceVersion =
    categorySources.find((s) => s.id === targetSourceId)?.version ?? "0";
  const listCacheKey = `${targetSourceId}@${targetSourceVersion}:${mediaType}:${activePresetId ?? "default"}`;

  const [page, setPage] = useState(() => persistedBrowseState.listsByKey[listCacheKey]?.page ?? 1);
  const [items, setItems] = useState<MediaCard[]>(() => persistedBrowseState.listsByKey[listCacheKey]?.items ?? []);
  const [hasNextPage, setHasNextPage] = useState(() => persistedBrowseState.listsByKey[listCacheKey]?.hasNextPage ?? false);

  // Restore cached items/page or reset when mediaType, source, or preset changes
  useEffect(() => {
    const cached = persistedBrowseState.listsByKey[listCacheKey];
    if (cached) {
      setPage(cached.page);
      setItems(cached.items);
      setHasNextPage(cached.hasNextPage);
    } else {
      setPage(1);
      setItems([]);
      setHasNextPage(false);
    }
  }, [listCacheKey]);

  const { data, isFetching } = useQuery({
    queryKey: ["browse", targetSourceId, mediaType, activePresetId ?? "default", page],
    queryFn: () =>
      api.browseMedia(
        targetSourceId,
        mediaType,
        page,
        activePresetId ? { presetId: activePresetId } : null
      ),
    enabled: Boolean(targetSourceId) && isExploreMode,
  });

  useEffect(() => {
    if (!data) return;
    setItems((prev) => {
      const base = page === 1 ? [] : prev;
      const seen = new Set(base.map((i) => `${i.sourceId}_${i.type}_${i.id}`));
      const merged = [...base];
      for (const item of data.items) {
        const key = `${item.sourceId}_${item.type}_${item.id}`;
        if (!seen.has(key) && merged.length < MAX_BROWSE_ITEMS) {
          seen.add(key);
          merged.push(item);
        }
      }
      persistedBrowseState.listsByKey[listCacheKey] = {
        page,
        items: merged,
        hasNextPage: data.hasNextPage,
      };
      return merged;
    });
    setHasNextPage(data.hasNextPage);
  }, [data, page, listCacheKey]);

  const activeDockRoute =
    mediaType === "MOVIE"
      ? "movies"
      : mediaType === "TV"
        ? "series"
        : mediaType === "ANIME"
          ? "anime"
          : "home";
  const CategoryIcon =
    mediaType === "MOVIE"
      ? Film
      : mediaType === "TV"
        ? Tv
        : mediaType === "ANIME"
          ? Flame
          : Sparkles;

  return (
    <div className="space-y-4 pb-12 md:space-y-6">
      <CategorySwitcherDock activeRoute={activeDockRoute} />

      {/* 3-way Tabs for ANIME: Desktop Underline Tabs + Mobile Obsidian Glass Segmented Control */}
      {mediaType === "ANIME" && (() => {
        const animeTabs: { id: AnimeSubTab; label: string; icon: typeof Compass }[] = [
          { id: "explore", label: t.browse.tabExplore, icon: Compass },
          { id: "seasonal", label: t.browse.tabSeasonal, icon: Calendar },
          { id: "weekly", label: t.browse.tabWeekly, icon: CalendarClock },
        ];
        return (
          <>
            {/* Desktop Underline Tabs */}
            <div className="hidden items-center gap-6 border-b border-white/[0.08] md:flex">
              {animeTabs.map((tab) => {
                const Icon = tab.icon;
                const active = animeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAnimeTab(tab.id)}
                    className={`relative flex items-center gap-2 pb-3 pt-1 text-sm font-semibold transition-colors ${
                      active
                        ? "text-[#F8FAFC]"
                        : "text-[#8B95A7] hover:text-[#F8FAFC]"
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-[var(--accent-ice)]" : "text-[#8B95A7]"
                      }`}
                    />
                    <span>{tab.label}</span>
                    {active && (
                      <span className="absolute bottom-0 left-0 right-0 h-[2px] rounded-full bg-gradient-to-r from-[var(--accent-ice)] to-[#818CF8] shadow-[0_0_10px_rgba(56,189,248,0.6)]" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Mobile Obsidian Glass Segmented Control */}
            <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.08] bg-white/[0.04] p-1 md:hidden">
              {animeTabs.map((tab) => {
                const Icon = tab.icon;
                const active = animeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAnimeTab(tab.id)}
                    className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-xs font-semibold transition-all ${
                      active
                        ? "bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                        : "text-[#8B95A7] hover:text-[#F8FAFC]"
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active ? "text-[var(--accent-ice)]" : ""
                      }`}
                    />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </>
        );
      })()}

      {/* Seasonal or Weekly Anime Schedule View */}
      {mediaType === "ANIME" && animeTab !== "explore" ? (
        <AnimeScheduleView mode={animeTab} />
      ) : (
        <>
          {/* Header & Controls */}
          {isMobile ? (
            /* Mobile: Single-line compact control bar! Left: [Source ▾], Right: scrollable preset chips */
            <div className="flex items-center gap-2">
              {categorySources.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSourceSheetOpen(true)}
                  className="btn-obsidian-glass flex min-h-[40px] max-w-[46%] shrink-0 items-center gap-1.5 rounded-[9px] px-3 py-1.5 text-xs font-semibold"
                >
                  <span className="truncate">{activeSourceName}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-ice)]" />
                </button>
              )}

              {presets.length > 0 && (
                <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                  {presets.map((preset) => {
                    const isSelected = preset.id === activePresetId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          setSelectedPresetByKey((prev) => ({
                            ...prev,
                            [presetKey]: preset.id,
                          }))
                        }
                        className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-3 py-1.5 text-xs font-semibold transition-all ${
                          isSelected
                            ? "border-white/[0.15] bg-[#1F242E] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                            : "border-white/[0.08] bg-[#111318] text-[#8B95A7] hover:text-[#F8FAFC]"
                        }`}
                      >
                        <span>{resolvePresetLabel(preset, t)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            /* Desktop: Title + Source pills + Precision Preset Toolbar */
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-[#111318] text-[var(--accent-ice)]">
                    <CategoryIcon className="h-5 w-5" />
                  </span>
                  <div>
                    <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC]">
                      {title}
                    </h1>
                    <p className="text-xs text-[#8B95A7]">
                      {items.length} {t.browse.itemsCount}
                    </p>
                  </div>
                </div>

                {categorySources.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[#8B95A7]">
                      {t.browse.sourceLabel}:
                    </span>
                    {categorySources.map((src) => {
                      const isSelected = src.id === targetSourceId;
                      return (
                        <button
                          key={src.id}
                          type="button"
                          onClick={() =>
                            setSelectedByType((prev) => ({
                              ...prev,
                              [mediaType]: src.id,
                            }))
                          }
                          className={`px-3.5 py-1.5 text-xs font-semibold ${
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
                )}
              </div>

              {/* Desktop Unified Precision Preset Toolbar */}
              {presets.length > 0 && (
                <div className="no-scrollbar overflow-x-auto pb-0.5">
                  <div className="inline-flex divide-x divide-white/[0.07] overflow-hidden rounded-[10px] border border-white/[0.08] bg-[#111318]">
                    {presets.map((preset) => {
                      const isSelected = preset.id === activePresetId;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            setSelectedPresetByKey((prev) => ({
                              ...prev,
                              [presetKey]: preset.id,
                            }))
                          }
                          className={`inline-flex shrink-0 items-center gap-2 px-3.5 py-2 text-xs transition-all ${
                            isSelected
                              ? "bg-[#1F242E] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                              : "font-medium text-[#8B95A7] hover:bg-[#171A21] hover:text-[#F8FAFC]"
                          }`}
                        >
                          <span>{resolvePresetLabel(preset, t)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Media Grid */}
          {!loadingSources && sources.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#111318] p-10 text-center sm:p-12">
              <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--accent-ice)]/30 bg-[var(--accent-ice)]/10 text-[var(--accent-ice)]">
                <Server className="h-6 w-6" />
              </span>
              <p className="text-lg font-semibold text-[#F8FAFC]">
                {t.browse.noSourcesTitle}
              </p>
              <p className="mt-1.5 max-w-md text-sm text-[#8B95A7]">
                {t.browse.noSourcesHint}
              </p>
              <button
                type="button"
                onClick={openReposTab}
                className="btn-obsidian-primary mt-5 flex min-h-[44px] items-center gap-2 px-5 py-2.5 text-sm font-semibold"
              >
                <Server className="h-4 w-4" />
                <span>{t.browse.installSourcesBtn}</span>
              </button>
            </div>
          ) : items.length === 0 && isFetching ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {Array.from({ length: 12 }).map((_, idx) => (
                <div
                  key={idx}
                  className="aspect-[2/3] w-full animate-pulse rounded-xl bg-[#111318]"
                />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-12 text-center text-sm text-[#8B95A7]">
              {t.browse.empty}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {items.map((item) => (
                  <MediaCardView
                    key={`${item.sourceId}_${item.type}_${item.id}`}
                    fluid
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
              </div>

              {hasNextPage && items.length < MAX_BROWSE_ITEMS && (
                <div className="flex justify-center pt-4">
                  <button
                    type="button"
                    onClick={() => setPage((p) => p + 1)}
                    disabled={isFetching}
                    className="btn-obsidian-glass flex min-h-[44px] items-center gap-2 px-6 py-2.5 text-sm font-medium"
                  >
                    {isFetching && <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-ice)]" />}
                    <span>{isFetching ? t.browse.loading : t.browse.loadMore}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* Mobile Source Picker Bottom Sheet */}
      {sourceSheetOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-md"
          onClick={() => setSourceSheetOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.browse.chooseSource}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-h-[70vh] overflow-hidden rounded-t-3xl border-t border-white/[0.10] bg-[#111318]/95 pb-6 shadow-2xl backdrop-blur-2xl"
          >
            <div className="flex justify-center pt-2.5 pb-1">
              <div className="h-1 w-10 rounded-full bg-white/[0.16]" />
            </div>
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3">
              <h2 className="text-base font-bold text-[#F8FAFC]">
                {t.browse.chooseSource}
              </h2>
              <button
                type="button"
                onClick={() => setSourceSheetOpen(false)}
                className="btn-obsidian-glass flex h-9 w-9 items-center justify-center text-[#8B95A7] hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[52vh] space-y-2 overflow-y-auto p-4">
              {categorySources.map((src) => {
                const isSelected = src.id === targetSourceId;
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => {
                      setSelectedByType((prev) => ({
                        ...prev,
                        [mediaType]: src.id,
                      }));
                      setSourceSheetOpen(false);
                    }}
                    className={`flex min-h-[48px] w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold ${
                      isSelected
                        ? "btn-obsidian-ice"
                        : "rounded-[10px] border border-white/[0.08] bg-[#171A21]/80 text-[#F8FAFC] hover:bg-[#1F242E]"
                    }`}
                  >
                    <span className="truncate">{src.name}</span>
                    {isSelected && <Check className="h-4 w-4 shrink-0 text-[var(--accent-ice)]" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
