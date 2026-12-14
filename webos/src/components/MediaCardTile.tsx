import { Film } from "lucide-react";
import { useEffect, useState } from "react";

interface MediaCardTileProps {
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  progressPct?: number | null;
  portrait?: boolean;
  onSelect: () => void;
}

export function MediaCardTile({
  title,
  subtitle,
  posterUrl,
  progressPct,
  portrait = true,
  onSelect,
}: MediaCardTileProps) {
  // Resize only known public image variants. Leave signed URLs untouched.
  const poster = posterUrl?.replace(/^https:\/\/image\.tmdb\.org\/t\/p\/(?:original|w500|w780|w1280)\/([a-zA-Z0-9_.-]+)$/, "https://image.tmdb.org/t/p/w342/$1");
  const [imgBroken, setImgBroken] = useState(false);

  useEffect(() => {
    setImgBroken(false);
  }, [posterUrl]);

  return (
    <button
      type="button"
      data-tv-focusable="true"
      className="tv-card"
      onClick={onSelect}
    >
      <div className={`tv-card-thumb${portrait ? " poster" : ""}`}>
        {posterUrl && !imgBroken ? (
          <img
            src={poster || posterUrl}
            alt={title}
            loading="lazy"
            decoding="async"
            onError={e => {
              if (poster !== posterUrl && e.currentTarget.getAttribute("src") === poster) {
                e.currentTarget.src = posterUrl;
              } else setImgBroken(true);
            }}
          />
        ) : (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--tv-text-dim)",
            }}
          >
            <Film size={32} />
          </div>
        )}
        {typeof progressPct === "number" && progressPct > 0 && (
          <div className="tv-progress-bar">
            <div
              className="tv-progress-fill"
              style={{ width: `${Math.max(4, Math.min(100, progressPct))}%` }}
            />
          </div>
        )}
      </div>
      <div className="tv-card-body">
        <div className="tv-card-title">{title}</div>
        {subtitle && <div className="tv-card-meta">{subtitle}</div>}
      </div>
    </button>
  );
}
