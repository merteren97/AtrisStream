import {
  Bookmark,
  Film,
  Home,
  Package,
  Search,
  Settings,
  Sparkles,
  Tv,
} from "lucide-react";
import { translate } from "../lib/i18n";
import { useTvStore } from "../store/tvStore";
import { TvRoute } from "../types";
import { AtrisStreamLogo } from "./AtrisStreamLogo";

export function TvSidebar() {
  const route = useTvStore((s) => s.route);
  const previousRoute = useTvStore((s) => s.previousRoute);
  const setRoute = useTvStore((s) => s.setRoute);
  const updateBadgeCount = useTvStore((s) => s.updateBadgeCount);
  const preferences = useTvStore((s) => s.preferences);
  const t = (k: Parameters<typeof translate>[1]) => translate(preferences.language, k);

  const items: Array<{
    id: TvRoute;
    label: string;
    icon: typeof Home;
    badge?: number;
  }> = [
    { id: "home", label: t("home"), icon: Home },
    { id: "movies", label: t("movies"), icon: Film },
    { id: "series", label: t("series"), icon: Tv },
    { id: "anime", label: t("anime"), icon: Sparkles },
    { id: "search", label: t("search"), icon: Search },
    { id: "watchlist", label: t("watchlist"), icon: Bookmark },
    {
      id: "resources",
      label: t("resources"),
      icon: Package,
      badge: updateBadgeCount > 0 ? updateBadgeCount : undefined,
    },
    { id: "settings", label: t("settings"), icon: Settings },
  ];

  const effectiveActive = route === "details" ? previousRoute : route;

  return (
    <aside className="tv-rail" aria-label="TV Navigation">
      <div className="tv-brand">
        <AtrisStreamLogo themeId={preferences.accentTheme} size={38} />
        <div className="tv-brand-text">
          <div className="tv-brand-title">AtrisStream</div>
          <div className="tv-brand-sub">webOS TV</div>
        </div>
      </div>

      {items.map((item) => {
        const Icon = item.icon;
        const active = effectiveActive === item.id;
        return (
          <button
            key={item.id}
            type="button"
            data-tv-focusable="true"
            data-tv-autofocus={item.id === "home" ? "true" : undefined}
            className={`tv-nav-item${active ? " active" : ""}`}
            onClick={() => setRoute(item.id)}
          >
            <Icon size={20} style={{ flexShrink: 0 }} />
            <span className="tv-nav-label">{item.label}</span>
            {item.badge !== undefined && (
              <>
                <span className="tv-nav-badge">{item.badge}</span>
                <span className="tv-nav-dot" />
              </>
            )}
          </button>
        );
      })}
    </aside>
  );
}
