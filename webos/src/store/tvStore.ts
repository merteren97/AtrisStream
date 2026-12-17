import { clearCatalog } from "../lib/catalogCache";
import { now, timings } from "../lib/performance";
import { diagnostic } from "../lib/diagnostic";
import { create } from "zustand";
import { tvApi } from "../lib/lunaClient";
import { applyAccentTheme } from "../lib/themes";
import {
  AnimeSeason,
  AppPreferences,
  DetailsTarget,
  InstalledSource,
  MediaType,
  PlayerSession,
  SourceRepositoryView,
  TvRoute,
} from "../types";

export type AnimeTab = "discover" | "seasonal" | "schedule";

export interface BrowseFilterState {
  animeTab: AnimeTab;
  season: AnimeSeason;
  seasonYear: number;
  sourceIdByType: Partial<Record<MediaType, string>>;
  presetIdByType: Partial<Record<MediaType, string | null>>;
  pageByType: Partial<Record<MediaType, number>>;
  lastFocusedScheduleItemId: string | null;
}

let lastSources = "";
function validateCatalog(sources: InstalledSource[]) {
  const signature = JSON.stringify(sources.map(s => [s.id, s.enabled, s.version, s.sha256, s.addedAt]));
  if (signature !== lastSources) clearCatalog();
  lastSources = signature;
}

interface TvState {
  route: TvRoute;
  previousRoute: TvRoute;
  detailsTarget: DetailsTarget | null;
  playerSession: PlayerSession | null;
  exitConfirmOpen: boolean;
  sources: InstalledSource[];
  repositories: SourceRepositoryView[];
  updateBadgeCount: number;
  preferences: AppPreferences;
  selectedHomeSourceId: string | null;
  searchInitialQuery: string | null;
  browseState: BrowseFilterState;
  bootstrapped: boolean;
  connecting: boolean;
  refreshing: boolean;
  backend: string;
  failure: string;

  setRoute: (route: TvRoute) => void;
  openSearchWithQuery: (query: string) => void;
  openDetails: (target: DetailsTarget) => void;
  goBack: () => boolean;
  setExitConfirmOpen: (open: boolean) => void;
  openPlayer: (session: PlayerSession) => void;
  closePlayer: () => void;
  setSelectedHomeSourceId: (id: string | null) => void;
  setBrowseState: (patch: Partial<BrowseFilterState>) => void;
  bootstrap: () => Promise<void>;
  refreshSourcesAndRepos: (syncRemote?: boolean) => Promise<void>;
  updatePreferences: (patch: Partial<AppPreferences>) => Promise<void>;
}

const DEFAULT_PREFS: AppPreferences = {
  language: "tr",
  accentTheme: "cyan",
  preferredQuality: "1080p",
  preferredSubtitleLang: "tr",
  subtitleAppearance: {
    fontSizeSp: 24,
    textColorArgb: 0xffffffff,
    backgroundColorArgb: 0x80000000,
    edgeType: 1,
  },
  primaryMovieSourceId: null,
  primaryTvSourceId: null,
  primaryAnimeSourceId: null,
  trackSeriesNewEpisodes: true,
  categoryOrder: null,
  defaultCategory: null,
  hasSeenCategoryOrderHint: false,
};

function computeUpdateBadgeCount(repos: SourceRepositoryView[]): number {
  let total = 0;
  for (let i = 0; i < repos.length; i += 1) {
    total += repos[i].updateCount || 0;
  }
  return total;
}

export const useTvStore = create<TvState>((set, get) => ({
  route: "home",
  previousRoute: "home",
  detailsTarget: null,
  playerSession: null,
  exitConfirmOpen: false,
  sources: [],
  repositories: [],
  updateBadgeCount: 0,
  preferences: DEFAULT_PREFS,
  selectedHomeSourceId: null,
  searchInitialQuery: null,
  browseState: {
    animeTab: "discover",
    season: "FALL",
    seasonYear: new Date().getFullYear(),
    sourceIdByType: {},
    presetIdByType: {},
    pageByType: {},
    lastFocusedScheduleItemId: null,
  },
  bootstrapped: false,
  connecting: false,
  refreshing: false,
  backend: "",
  failure: "",

  setRoute: (route) => {
    const cur = get().route;
    set({
      route,
      previousRoute: cur === "details" ? get().previousRoute : cur,
    });
  },

  openSearchWithQuery: (query) => {
    const cur = get().route;
    set({
      previousRoute: cur === "details" ? get().previousRoute : cur,
      searchInitialQuery: query,
      route: "search",
    });
  },

  openDetails: (target) => {
    const cur = get().route;
    set({
      previousRoute: cur === "details" ? get().previousRoute : cur,
      detailsTarget: target,
      route: "details",
    });
  },

  goBack: () => {
    const state = get();
    if (state.exitConfirmOpen) {
      set({ exitConfirmOpen: false });
      return true;
    }
    if (state.playerSession) {
      set({ playerSession: null });
      return true;
    }
    if (state.route === "details") {
      set({ route: state.previousRoute || "home" });
      return true;
    }
    if (state.route === "search" && state.searchInitialQuery) {
      set({ route: state.previousRoute || "home", searchInitialQuery: null });
      return true;
    }
    if (state.route !== "home") {
      set({ route: "home" });
      return true;
    }
    return false;
  },

  setExitConfirmOpen: (open) => set({ exitConfirmOpen: open }),

  openPlayer: (session) => set({ playerSession: session }),

  closePlayer: () => set({ playerSession: null }),

  setSelectedHomeSourceId: (id) => set({ selectedHomeSourceId: id }),

  setBrowseState: (patch) =>
    set((state) => ({
      browseState: {
        ...state.browseState,
        ...patch,
      },
    })),

  bootstrap: async () => {
    if (get().connecting || get().refreshing) return;
    set({ connecting: true, failure: "" });
    try {
      const ping = await tvApi.ping();
      const { prefs, sources, repos, paired, needsIndex } = await tvApi.getLibrarySnapshot();
      validateCatalog(sources);
      if (!get().bootstrapped) timings.ready = Math.round(now());
      applyAccentTheme(prefs.accentTheme);
      const preferredOrder = [
        prefs.primaryMovieSourceId,
        prefs.primaryTvSourceId,
        prefs.primaryAnimeSourceId,
      ];
      let firstEnabled: string | null = null;
      for (let i = 0; i < preferredOrder.length; i += 1) {
        const pid = preferredOrder[i];
        if (pid && sources.some((s) => s.id === pid && s.enabled)) {
          firstEnabled = pid;
          break;
        }
      }
      if (!firstEnabled) {
        firstEnabled = sources.find((s) => s.enabled)?.id || null;
      }

      let initialRoute = get().route;
      if (!get().bootstrapped && initialRoute === "home" && prefs.defaultCategory && prefs.defaultCategory !== "HOME") {
        if (prefs.defaultCategory === "MOVIE") initialRoute = "movies";
        else if (prefs.defaultCategory === "TV") initialRoute = "series";
        else if (prefs.defaultCategory === "ANIME") initialRoute = "anime";
      }

      set({
        route: initialRoute,
        preferences: prefs,
        sources,
        repositories: repos,
        updateBadgeCount: computeUpdateBadgeCount(repos),
        selectedHomeSourceId: sources.some(s => s.enabled && s.id === get().selectedHomeSourceId) ? get().selectedHomeSourceId : firstEnabled,
        bootstrapped: true,
        backend: ping.version,
        connecting: false,
        refreshing: true,
      });

      // Render local state before contacting any external host.
      const sync = paired && tvApi.syncAllPairedDevices().then(outcomes => {
        if (outcomes.some(o => o.ok)) return get().refreshSourcesAndRepos(false);
      }).catch(() => console.warn("[webOS] LAN_SYNC_FAILED"));
      const ageLimit = Date.now() - 6 * 60 * 60 * 1000;
      if (needsIndex || repos.some(({ repository: r }) => r.lastError || !r.lastSyncedAt || r.lastSyncedAt < ageLimit)) {
        await get().refreshSourcesAndRepos(true);
      }
      await sync;
    } catch (err) {
      set({ failure: diagnostic(err) });
    } finally {
      set({ connecting: false, refreshing: false });
    }
  },

  refreshSourcesAndRepos: async (syncRemote = false) => {
    if (syncRemote) await tvApi.refreshAllSourceRepositories();
    const { sources, repos } = await tvApi.getLibrarySnapshot();
    validateCatalog(sources);
    const currentSelected = get().selectedHomeSourceId;
    const stillValid = sources.some((s) => s.id === currentSelected && s.enabled);
    set({
      sources,
      repositories: repos,
      updateBadgeCount: computeUpdateBadgeCount(repos),
      selectedHomeSourceId: stillValid
        ? currentSelected
        : sources.find((s) => s.enabled)?.id || null,
    });
  },

  updatePreferences: async (patch) => {
    const next = await tvApi.savePreferences(patch);
    applyAccentTheme(next.accentTheme);
    set({ preferences: next });
  },
}));
