import { ArrowLeftRight, Play, X } from "lucide-react";
import { useEffect, useState } from "react";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { setTvFocus } from "../lib/spatialNav";
import { useTvStore } from "../store/tvStore";
import { ExternalIds, MediaType, SourceSwitchCandidate } from "../types";

interface SourceSwitcherOverlayProps {
  currentSourceId: string;
  currentMediaId: string;
  mediaType: MediaType;
  title: string;
  externalIds?: ExternalIds | null;
  onSwitched: (newSourceId: string, newMediaId: string, newTitle: string) => void;
  onClose: () => void;
}

export function SourceSwitcherOverlay({
  currentSourceId,
  currentMediaId,
  mediaType,
  title,
  externalIds,
  onSwitched,
  onClose,
}: SourceSwitcherOverlayProps) {
  const sources = useTvStore((s) => s.sources);
  const lang = useTvStore((s) => s.preferences.language);
  const t = (k: Parameters<typeof translate>[1]) => translate(lang, k);

  const otherSources = sources.filter(
    (s) =>
      s.enabled &&
      s.id !== currentSourceId &&
      (s.supportedTypes.length === 0 || s.supportedTypes.indexOf(mediaType) >= 0)
  );

  const [targetSourceId, setTargetSourceId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<SourceSwitchCandidate[]>([]);
  const [searching, setSearching] = useState(true);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    const closeBtn = document.querySelector<HTMLElement>("[data-tv-switcher-close='true']");
    if (closeBtn) setTvFocus(closeBtn);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSearching(true);
    tvApi
      .searchSourceSwitchCandidates({
        currentSourceId,
        mediaType,
        title,
        targetSourceId,
      })
      .then((list) => {
        if (!cancelled) {
          setCandidates(list);
          setSearching(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCandidates([]);
          setSearching(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentSourceId, mediaType, title, targetSourceId]);

  const handlePick = async (cand: SourceSwitchCandidate) => {
    setSwitching(true);
    try {
      await tvApi.switchMediaSource({
        fromSourceId: currentSourceId,
        fromMediaId: currentMediaId,
        toSourceId: cand.card.sourceId,
        toMediaId: cand.card.id,
        mediaType,
        toTitle: cand.card.title,
        toPosterUrl: cand.card.posterUrl || null,
        externalIds: externalIds || null,
      });
      onSwitched(cand.card.sourceId, cand.card.id, cand.card.title);
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="tv-drawer-mask" role="dialog" aria-modal="true">
      <div className="tv-drawer">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <ArrowLeftRight size={20} style={{ color: "var(--accent)" }} />
              <h2 style={{ fontSize: 22, fontWeight: 700 }}>{t("sourceSwitchTitle")}</h2>
            </div>
            <p style={{ fontSize: 13, color: "var(--tv-text-muted)", marginTop: 4 }}>
              {t("sourceSwitchDesc")}
            </p>
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            data-tv-switcher-close="true"
            className="tv-btn"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        {otherSources.length > 0 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              data-tv-focusable="true"
              className={`tv-btn${targetSourceId === null ? " tv-btn-primary" : ""}`}
              onClick={() => setTargetSourceId(null)}
            >
              <span>{t("allSources")}</span>
            </button>
            {otherSources.map((s) => (
              <button
                key={s.id}
                type="button"
                data-tv-focusable="true"
                className={`tv-btn${targetSourceId === s.id ? " tv-btn-primary" : ""}`}
                onClick={() => setTargetSourceId(s.id)}
              >
                <span>{s.name}</span>
              </button>
            ))}
          </div>
        )}

        {searching ? (
          <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
            {t("searchingCandidates")}
          </div>
        ) : candidates.length === 0 ? (
          <div className="tv-panel" style={{ color: "var(--tv-text-muted)" }}>
            {t("noSwitchCandidates")}
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {candidates.map((c) => (
              <button
                key={`${c.card.sourceId}-${c.card.id}`}
                type="button"
                data-tv-focusable="true"
                disabled={switching}
                className="tv-panel"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  textAlign: "left",
                  cursor: "pointer",
                }}
                onClick={() => void handlePick(c)}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "var(--tv-text)" }}>
                    {c.card.title}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--tv-text-muted)", marginTop: 3 }}>
                    {c.sourceName}
                    {c.card.year ? ` · ${c.card.year}` : ""}
                  </div>
                </div>
                <span className="tv-btn tv-btn-primary" style={{ flexShrink: 0 }}>
                  <Play size={15} />
                  <span>{c.matchScore}%</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
