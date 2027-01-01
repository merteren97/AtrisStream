import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ChevronLeft } from "lucide-react";
import { CategoryOrderHintModal } from "./components/CategoryOrderHintModal";
import { MobileBottomNav } from "./components/MobileBottomNav";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TopBar } from "./components/TopBar";
import { UpdateModal } from "./components/UpdateModal";
import { PlayerOverlay } from "./features/player/PlayerOverlay";
import { useMobileSwipeBack } from "./hooks/useMobileSwipeBack";
import { usePreferences } from "./hooks/usePreferences";
import { useAutoUpdateCheck, useUpdaterStore } from "./hooks/useUpdater";
import { useAutoCheckSourceRepositories } from "./hooks/useSourceUpdates";
import { defaultCategoryToRoute } from "./lib/categories";
import {
  flushCloudSyncNow,
  initCloudAutoSync,
  syncCloudOnForeground,
} from "./lib/cloudAutoSync";
import { installNativeHardening } from "./lib/nativeHardening";
import { isMobileOS, useIsMobileLayout } from "./lib/platform";
import { api } from "./lib/tauri";
import { BrowsePage } from "./pages/BrowsePage";
import { DetailsPage } from "./pages/DetailsPage";
import { HomePage } from "./pages/HomePage";
import { ResourcesPage } from "./pages/ResourcesPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WatchlistPage } from "./pages/WatchlistPage";
import { useAppStore } from "./store/appStore";

const isTauriEnv = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export default function App() {
  const { prefs, t, isLoading: prefsLoading, savePreferences } = usePreferences();
  const queryClient = useQueryClient();
  const mobileOS = isMobileOS();
  const isMobileLayout = useIsMobileLayout();
  const route = useAppStore((s) => s.route);
  const navigate = useAppStore((s) => s.navigate);
  const goBackFromDetails = useAppStore((s) => s.goBackFromDetails);
  const playerSession = useAppStore((s) => s.playerSession);
  const [isFrameEdgeVisible, setIsFrameEdgeVisible] = useState(!mobileOS);
  const [hintDismissedLocally, setHintDismissedLocally] = useState(false);
  const hasAppliedDefaultCategoryRef = useRef(false);
  const updateInfo = useUpdaterStore((s) => s.updateInfo);
  const openUpdateModal = useUpdaterStore((s) => s.openModal);

  const { data: sources = [], isLoading: sourcesLoading } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });
  const enabledSources = sources.filter((s) => s.enabled);

  useEffect(() => {
    if (prefsLoading || hasAppliedDefaultCategoryRef.current) return;
    hasAppliedDefaultCategoryRef.current = true;
    const targetRoute = defaultCategoryToRoute(prefs.defaultCategory);
    if (targetRoute !== "home" && route === "home") {
      navigate(targetRoute);
    }
  }, [prefsLoading, prefs.defaultCategory, route, navigate]);

  const showCategoryOrderHint =
    !prefsLoading &&
    !sourcesLoading &&
    !hintDismissedLocally &&
    enabledSources.length > 0 &&
    !prefs.hasSeenCategoryOrderHint &&
    !prefs.categoryOrder;

  const dismissCategoryOrderHint = (openSettings: boolean) => {
    setHintDismissedLocally(true);
    void savePreferences({ ...prefs, hasSeenCategoryOrderHint: true }).catch(() => {});
    if (openSettings) {
      navigate("settings");
    }
  };

  useAutoUpdateCheck();
  useAutoCheckSourceRepositories();
  useEffect(() => installNativeHardening(), []);

  useEffect(() => {
    if (playerSession) {
      document.documentElement.classList.add("player-active");
    } else {
      document.documentElement.classList.remove("player-active");
    }
    return () => {
      document.documentElement.classList.remove("player-active");
    };
  }, [playerSession]);

  useEffect(() => {
    initCloudAutoSync(queryClient);
  }, [queryClient]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncCloudOnForeground(20_000);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // Silent cross-device auto-sync on app launch (after 1.5s delay, non-blocking background thread)
  // If Cloud Sync is signed in, sync via Cloud; otherwise fall back to Local LAN paired devices.
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const cloud = await api.cloudSyncStatus();
        if (cancelled) return;
        queryClient.setQueryData(["cloudSyncStatus"], cloud);
        if (cloud.signedIn) {
          await flushCloudSyncNow("startup");
          return;
        }
      } catch {
        // Best-effort silent Cloud auto-sync
      }

      if (cancelled) return;
      api
        .syncAllPairedDevices()
        .then((outcomes) => {
          if (!cancelled && outcomes.some((o) => o.ok)) {
            queryClient.invalidateQueries({ queryKey: ["sources"] });
            queryClient.invalidateQueries({ queryKey: ["watchlist"] });
            queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
            queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
          }
        })
        .catch(() => {
          // Best-effort silent LAN auto-sync
        });
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [queryClient]);

  useEffect(() => {
    if (mobileOS || !isTauriEnv()) return;

    const syncFrameEdge = async () => {
      const domFs = document.fullscreenElement != null;
      try {
        const win = getCurrentWindow();
        const [winFs, max] = await Promise.all([
          win.isFullscreen(),
          win.isMaximized(),
        ]);
        setIsFrameEdgeVisible(!(domFs || winFs || max));
      } catch {
        setIsFrameEdgeVisible(!domFs);
      }
    };

    void syncFrameEdge();
    document.addEventListener("fullscreenchange", syncFrameEdge);

    let disposed = false;
    let unlistenResize: (() => void) | undefined;
    getCurrentWindow()
      .onResized(() => {
        void syncFrameEdge();
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenResize = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      document.removeEventListener("fullscreenchange", syncFrameEdge);
      unlistenResize?.();
    };
  }, [mobileOS]);

  // Android hardware back / gesture back & browser popstate navigation
  const handlingPopRef = useRef(false);
  const prevDepthRef = useRef(0);
  const stateRef = useRef({ route, hasPlayer: Boolean(playerSession) });
  stateRef.current = { route, hasPlayer: Boolean(playerSession) };

  useEffect(() => {
    const win = window as unknown as {
      __atrisHandleAndroidBack?: () => "handled" | "exit";
    };
    win.__atrisHandleAndroidBack = () => {
      const updater = useUpdaterStore.getState();
      if (updater.modalOpen) {
        updater.closeModal();
        return "handled";
      }
      const { route: curRoute, hasPlayer } = stateRef.current;
      if (hasPlayer) {
        window.dispatchEvent(new CustomEvent("atris-player-back"));
        return "handled";
      }
      const openDialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      if (openDialog) {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        return "handled";
      }
      if (curRoute === "details") {
        goBackFromDetails();
        return "handled";
      }
      if (curRoute !== "home") {
        navigate("home");
        return "handled";
      }
      return "exit";
    };
    return () => {
      delete win.__atrisHandleAndroidBack;
    };
  }, [goBackFromDetails, navigate]);

  useEffect(() => {
    const depth =
      (playerSession ? 2 : 0) +
      (route === "details" ? 2 : route !== "home" ? 1 : 0);
    if (!handlingPopRef.current && depth > prevDepthRef.current) {
      try {
        window.history.pushState({ atrisNav: depth }, "");
      } catch {
        // ignore history errors
      }
    }
    handlingPopRef.current = false;
    prevDepthRef.current = depth;
  }, [route, playerSession]);

  useEffect(() => {
    const onPopState = () => {
      if (document.querySelector("dialog[data-schedule-detail][open]")) return;
      const updater = useUpdaterStore.getState();
      if (updater.modalOpen) {
        handlingPopRef.current = true;
        updater.closeModal();
        return;
      }
      const { route: curRoute, hasPlayer } = stateRef.current;
      if (hasPlayer) {
        handlingPopRef.current = true;
        window.dispatchEvent(new CustomEvent("atris-player-back"));
        return;
      }
      if (curRoute === "details") {
        handlingPopRef.current = true;
        goBackFromDetails();
        return;
      }
      if (curRoute !== "home") {
        handlingPopRef.current = true;
        navigate("home");
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [goBackFromDetails, navigate]);

  const mainScrollRef = useRef<HTMLElement>(null);
  const scrollByRouteRef = useRef<Record<string, number>>({});

  useEffect(() => {
    const el = mainScrollRef.current;
    if (!el) return;
    const targetTop = route === "details" ? 0 : (scrollByRouteRef.current[route] ?? 0);
    const raf = window.requestAnimationFrame(() => {
      if (mainScrollRef.current) {
        mainScrollRef.current.scrollTop = targetTop;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [route]);

  const canSwipeBack =
    mobileOS &&
    (Boolean(playerSession) || route !== "home");

  const swipeBack = useMobileSwipeBack({
    enabled: canSwipeBack,
    onBack: () => {
      const win = window as unknown as {
        __atrisHandleAndroidBack?: () => "handled" | "exit";
      };
      win.__atrisHandleAndroidBack?.();
    },
  });

  return (
    <div
      data-app-root
      className={`flex h-screen w-screen flex-col overflow-hidden bg-[#08090C] text-[#F8FAFC] ${
        !mobileOS && isFrameEdgeVisible ? "border border-white/[0.10]" : "border-0"
      }`}
    >
      {!mobileOS && (
        <TitleBar
          hasUpdate={Boolean(updateInfo?.updateAvailable)}
          updateVersion={updateInfo?.latestVersion}
          onOpenUpdateModal={openUpdateModal}
        />
      )}

      <div
        data-app-shell-content
        className={`flex min-h-0 flex-1 overflow-hidden ${
          mobileOS ? "safe-top" : ""
        }`}
      >
        {!isMobileLayout && <Sidebar />}

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TopBar />

          <main
            ref={mainScrollRef}
            onScroll={(e) => {
              if (route !== "details") {
                scrollByRouteRef.current[route] = e.currentTarget.scrollTop;
              }
            }}
            className="flex-1 overflow-y-auto px-3.5 pt-3 md:px-6 md:pt-6"
          >
            {route === "home" && <HomePage />}
            {route === "movies" && (
              <BrowsePage mediaType="MOVIE" title={t.nav.movies} />
            )}
            {route === "series" && (
              <BrowsePage mediaType="TV" title={t.nav.series} />
            )}
            {route === "anime" && (
              <BrowsePage mediaType="ANIME" title={t.nav.anime} />
            )}
            {route === "search" && <SearchPage />}
            {route === "watchlist" && <WatchlistPage />}
            {route === "resources" && <ResourcesPage />}
            {route === "settings" && <SettingsPage />}
            {route === "details" && <DetailsPage />}
          </main>

          {isMobileLayout && <MobileBottomNav />}
        </div>
      </div>

      {playerSession && <PlayerOverlay session={playerSession} />}
      <CategoryOrderHintModal
        open={showCategoryOrderHint}
        onDismiss={() => dismissCategoryOrderHint(false)}
        onOpenSettings={() => dismissCategoryOrderHint(true)}
      />
      <UpdateModal />
      {swipeBack.active && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed left-0 z-[70] flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-[#111520]/90 text-[var(--accent-ice)] shadow-xl"
          style={{
            top: `${swipeBack.y - 22}px`,
            transform: `translate3d(${Math.round(swipeBack.progress * 26 - 10)}px, 0, 0) scale(${0.82 + swipeBack.progress * 0.22})`,
            opacity: Math.min(1, swipeBack.progress * 1.35),
          }}
        >
          <ChevronLeft className="h-5 w-5" strokeWidth={2.5} />
        </div>
      )}
    </div>
  );
}
