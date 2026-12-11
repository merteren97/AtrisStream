import { useEffect } from "react";
import { ExitConfirmModal } from "./components/ExitConfirmModal";
import { TvSidebar } from "./components/TvSidebar";
import { WebOsVideoPlayer } from "./components/WebOsVideoPlayer";
import { ensureInitialTvFocus, moveSpatialFocus, TV_KEYS } from "./lib/spatialNav";
import { BrowsePage } from "./pages/BrowsePage";
import { DetailsPage } from "./pages/DetailsPage";
import { HomePage } from "./pages/HomePage";
import { ResourcesPage } from "./pages/ResourcesPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WatchlistPage } from "./pages/WatchlistPage";
import { useTvStore } from "./store/tvStore";

function isInputFocused(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select";
}

export default function App() {
  const route = useTvStore((s) => s.route);
  const playerSession = useTvStore((s) => s.playerSession);
  const exitConfirmOpen = useTvStore((s) => s.exitConfirmOpen);
  const goBack = useTvStore((s) => s.goBack);
  const setExitConfirmOpen = useTvStore((s) => s.setExitConfirmOpen);
  const bootstrap = useTvStore((s) => s.bootstrap);

  useEffect(() => {
    void bootstrap().then(() => {
      window.setTimeout(() => ensureInitialTvFocus(), 40);
    });
  }, [bootstrap]);

  useEffect(() => {
    window.setTimeout(() => ensureInitialTvFocus(), 40);
  }, [route]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (playerSession) return;
      const scope = exitConfirmOpen ? ".tv-modal" : "#root";

      if (e.keyCode === TV_KEYS.BACK || e.key === "Escape") {
        e.preventDefault();
        if (!goBack()) {
          setExitConfirmOpen(true);
        }
        return;
      }

      if (e.key === "Backspace" && !isInputFocused()) {
        e.preventDefault();
        if (!goBack()) {
          setExitConfirmOpen(true);
        }
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        moveSpatialFocus("up", scope);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        moveSpatialFocus("down", scope);
      } else if (e.key === "ArrowLeft" && !isInputFocused()) {
        e.preventDefault();
        moveSpatialFocus("left", scope);
      } else if (e.key === "ArrowRight" && !isInputFocused()) {
        e.preventDefault();
        moveSpatialFocus("right", scope);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [playerSession, exitConfirmOpen, goBack, setExitConfirmOpen]);

  return (
    <div className="tv-shell">
      <TvSidebar />
      <main className="tv-stage">
        {route === "home" && <HomePage />}
        {route === "movies" && <BrowsePage mediaType="MOVIE" />}
        {route === "series" && <BrowsePage mediaType="TV" />}
        {route === "anime" && <BrowsePage mediaType="ANIME" />}
        {route === "search" && <SearchPage />}
        {route === "watchlist" && <WatchlistPage />}
        {route === "resources" && <ResourcesPage />}
        {route === "settings" && <SettingsPage />}
        {route === "details" && <DetailsPage />}
      </main>
      <WebOsVideoPlayer />
      <ExitConfirmModal />
    </div>
  );
}
