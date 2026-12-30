import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Bookmark,
  Film,
  Home,
  Pin,
  PinOff,
  Search,
  Server,
  Settings,
  Sparkles,
  Tv,
} from "lucide-react";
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

  // pinned === !collapsed:
  // - When pinned: stays docked at 224px (hover-expand disabled).
  // - When unpinned: sits as a 68px icon rail and smoothly expands as an overlay on hover.
  const pinned = !collapsed;
  const [hovered, setHovered] = useState(false);
  const expanded = pinned || hovered;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useAppStore.getState().playerSession) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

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

  const isTr = prefs.language !== "en";
  const pinTooltip = pinned
    ? isTr
      ? "Menü kilidini aç (hover moduna geç · Ctrl+B)"
      : "Unlock sidebar (hover-expand rail · Ctrl+B)"
    : isTr
      ? "Menüyü açık kilitle (Ctrl+B)"
      : "Pin sidebar open (Ctrl+B)";

  return (
    <div
      className={`relative h-full shrink-0 transition-[width] duration-200 ${
        pinned ? "w-[224px]" : "w-[68px]"
      }`}
    >
      <aside
        onMouseEnter={() => {
          if (!pinned) setHovered(true);
        }}
        onMouseLeave={() => {
          if (!pinned) setHovered(false);
        }}
        className={`flex h-full flex-col border-r bg-[#0B0C10]/96 backdrop-blur-xl transition-all duration-200 ${
          pinned
            ? "w-[224px] border-white/[0.08]"
            : hovered
              ? "absolute inset-y-0 left-0 z-40 w-[224px] border-white/[0.14] shadow-[14px_0_36px_rgba(0,0,0,0.65)]"
              : "w-[68px] border-white/[0.08]"
        }`}
      >
        {/* Navigation */}
        <nav className="flex-1 space-y-1 overflow-y-auto p-3 pt-4">
          {items.map((item) => {
            const Icon = item.icon;
            const active = route === item.id;
            const badgeCount = item.id === "resources" ? totalUpdates : 0;
            const hasBadge = badgeCount > 0;
            const badgeText = badgeCount > 9 ? "9+" : String(badgeCount);
            const tooltip = hasBadge
              ? `${item.label} (${badgeCount})`
              : !expanded
                ? item.label
                : undefined;
            return (
              <button
                key={item.id}
                onClick={() => {
                  navigate(item.id);
                  if (!pinned) setHovered(false);
                }}
                title={tooltip}
                className={`group flex items-center rounded-[10px] text-sm font-medium transition-all ${
                  !expanded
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
                        boxShadow:
                          "inset 0 0 0 1px rgba(var(--accent-rgb), 0.32)",
                      }
                    : hasBadge
                      ? {
                          boxShadow:
                            "inset 0 0 0 1px rgba(245, 158, 11, 0.30)",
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
                  {!expanded && hasBadge && (
                    <span className="absolute -top-1.5 -right-2 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold leading-none text-[#08090C] tabular-nums ring-2 ring-[#0B0C10]">
                      {badgeText}
                    </span>
                  )}
                </span>
                {expanded && (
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

        {/* Minimalist Pin / Lock Toggle (locks sidebar open and disables hover-expand) */}
        <div
          className={`flex items-center border-t border-white/[0.06] p-3 ${
            expanded ? "justify-end" : "justify-center"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              if (pinned) setHovered(false);
              toggleSidebar();
            }}
            className={`flex h-9 w-9 items-center justify-center rounded-[10px] transition-colors ${
              pinned
                ? "bg-white/[0.06] text-[var(--accent-ice)] hover:bg-white/[0.10]"
                : "text-[#8B95A7] hover:bg-[#171A21] hover:text-[#F8FAFC]"
            }`}
            title={pinTooltip}
            aria-label={pinTooltip}
            aria-pressed={pinned}
          >
            {pinned ? (
              <PinOff className="h-4 w-4" />
            ) : (
              <Pin className="h-4 w-4" />
            )}
          </button>
        </div>
      </aside>
    </div>
  );
}
