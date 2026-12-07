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
    <nav className="safe-bottom shrink-0 border-t border-[#283347] bg-[#141923]/95 backdrop-blur-md">
      <div className="grid grid-cols-5">
        {items.map((item) => {
          const Icon = item.icon;
          const active =
            item.id === "home" ? isExploreActive : route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`flex min-h-[54px] flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium transition-colors ${
                active
                  ? "text-[#38BDF8]"
                  : "text-[#94A3B8] active:text-[#F8FAFC]"
              }`}
            >
              <Icon className={`h-5 w-5 ${active ? "stroke-[2.25]" : ""}`} />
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
