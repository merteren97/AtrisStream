import { lazy, Suspense, useEffect } from "react";
import { ExitConfirmModal } from "./components/ExitConfirmModal";
import { TvSidebar } from "./components/TvSidebar";
import { translate } from "./lib/i18n";
import { ensureInitialTvFocus, moveSpatialFocus, setTvFocus, TV_KEYS } from "./lib/spatialNav";
import { BrowsePage } from "./pages/BrowsePage";
import { DetailsPage } from "./pages/DetailsPage";
import { HomePage } from "./pages/HomePage";
import { ResourcesPage } from "./pages/ResourcesPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WatchlistPage } from "./pages/WatchlistPage";
import { useTvStore } from "./store/tvStore";

const WebOsVideoPlayer = lazy(() => import("./components/WebOsVideoPlayer").then(m => ({ default: m.WebOsVideoPlayer })));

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
  const sources = useTvStore((s) => s.sources);
  const preferences = useTvStore((s) => s.preferences);
  const bootstrapped = useTvStore((s) => s.bootstrapped);
  const setRoute = useTvStore((s) => s.setRoute);
  const updatePreferences = useTvStore((s) => s.updatePreferences);
  const goBack = useTvStore((s) => s.goBack);
  const setExitConfirmOpen = useTvStore((s) => s.setExitConfirmOpen);
  const bootstrap = useTvStore((s) => s.bootstrap);
  const t = (k: Parameters<typeof translate>[1]) => translate(preferences.language, k);

  const categoryHintOpen =
    bootstrapped &&
    !exitConfirmOpen &&
    !playerSession &&
    sources.filter((s) => s.enabled).length > 0 &&
    !preferences.hasSeenCategoryOrderHint &&
    !preferences.categoryOrder;

  useEffect(() => {
    const reconnect = () => {
      if (!document.hidden && !useTvStore.getState().playerSession) void bootstrap();
    };
    reconnect();
    window.addEventListener("online", reconnect);
    document.addEventListener("visibilitychange", reconnect);
    return () => {
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", reconnect);
    };
  }, [bootstrap]);

  useEffect(() => {
    window.setTimeout(() => ensureInitialTvFocus(), 40);
  }, [route]);

  useEffect(() => {
    if (!categoryHintOpen) return;
    const btn = document.querySelector<HTMLElement>("[data-tv-hint-primary='true']");
    if (btn) setTvFocus(btn);
  }, [categoryHintOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (playerSession) return;
      const activeDrawer = document.querySelector<HTMLElement>(".tv-drawer");
      const activeModal =
        !exitConfirmOpen && !categoryHintOpen
          ? document.querySelector<HTMLElement>(".tv-modal[data-tv-modal='true']")
          : null;
      const scope =
        exitConfirmOpen || categoryHintOpen || activeModal
          ? ".tv-modal"
          : activeDrawer
          ? ".tv-drawer"
          : "#root";

      if (e.keyCode === TV_KEYS.BACK || e.key === "Escape") {
        e.preventDefault();
        if (categoryHintOpen) {
          void updatePreferences({ hasSeenCategoryOrderHint: true });
          return;
        }
        if (activeModal) {
          activeModal.querySelector<HTMLElement>("[data-tv-modal-close='true']")?.click();
          return;
        }
        if (activeDrawer) {
          activeDrawer.querySelector<HTMLElement>("[data-tv-switcher-close='true']")?.click();
          return;
        }
        if (!goBack()) {
          setExitConfirmOpen(true);
        }
        return;
      }

      if (e.key === "Backspace" && !isInputFocused()) {
        e.preventDefault();
        if (categoryHintOpen) {
          void updatePreferences({ hasSeenCategoryOrderHint: true });
          return;
        }
        if (activeModal) {
          activeModal.querySelector<HTMLElement>("[data-tv-modal-close='true']")?.click();
          return;
        }
        if (activeDrawer) {
          activeDrawer.querySelector<HTMLElement>("[data-tv-switcher-close='true']")?.click();
          return;
        }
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
  }, [playerSession, exitConfirmOpen, categoryHintOpen, goBack, setExitConfirmOpen, updatePreferences]);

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
      {playerSession && <Suspense fallback={null}><WebOsVideoPlayer /></Suspense>}
      {categoryHintOpen && (
        <div className="tv-modal-mask" role="dialog" aria-modal="true">
          <div className="tv-modal">
            <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: 8 }}>
              {t("categoryOrderHintTitle")}
            </h2>
            <p style={{ fontSize: 15, color: "var(--tv-text-muted)", marginBottom: 24 }}>
              {t("categoryOrderHintDesc")}
            </p>
            <div style={{ display: "flex", gap: 14, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button
                type="button"
                data-tv-focusable="true"
                className="tv-btn"
                onClick={() => {
                  void updatePreferences({ hasSeenCategoryOrderHint: true });
                  setRoute("settings");
                }}
              >
                {t("openSettings")}
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                data-tv-hint-primary="true"
                className="tv-btn tv-btn-primary"
                onClick={() => void updatePreferences({ hasSeenCategoryOrderHint: true })}
              >
                {t("gotIt")}
              </button>
            </div>
          </div>
        </div>
      )}
      <ExitConfirmModal />
    </div>
  );
}
