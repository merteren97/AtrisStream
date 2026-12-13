import { create } from "zustand";
import { tvApi } from "../lib/lunaClient";
import { applyAccentTheme } from "../lib/themes";
import {
  AppPreferences,
  DetailsTarget,
  InstalledSource,
  PlayerSession,
  SourceRepositoryView,
  TvRoute,
} from "../types";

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
  bootstrapped: boolean;

  setRoute: (route: TvRoute) => void;
  openSearchWithQuery: (query: string) => void;
  openDetails: (target: DetailsTarget) => void;
  goBack: () => boolean;
  setExitConfirmOpen: (open: boolean) => void;
  openPlayer: (session: PlayerSession) => void;
  closePlayer: () => void;
  setSelectedHomeSourceId: (id: string | null) => void;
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
  bootstrapped: false,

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

  bootstrap: async () => {
    try {
      const [prefs, sources, repos] = await Promise.all([
        tvApi.getPreferences().catch(() => DEFAULT_PREFS),
        tvApi.getSources().catch(() => []),
        tvApi.getSourceRepositories().catch(() => []),
      ]);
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
        selectedHomeSourceId: get().selectedHomeSourceId || firstEnabled,
        bootstrapped: true,
      });

      window.setTimeout(() => {
        tvApi
          .refreshAllSourceRepositories()
          .then((fresh) => {
            set({
              repositories: fresh,
              updateBadgeCount: computeUpdateBadgeCount(fresh),
            });
          })
          .catch(() => {});
        tvApi
          .syncAllPairedDevices()
          .then((outcomes) => {
            if (outcomes.some((o) => o.ok)) {
              void get().refreshSourcesAndRepos(false);
            }
          })
          .catch(() => {});
      }, 1500);
    } catch {
      set({ bootstrapped: true });
    }
  },

  refreshSourcesAndRepos: async (syncRemote = false) => {
    const [sources, repos] = await Promise.all([
      tvApi.getSources(),
      syncRemote ? tvApi.refreshAllSourceRepositories() : tvApi.getSourceRepositories(),
    ]);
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
