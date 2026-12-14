import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MediaCardTile } from "../components/MediaCardTile";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { useTvStore } from "../store/tvStore";
import { SourceSearchResult } from "../types";

export function SearchPage() {
  const openDetails = useTvStore((s) => s.openDetails);
  const initialQuery = useTvStore((s) => s.searchInitialQuery);
  const lang = useTvStore((s) => s.preferences.language);
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);

  const [query, setQuery] = useState(initialQuery || "");
  const [results, setResults] = useState<SourceSearchResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);

  const generation = useRef(0);
  const runSearch = async (textOverride?: string) => {
    const trimmed = (textOverride !== undefined ? textOverride : query).trim();
    if (!trimmed) return;
    const request = ++generation.current;
    setLoading(true);
    setSearched(true);
    try {
      const res = await tvApi.searchMedia(trimmed, 1, null);
      if (request === generation.current) setResults(res);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (initialQuery && initialQuery.trim()) {
      setQuery(initialQuery);
      void runSearch(initialQuery);
      useTvStore.setState({ searchInitialQuery: null });
    }
  }, [initialQuery]);

  return (
    <div>
      <div className="tv-header">
        <h1 className="tv-title">{t("search")}</h1>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
        style={{ display: "flex", gap: 12, marginBottom: 26, maxWidth: 780 }}
      >
        <input
          type="text"
          data-tv-focusable="true"
          className="tv-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("searchPlaceholder")}
        />
        <button type="submit" data-tv-focusable="true" className="tv-btn tv-btn-primary">
          <Search size={18} />
          <span>{t("search")}</span>
        </button>
      </form>

      {loading ? (
        <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
          {t("buffering")}
        </div>
      ) : !searched ? (
        <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
          {t("searchEmpty")}
        </div>
      ) : results.every((r) => r.result.items.length === 0) ? (
        <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
          {t("noResults")}
        </div>
      ) : (
        results.map(
          (srcRes) =>
            srcRes.result.items.length > 0 && (
              <section key={srcRes.sourceId} className="tv-section">
                <div className="tv-section-head">
                  <h2 className="tv-section-title">{srcRes.sourceName}</h2>
                </div>
                <div className="tv-grid">
                  {srcRes.result.items.slice(0, 24).map((card) => (
                    <MediaCardTile
                      key={`${srcRes.sourceId}-${card.id}`}
                      title={card.title}
                      subtitle={card.year ? String(card.year) : card.type}
                      posterUrl={card.posterUrl}
                      onSelect={() =>
                        openDetails({
                          sourceId: card.sourceId || srcRes.sourceId,
                          mediaId: card.id,
                          mediaType: card.type,
                          title: card.title,
                        })
                      }
                    />
                  ))}
                </div>
              </section>
            )
        )
      )}
    </div>
  );
}
