import {
  Bookmark,
  FolderGit2,
  Home,
  Search,
  Settings,
} from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { useSourceUpdates } from "../hooks/useSourceUpdates";
import { useAppStore, type NavRoute } from "../store/appStore";

export function MobileBottomNav() {
  const { t } = usePreferences();
  const { totalUpdates } = useSourceUpdates();
  const route = useAppStore((s) => s.route);
  const navigate = useAppStore((s) => s.navigate);

  const items: { id: NavRoute; label: string; icon: typeof Home }[] = [
    { id: "home", label: t.nav.exploreShort, icon: Home },
    { id: "search", label: t.nav.search, icon: Search },
    { id: "watchlist", label: t.nav.watchlistShort, icon: Bookmark },
    { id: "resources", label: t.nav.resources, icon: FolderGit2 },
    { id: "settings", label: t.nav.settings, icon: Settings },
  ];

  const isExploreActive =
    route === "home" ||
    route === "movies" ||
    route === "series" ||
    route === "anime" ||
    route === "details";

  return (
    <nav className="safe-bottom shrink-0 border-t border-white/[0.08] bg-[#08090C]/92 backdrop-blur-xl">
      <div className="grid grid-cols-5 px-1 py-1">
        {items.map((item) => {
          const Icon = item.icon;
          const active =
            item.id === "home" ? isExploreActive : route === item.id;
          const badgeCount = item.id === "resources" ? totalUpdates : 0;
          const hasBadge = badgeCount > 0;
          const badgeText = badgeCount > 9 ? "9+" : String(badgeCount);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`flex min-h-[50px] flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-1.5 text-[11px] font-medium transition-all duration-200 ${
                active
                  ? "border-white/[0.14] bg-white/[0.08] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                  : hasBadge
                    ? "border-amber-400/30 bg-amber-500/[0.08] text-amber-200 active:text-[#F8FAFC]"
                    : "border-transparent bg-transparent text-[#8B95A7] active:text-[#F8FAFC]"
              }`}
            >
              <span className="relative inline-flex">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? "stroke-[2.3]" : hasBadge ? "text-amber-300" : ""
                  }`}
                  style={active ? { color: "var(--accent-ice)" } : undefined}
                />
                {hasBadge && (
                  <span className="absolute -top-1.5 -right-2.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-400 px-1 text-[9px] font-extrabold leading-none text-[#08090C] tabular-nums ring-2 ring-[#08090C]">
                    {badgeText}
                  </span>
                )}
              </span>
              <span className="max-w-full truncate leading-none">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
