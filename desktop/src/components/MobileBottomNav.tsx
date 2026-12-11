import {
  Bookmark,
  FolderGit2,
  Home,
  Search,
  Settings,
} from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { useAppStore, type NavRoute } from "../store/appStore";

export function MobileBottomNav() {
  const { t } = usePreferences();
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
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`flex min-h-[50px] flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-1.5 text-[11px] font-medium transition-all duration-200 ${
                active
                  ? "border-white/[0.14] bg-white/[0.08] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                  : "border-transparent bg-transparent text-[#8B95A7] active:text-[#F8FAFC]"
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  active ? "stroke-[2.3]" : ""
                }`}
                style={active ? { color: "var(--accent-ice)" } : undefined}
              />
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
