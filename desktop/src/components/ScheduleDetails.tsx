import { useLayoutEffect, useRef } from "react";
import { CalendarClock, Check, Plus, Star, X } from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { formatNextAiringBadge, normalizeEpochMs } from "../lib/countdown";
import type { AnimeScheduleItem } from "../types/models";

interface Props {
  item: AnimeScheduleItem;
  season: string;
  now: number;
  busy: boolean;
  onClose: () => void;
  onAction: () => void;
  onSource?: () => void;
}

export function ScheduleDetails({ item, season, now, busy, onClose, onAction, onSource }: Props) {
  const { prefs, t } = usePreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const at = normalizeEpochMs(item.nextAiringAt);
  const badge = formatNextAiringBadge(item.nextAiringEpisode, at, prefs.language, now);
  const description = item.description?.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "").trim();
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const back = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", back);
    return () => {
      window.removeEventListener("keydown", back);
      node.close();
    };
  }, [onClose]);

  return (
    <dialog data-schedule-detail ref={dialog} role="dialog" aria-modal="true" aria-labelledby="anime-title"
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      className="m-auto w-[min(45rem,94vw)] max-h-[88dvh] overflow-hidden rounded-2xl border border-white/15 bg-[#111318] text-[#F8FAFC] backdrop:bg-black/75">
      <div className="flex max-h-[87dvh] flex-col">
        <div className="flex items-center justify-between border-b border-white/10 py-2 pl-5 pr-2">
          <span className="text-xs font-semibold tracking-wide text-[var(--accent-ice)]">
            {[item.providerSource.toLowerCase().includes("livechart") ? "LiveChart" : "AniList", season, item.format].filter(Boolean).join("  ·  ")}
          </span>
          <button aria-label={t.common.close} onClick={onClose} className="rounded-xl p-3 hover:bg-white/10"><X size={18} /></button>
        </div>
        <div className="overflow-y-auto overscroll-contain p-5 sm:p-6">
          {item.posterUrl && <img src={item.posterUrl} alt="" className="float-left mb-4 mr-5 w-24 rounded-xl sm:w-40" />}
          <h2 id="anime-title" className="text-xl font-bold leading-tight wrap-anywhere sm:text-2xl">{item.title}</h2>
          {item.nativeTitle && item.nativeTitle !== item.title && <p className="mt-1 text-sm text-slate-400">{item.nativeTitle}</p>}
          <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-300">
            {!!item.rating && <span className="inline-flex items-center gap-1 text-amber-300"><Star size={14} fill="currentColor" />{item.rating.toFixed(1)}</span>}
            {!!item.episodes && <span>{t.details.episodes} · {item.episodes}</span>}
            <span>{item.studios.join(", ")}</span>
          </div>
          <p className="mt-2 text-sm text-slate-400">{item.genres.join(" · ")}</p>
          {at && badge && <p className="mt-4 flex items-start gap-2 text-sm font-medium text-[var(--accent-ice)] tabular-nums">
            <CalendarClock className="mt-0.5 shrink-0" size={16} /><span>{badge} · {new Date(at).toLocaleString(prefs.language, { dateStyle: "medium", timeStyle: "short" })}</span>
          </p>}
          <p className="mt-5 clear-both whitespace-pre-line text-sm leading-6 text-slate-200 wrap-anywhere sm:clear-none">{description || t.details.noDescription}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-white/10 p-4">
          {onSource && <button className="btn-obsidian-glass min-h-11 px-4 text-sm" onClick={onSource}>
            {prefs.language === "tr" ? "Kaynağı aç" : "Open source"}
          </button>}
          <button className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--accent-ice)] px-4 text-sm font-bold text-[#0B0C10] disabled:opacity-60" disabled={busy} onClick={onAction}>
            {item.isInWatchlist ? <Check size={16} /> : <Plus size={16} />}
            {item.isInWatchlist ? t.watchlist.remove : t.schedule.addToWatchlist}
          </button>
        </div>
      </div>
    </dialog>
  );
}
