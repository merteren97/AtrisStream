import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Film, Flame, Sparkles, Tv } from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { categoryToRoute, resolveCategoryOrder } from "../lib/categories";
import { api } from "../lib/tauri";
import { useAppStore, type NavRoute } from "../store/appStore";

interface CategorySwitcherDockProps {
  activeRoute: "home" | "movies" | "series" | "anime";
}

export function CategorySwitcherDock({ activeRoute }: CategorySwitcherDockProps) {
  const { prefs, t } = usePreferences();
  const navigate = useAppStore((s) => s.navigate);

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const orderedCategories = useMemo(
    () => resolveCategoryOrder(sources, prefs.categoryOrder),
    [sources, prefs.categoryOrder]
  );

  const categoryMeta = {
    MOVIE: { label: t.home.categoryMovies, icon: Film },
    TV: { label: t.home.categorySeries, icon: Tv },
    ANIME: { label: t.home.categoryAnime, icon: Flame },
  } as const;

  const categories: {
    id: Extract<NavRoute, "home" | "movies" | "series" | "anime">;
    label: string;
    icon: typeof Sparkles;
  }[] = [
    { id: "home", label: t.home.categoryAll, icon: Sparkles },
    ...orderedCategories.map((cat) => ({
      id: categoryToRoute(cat),
      label: categoryMeta[cat].label,
      icon: categoryMeta[cat].icon,
    })),
  ];

  return (
    <div className="grid grid-cols-4 gap-2 pb-1 md:hidden">
      {categories.map((cat) => {
        const Icon = cat.icon;
        const isActive = cat.id === activeRoute;
        return (
          <button
            key={cat.id}
            type="button"
            onClick={() => navigate(cat.id)}
            className={`flex min-h-[44px] min-w-0 items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-[11px] font-semibold transition-all active:scale-[0.97] sm:gap-2 sm:px-3 sm:text-xs ${
              isActive
                ? "border-[var(--accent-ice)]/[0.36] bg-[var(--accent-ice)]/[0.14] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(186,230,253,0.18)]"
                : "border-white/[0.08] bg-[#111318] text-[#8B95A7] hover:border-white/[0.15] hover:bg-[#171A21] hover:text-[#F8FAFC]"
            }`}
          >
            <Icon
              className={`h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4 ${
                isActive ? "stroke-[2.25] text-[var(--accent-ice)]" : ""
              }`}
            />
            <span className="truncate">{cat.label}</span>
          </button>
        );
      })}
    </div>
  );
}
