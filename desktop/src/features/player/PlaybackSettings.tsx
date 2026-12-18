import { Check, Languages, Play, SkipForward, Sparkles } from "lucide-react";
import "./playerControls.css";

import { useSyncExternalStore } from "react";
import type { AppPreferences } from "../../types/models";
import { getTranslations } from "../../lib/i18n";
import { SUBTITLE_LANGUAGE_OPTIONS } from "../../lib/subtitleLanguages";

interface Props {
  prefs: AppPreferences;
  video?: HTMLVideoElement | null;
  hlsJs?: boolean;
  unavailable?: boolean;
  onChange: (patch: Partial<AppPreferences>) => void;
}

function subscribeThermal(update: () => void) {
  window.addEventListener("atris-thermal", update);
  return () => window.removeEventListener("atris-thermal", update);
}

function readThermal() {
  return (window as Window & { __atrisThermal?: number }).__atrisThermal;
}

function PlaybackInfo({ video, hlsJs, language }: {
  video: HTMLVideoElement; hlsJs?: boolean; language: string;
}) {
  const state = useSyncExternalStore(subscribeThermal, readThermal);
  const tr = language === "tr";
  const levels = tr ? ["Normal", "Ilık", "Yüksek", "Kritik"] : ["Nominal", "Fair", "Serious", "Critical"];
  const quality = video.getVideoPlaybackQuality?.();
  return (
    <div className="space-y-1 border-t border-white/10 pt-3 text-xs tabular-nums text-slate-300">
      <p>{hlsJs ? "HLS.js" : "iOS"}{video.videoWidth > 0 && <span> · {video.videoWidth} × {video.videoHeight}</span>}</p>
      {state != null && levels[state] && <p>{tr ? "Isıl durum" : "Thermal state"} · {levels[state]}</p>}
      {quality && quality.totalVideoFrames > 0 && (
        <p>{tr ? "Atlanan kareler" : "Dropped frames"} · {quality.droppedVideoFrames} / {quality.totalVideoFrames}</p>
      )}
    </div>
  );
}

function LayoutGlyph({ layout }: { layout: AppPreferences["playerLayout"] }) {
  return (
    <span aria-hidden="true" className="pc-glyph" data-kind={layout}>
      <i /><i /><i /><b><Play size={7} fill="currentColor" /></b>
    </span>
  );
}

export function PlaybackSettings({ prefs, onChange, video, hlsJs, unavailable }: Props) {
  const t = getTranslations(prefs.language).settings;
  const layout = prefs.playerLayout ?? "center";
  const toggle = (key: "ambientVideo" | "autoPlayNext", label: string, Icon: typeof Sparkles) => {
    const checked = prefs[key] ?? key === "autoPlayNext";
    return (
      <button type="button" role="switch" aria-checked={checked} aria-label={label}
        className="pc-option" onClick={() => onChange({ [key]: !checked })}>
        <Icon size={18} /><span>{label}</span><i className="pc-switch" />
      </button>
    );
  };
  return (
    <div className="pc-prefs">
      <fieldset>
        <legend>{t.playerLayout}</legend>
        <div className="pc-choices">
          {(["center","dock","rail"] as const).map(value => (
            <button key={value} type="button" aria-pressed={layout === value}
              onClick={() => onChange({ playerLayout: value })}>
              {layout === value && <Check size={12} />}
              <LayoutGlyph layout={value} />
              {t.layouts[value]}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="pc-option-list">
        {toggle("ambientVideo", t.ambientVideo, Sparkles)}
        <p role="status">{prefs.ambientVideo && unavailable ? t.ambientUnavailable : t.ambientHint}</p>
        {toggle("autoPlayNext", t.autoPlayNext, SkipForward)}
        <label className="pc-option">
          <Languages size={18} /><span>{t.audioLanguage}</span>
          <select value={prefs.preferredAudioLang || ""}
            onChange={e => onChange({ preferredAudioLang: e.target.value })}>
            <option value="">{t.sourceDefault}</option>
            <option value="original">{t.originalAudio}</option>
            <option value="dub">{t.dubAudio}</option>
            {SUBTITLE_LANGUAGE_OPTIONS.map(opt => (
              <option key={opt.code} value={opt.code}>
                {prefs.language === "tr" ? opt.labelTr : opt.labelEn}
              </option>
            ))}
          </select>
        </label>
        <p>{t.audioHint}</p>
      </div>
      {video && <PlaybackInfo video={video} hlsJs={hlsJs} language={prefs.language} />}
    </div>
  );
}
