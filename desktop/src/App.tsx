import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TopBar } from "./components/TopBar";
import { UpdateModal } from "./components/UpdateModal";
import { PlayerOverlay } from "./features/player/PlayerOverlay";
import { usePreferences } from "./hooks/usePreferences";
import { useAutoUpdateCheck, useUpdaterStore } from "./hooks/useUpdater";
import { installNativeHardening } from "./lib/nativeHardening";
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
  const { t } = usePreferences();
  const route = useAppStore((s) => s.route);
  const playerSession = useAppStore((s) => s.playerSession);
  const [isFrameEdgeVisible, setIsFrameEdgeVisible] = useState(true);
  const updateInfo = useUpdaterStore((s) => s.updateInfo);
  const openUpdateModal = useUpdaterStore((s) => s.openModal);

  useAutoUpdateCheck();
  useEffect(() => installNativeHardening(), []);

  useEffect(() => {
    if (!isTauriEnv()) return;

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

    let unlistenResize: (() => void) | undefined;
    getCurrentWindow()
      .onResized(() => {
        void syncFrameEdge();
      })
      .then((fn) => {
        unlistenResize = fn;
      })
      .catch(() => {});

    return () => {
      document.removeEventListener("fullscreenchange", syncFrameEdge);
      unlistenResize?.();
    };
  }, []);

  return (
    <div
      data-app-root
      className={`flex h-screen w-screen flex-col overflow-hidden bg-[#0B0E14] text-[#F8FAFC] ${
        isFrameEdgeVisible ? "border border-[#283347]" : "border-0"
      }`}
    >
      <TitleBar
        hasUpdate={Boolean(updateInfo?.updateAvailable)}
        updateVersion={updateInfo?.latestVersion}
        onOpenUpdateModal={openUpdateModal}
      />

      <div
        data-app-shell-content
        className="flex min-h-0 flex-1 overflow-hidden"
      >
        <Sidebar />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TopBar />

          <main className="flex-1 overflow-y-auto px-6 pt-6">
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
        </div>
      </div>

      {playerSession && <PlayerOverlay session={playerSession} />}
      <UpdateModal />
    </div>
  );
}
