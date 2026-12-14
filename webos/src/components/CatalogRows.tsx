import { memo, useEffect, useRef, useState } from "react";
import { useTvStore } from "../store/tvStore";
import type { HomeSection } from "../types";
import { MediaCardTile } from "./MediaCardTile";

const CatalogRow = memo(function CatalogRow({ section, source }: { section: HomeSection; source: string | null }) {
  const openDetails = useTvStore(s => s.openDetails);
  return (
    <section className="tv-section">
      <div className="tv-section-head"><h2 className="tv-section-title">{section.title}</h2></div>
      <div className="tv-row">
        {section.items.slice(0, 20).map(card => (
          <MediaCardTile key={card.sourceId + "-" + card.id} title={card.title}
            subtitle={card.year ? String(card.year) + (card.rating ? " · ★ " + card.rating : "") : card.subtitle}
            posterUrl={card.posterUrl}
            onSelect={() => openDetails({
              sourceId: card.sourceId || source!, mediaId: card.id, mediaType: card.type, title: card.title,
            })} />
        ))}
      </div>
    </section>
  );
});

// Keep visited rows mounted to preserve horizontal scroll and D-pad focus.
export const CatalogRows = memo(function CatalogRows({ sections, source }: { sections: HomeSection[]; source: string | null }) {
  const [count, setCount] = useState(typeof IntersectionObserver === "undefined" ? Infinity : 3);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) setCount(n => n + 3);
    }, { rootMargin: "420px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [count, sections]);
  return (
    <div onFocus={event => {
      const last = sentinel.current?.previousElementSibling;
      if (last?.contains(event.target)) setCount(n => n + 3);
    }}>
      {sections.slice(0, count).map((section, i) =>
        <CatalogRow key={section.title + i} section={section} source={source} />)}
      {count < sections.length && <div ref={sentinel} style={{ height: 1 }} />}
    </div>
  );
});
