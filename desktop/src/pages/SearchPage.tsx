import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search as SearchIcon } from "lucide-react";
import { MediaCardView } from "../components/MediaCardView";
import { usePreferences } from "../hooks/usePreferences";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";

export function SearchPage() {
  const { t } = usePreferences();
  const searchQuery = useAppStore((s) => s.searchQuery);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const activeSourceId = useAppStore((s) => s.activeSourceId);
  const openDetails = useAppStore((s) => s.openDetails);

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const enabledSources = useMemo(
    () => sources.filter((s) => s.enabled),
    [sources]
  );

  const effectiveActiveSourceId = useMemo(() => {
    if (!activeSourceId) return null;
    return enabledSources.some((s) => s.id === activeSourceId)
      ? activeSourceId
      : null;
  }, [activeSourceId, enabledSources]);

  const enabledSourcesKey = useMemo(
    () => enabledSources.map((s) => s.id).join(","),
    [enabledSources]
  );

  const [debouncedQuery, setDebouncedQuery] = useState(searchQuery.trim());

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 350);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["search", debouncedQuery, effectiveActiveSourceId, enabledSourcesKey],
    queryFn: () => api.searchMedia(debouncedQuery, 1, effectiveActiveSourceId),
    enabled: debouncedQuery.length >= 2 && enabledSources.length > 0,
    staleTime: 0,
  });

  const nonEmptyGroups = results.filter((g) => g.result.items.length > 0);

  return (
    <div className="space-y-6 pb-12">
      <div className="space-y-3">
        <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC]">
          {t.search.title}
        </h1>
        <div className="relative max-w-2xl">
          <SearchIcon className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[#8B95A7]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.search.placeholder}
            autoFocus
            className="w-full rounded-xl border border-white/[0.08] bg-[#111318] py-3 pl-12 pr-4 text-sm text-[#F8FAFC] placeholder-[#8B95A7] outline-none transition-colors focus:border-[var(--accent-ice)]/60"
          />
        </div>
      </div>

      {debouncedQuery.length < 2 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-10 text-center text-sm text-[#8B95A7]">
          {t.search.hint}
        </div>
      ) : isFetching ? (
        <div className="flex items-center gap-2 text-sm text-[#8B95A7]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-ice)]" />
          <span>{t.search.searching}</span>
        </div>
      ) : nonEmptyGroups.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-10 text-center text-sm text-[#8B95A7]">
          {t.search.noResults}
        </div>
      ) : (
        <div className="space-y-8">
          {nonEmptyGroups.map((group) => (
            <section key={group.sourceId} className="space-y-3">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-[#F8FAFC]">
                  {group.sourceName}
                </h2>
                <span className="rounded-[7px] border border-white/[0.08] bg-[#171A21] px-2 py-0.5 text-xs text-[#8B95A7]">
                  {group.result.items.length}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-5 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {group.result.items.map((item) => (
                  <MediaCardView
                    key={`${item.sourceId}_${item.type}_${item.id}`}
                    fluid
                    title={item.title}
                    posterUrl={item.posterUrl}
                    type={item.type}
                    year={item.year}
                    rating={item.rating}
                    subtitle={item.subtitle}
                    onClick={() =>
                      openDetails({
                        sourceId: item.sourceId,
                        mediaId: item.id,
                        mediaType: item.type,
                      })
                    }
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
