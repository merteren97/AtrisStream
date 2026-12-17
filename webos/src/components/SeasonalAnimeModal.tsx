import { Bookmark, BookmarkCheck, CalendarClock, Film, Play, Search, Star, X } from "lucide-react";
import { useEffect } from "react";
import { translate } from "../lib/i18n";
import { setTvFocus } from "../lib/spatialNav";
import { AnimeScheduleItem, AnimeSeason } from "../types";

interface SeasonalAnimeModalProps {
  item: AnimeScheduleItem;
  language: "tr" | "en";
  togglingWatchlist: boolean;
  onToggleWatchlist: (item: AnimeScheduleItem) => void;
  onOpenSource: (item: AnimeScheduleItem) => void;
  onClose: () => void;
}

function formatSeasonLabel(season: AnimeSeason | null | undefined, lang: "tr" | "en"): string | null {
  if (!season) return null;
  if (season === "WINTER") return translate(lang, "winter");
  if (season === "SPRING") return translate(lang, "spring");
  if (season === "SUMMER") return translate(lang, "summer");
  return translate(lang, "fall");
}

function formatNextAiring(
  nextAiringAt: number | null | undefined,
  nextAiringEpisode: number | null | undefined,
  lang: "tr" | "en"
): { primary: string; relative: string | null } | null {
  if (nextAiringEpisode == null && nextAiringAt == null) return null;
  const epPart =
    nextAiringEpisode != null ? `${translate(lang, "epShort")} ${nextAiringEpisode}` : null;

  if (nextAiringAt == null) {
    return epPart ? { primary: epPart, relative: null } : null;
  }

  const locale = lang === "tr" ? "tr-TR" : "en-US";
  const dateStr = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(nextAiringAt));

  const diffMs = nextAiringAt - Date.now();
  let relative: string | null = null;
  if (diffMs <= 0 && diffMs > -12 * 3600 * 1000) {
    relative = translate(lang, "airedRecently");
  } else if (diffMs > 0) {
    const totalMinutes = Math.floor(diffMs / 60000);
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const mins = totalMinutes % 60;
    if (days > 0) {
      relative = lang === "tr" ? `${days}g ${hours}s` : `${days}d ${hours}h`;
    } else if (hours > 0) {
      relative = lang === "tr" ? `${hours}s ${mins}dk` : `${hours}h ${mins}m`;
    } else if (mins > 0) {
      relative = lang === "tr" ? `${mins}dk` : `${mins}m`;
    } else {
      relative = translate(lang, "airingSoon");
    }
  }

  return {
    primary: epPart ? `${epPart} · ${dateStr}` : dateStr,
    relative,
  };
}

export function SeasonalAnimeModal({
  item,
  language,
  togglingWatchlist,
  onToggleWatchlist,
  onOpenSource,
  onClose,
}: SeasonalAnimeModalProps) {
  const t = (k: Parameters<typeof translate>[1]) => translate(language, k);

  useEffect(() => {
    const primaryBtn = document.querySelector<HTMLElement>(
      ".tv-seasonal-modal [data-tv-autofocus='true']"
    );
    if (primaryBtn) setTvFocus(primaryBtn);
  }, [item.id]);

  const seasonLabel = formatSeasonLabel(item.season, language);
  const seasonYearText =
    seasonLabel && item.seasonYear
      ? `${seasonLabel} ${item.seasonYear}`
      : item.seasonYear
      ? String(item.seasonYear)
      : seasonLabel;

  const secondaryTitle =
    item.romajiTitle && item.romajiTitle !== item.title
      ? item.romajiTitle
      : item.nativeTitle && item.nativeTitle !== item.title
      ? item.nativeTitle
      : null;

  const airingInfo = formatNextAiring(item.nextAiringAt, item.nextAiringEpisode, language);
  const hasLinkedProvider = Boolean(
    item.linkedSourceId && item.linkedMediaId && item.linkedSourceId !== "anilist"
  );

  return (
    <div
      className="tv-modal-mask"
      role="dialog"
      aria-modal="true"
      aria-labelledby="seasonal-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="tv-modal tv-seasonal-modal" data-tv-modal="true">
        <div className="tv-seasonal-modal-header">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2 id="seasonal-modal-title" className="tv-seasonal-modal-title">
              {item.title}
            </h2>
            {secondaryTitle && (
              <p className="tv-seasonal-modal-subtitle">{secondaryTitle}</p>
            )}
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            data-tv-modal-close="true"
            className="tv-btn tv-seasonal-close-btn"
            aria-label={t("closeModal")}
            onClick={onClose}
          >
            <X size={18} />
            <span>{t("closeModal")}</span>
          </button>
        </div>

        <div className="tv-seasonal-modal-body">
          <div className="tv-seasonal-modal-poster">
            {item.posterUrl ? (
              <img src={item.posterUrl} alt={item.title} />
            ) : (
              <div className="tv-seasonal-modal-poster-fallback">
                <Film size={40} />
              </div>
            )}
          </div>

          <div className="tv-seasonal-modal-info">
            <div className="tv-seasonal-meta-row">
              {item.format && <span className="tv-chip">{item.format}</span>}
              {seasonYearText && <span className="tv-chip">{seasonYearText}</span>}
              {item.episodes != null && (
                <span className="tv-chip">
                  {t("episodesCount")} · {item.episodes}
                </span>
              )}
              {item.rating != null && (
                <span className="tv-chip tv-chip-accent">
                  <Star size={13} />
                  <span>{item.rating}</span>
                </span>
              )}
              {item.isInWatchlist && (
                <span className="tv-chip tv-chip-success">{t("inWatchlist")}</span>
              )}
            </div>

            {airingInfo && (
              <div className="tv-seasonal-airing-box">
                <CalendarClock size={18} style={{ color: "var(--accent)", flexShrink: 0 }} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="tv-seasonal-airing-label">{t("nextAiring")}</div>
                  <div className="tv-seasonal-airing-value">
                    <span>{airingInfo.primary}</span>
                    {airingInfo.relative && (
                      <span className="tv-seasonal-airing-countdown">
                        ({airingInfo.relative})
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {item.studios.length > 0 && (
              <div className="tv-seasonal-detail-line">
                <span className="tv-seasonal-detail-label">{t("studiosLabel")}: </span>
                <span>{item.studios.join(", ")}</span>
              </div>
            )}

            {item.genres.length > 0 && (
              <div className="tv-seasonal-genres">
                {item.genres.slice(0, 6).map((genre) => (
                  <span key={genre} className="tv-chip">
                    {genre}
                  </span>
                ))}
              </div>
            )}

            <div className="tv-seasonal-synopsis-wrap">
              <div className="tv-seasonal-detail-label" style={{ marginBottom: 4 }}>
                {t("synopsis")}
              </div>
              <p className="tv-seasonal-synopsis">
                {item.description || t("noSynopsis")}
              </p>
            </div>
          </div>
        </div>

        <div className="tv-seasonal-modal-actions">
          <button
            type="button"
            data-tv-focusable="true"
            data-tv-autofocus="true"
            className="tv-btn tv-btn-primary"
            onClick={() => onOpenSource(item)}
          >
            {hasLinkedProvider ? <Play size={16} /> : <Search size={16} />}
            <span>
              {hasLinkedProvider ? t("openDetailsLabel") : t("searchInSources")}
            </span>
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            aria-pressed={item.isInWatchlist}
            disabled={togglingWatchlist}
            className={`tv-btn${item.isInWatchlist ? " tv-btn-watchlist-remove" : ""}`}
            onClick={() => onToggleWatchlist(item)}
          >
            {item.isInWatchlist ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
            <span>
              {item.isInWatchlist ? t("removeFromWatchlist") : t("addWatchlist")}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
