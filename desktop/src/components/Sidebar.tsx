import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Film,
  Home,
  Search,
  Server,
  Settings,
  Sparkles,
  Tv,
} from "lucide-react";
import { AtrisStreamLogo } from "./AtrisStreamLogo";
import { usePreferences } from "../hooks/usePreferences";
import { useSourceUpdates } from "../hooks/useSourceUpdates";
import { categoryToRoute, resolveCategoryOrder } from "../lib/categories";
import { api } from "../lib/tauri";
import { useAppStore, type NavRoute } from "../store/appStore";

export function Sidebar() {
  const { prefs, t } = usePreferences();
  const { totalUpdates } = useSourceUpdates();
  const route = useAppStore((s) => s.route);
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const navigate = useAppStore((s) => s.navigate);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const [appVersion, setAppVersion] = useState("0.2.3");

  useEffect(() => {
    getVersion()
      .then((v) => setAppVersion(v))
      .catch(() => {
        // fallback when running outside Tauri
      });
  }, []);

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const orderedCategories = useMemo(
    () => resolveCategoryOrder(sources, prefs.categoryOrder),
    [sources, prefs.categoryOrder]
  );

  const categoryNavMeta = {
    MOVIE: { id: "movies" as NavRoute, label: t.nav.movies, icon: Film },
    TV: { id: "series" as NavRoute, label: t.nav.series, icon: Tv },
    ANIME: { id: "anime" as NavRoute, label: t.nav.anime, icon: Sparkles },
  } as const;

  const items: { id: NavRoute; label: string; icon: typeof Home }[] = [
    { id: "home", label: t.nav.home, icon: Home },
    ...orderedCategories.map((cat) => ({
      ...categoryNavMeta[cat],
      id: categoryToRoute(cat) as NavRoute,
    })),
    { id: "search", label: t.nav.search, icon: Search },
    { id: "watchlist", label: t.nav.watchlist, icon: Bookmark },
    { id: "resources", label: t.nav.resources, icon: Server },
    { id: "settings", label: t.nav.settings, icon: Settings },
  ];

  return (
    <aside
      className={`flex h-full shrink-0 flex-col border-r border-white/[0.08] bg-[#0B0C10] transition-all duration-200 ${
        collapsed ? "w-[72px]" : "w-[228px]"
      }`}
    >
      {/* Brand / Collapse Toggle */}
      <div
        className={`flex h-16 items-center border-b border-white/[0.08] ${
          collapsed ? "justify-center px-0" : "justify-between px-4"
        }`}
      >
        {!collapsed && (
          <div className="flex items-center gap-2.5 overflow-hidden">
            <AtrisStreamLogo
              themeId={prefs.accentTheme}
              showTile
              className="h-9 w-9 shrink-0 rounded-xl shadow-lg"
            />
            <span className="truncate text-lg font-bold tracking-tight text-[#F8FAFC]">
              {t.appName}
            </span>
          </div>
        )}
        <button
          onClick={toggleSidebar}
          className="rounded-[9px] p-1.5 text-[#8B95A7] transition-colors hover:bg-[#171A21] hover:text-[#F8FAFC]"
          title="Toggle sidebar"
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronLeft className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto p-3">
        {items.map((item) => {
          const Icon = item.icon;
          const active = route === item.id;
          const badgeCount = item.id === "resources" ? totalUpdates : 0;
          const hasBadge = badgeCount > 0;
          const badgeText = badgeCount > 9 ? "9+" : String(badgeCount);
          const tooltip = hasBadge
            ? `${item.label} (${badgeCount})`
            : collapsed
              ? item.label
              : undefined;
          return (
            <button
              key={item.id}
              onClick={() => navigate(item.id)}
              title={tooltip}
              className={`group flex items-center rounded-[10px] text-sm font-medium transition-all ${
                collapsed
                  ? "relative mx-auto h-10 w-11 justify-center gap-0 px-0"
                  : "w-full gap-3 px-3 py-2.5"
              } ${
                active
                  ? "text-[#F8FAFC]"
                  : hasBadge
                    ? "bg-amber-500/[0.08] text-amber-200 hover:bg-amber-500/[0.14] hover:text-[#F8FAFC]"
                    : "text-[#8B95A7] hover:bg-[#171A21] hover:text-[#F8FAFC]"
              }`}
              style={
                active
                  ? {
                      backgroundColor: "rgba(var(--accent-rgb), 0.12)",
                      boxShadow: "inset 0 0 0 1px rgba(var(--accent-rgb), 0.32)",
                    }
                  : hasBadge
                    ? {
                        boxShadow: "inset 0 0 0 1px rgba(245, 158, 11, 0.30)",
                      }
                    : undefined
              }
            >
              <span className="relative inline-flex shrink-0">
                <Icon
                  className={`h-5 w-5 shrink-0 transition-transform group-hover:scale-105 ${
                    active
                      ? ""
                      : hasBadge
                        ? "text-amber-300"
                        : "text-[#8B95A7] group-hover:text-[#F8FAFC]"
                  }`}
                  style={active ? { color: "var(--accent-ice)" } : undefined}
                />
                {collapsed && hasBadge && (
                  <span className="absolute -top-1.5 -right-2 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold leading-none text-[#08090C] tabular-nums ring-2 ring-[#0B0C10]">
                    {badgeText}
                  </span>
                )}
              </span>
              {!collapsed && (
                <>
                  <span className="min-w-0 flex-1 truncate text-left">
                    {item.label}
                  </span>
                  {hasBadge && (
                    <span className="inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-amber-400 px-1.5 text-[11px] font-bold leading-none text-[#08090C] tabular-nums shadow-[0_0_10px_rgba(245,158,11,0.35)]">
                      {badgeText}
                    </span>
                  )}
                </>
              )}
            </button>
          );
        })}
      </nav>

      {/* Version badge */}
      {!collapsed && (
        <div className="border-t border-white/[0.08] px-4 py-3 text-xs text-[#8B95A7]">
          AtrisStream Desktop v{appVersion}
        </div>
      )}
    </aside>
  );
}
