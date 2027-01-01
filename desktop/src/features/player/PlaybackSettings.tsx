import { Check, Languages, Play, SkipForward, SlidersHorizontal, Sparkles } from "lucide-react";
import "./playerControls.css";

import { useSyncExternalStore } from "react";
import type { AppPreferences } from "../../types/models";
import { getTranslations } from "../../lib/i18n";
import { SUBTITLE_LANGUAGE_OPTIONS } from "../../lib/subtitleLanguages";

const AUDIO_SYNC_MIN_MS = -2000;
const AUDIO_SYNC_MAX_MS = 2000;
const AUDIO_SYNC_STEP_MS = 50;

export function clampAudioSyncMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  const snapped = Math.round(ms / AUDIO_SYNC_STEP_MS) * AUDIO_SYNC_STEP_MS;
  return Math.max(AUDIO_SYNC_MIN_MS, Math.min(AUDIO_SYNC_MAX_MS, snapped));
}

export function formatAudioSyncMs(ms: number): string {
  const clamped = clampAudioSyncMs(ms);
  if (clamped === 0) return "0 ms";
  return `${clamped > 0 ? "+" : ""}${clamped} ms`;
}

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
  const manualAudioSync = Boolean(prefs.manualAudioSync);
  const audioSyncOffsetMs = clampAudioSyncMs(prefs.audioSyncOffsetMs ?? 0);

  const toggle = (
    key: "ambientVideo" | "autoPlayNext" | "manualAudioSync",
    label: string,
    Icon: typeof Sparkles
  ) => {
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
        {toggle("manualAudioSync", t.manualAudioSync, SlidersHorizontal)}
        <p>{manualAudioSync ? t.manualAudioSyncManualHint : t.manualAudioSyncAutoHint}</p>
        {manualAudioSync && (
          <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.04] p-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-300">
              <span>{t.audioSyncOffset}</span>
              <button
                type="button"
                disabled={audioSyncOffsetMs === 0}
                onClick={() => onChange({ audioSyncOffsetMs: 0 })}
                className="font-medium text-[var(--accent-ice)] hover:underline disabled:cursor-default disabled:text-slate-500 disabled:no-underline"
              >
                {t.audioSyncReset}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={audioSyncOffsetMs <= AUDIO_SYNC_MIN_MS}
                onClick={() =>
                  onChange({
                    audioSyncOffsetMs: clampAudioSyncMs(audioSyncOffsetMs - AUDIO_SYNC_STEP_MS),
                  })
                }
                className="rounded-lg border border-white/10 bg-[#1C2331] py-1.5 font-mono text-xs font-medium text-[#F8FAFC] transition hover:border-[var(--accent-ice)]/40 hover:bg-[#283347] disabled:opacity-40"
              >
                -50ms
              </button>
              <div className="flex items-center justify-center rounded-lg border border-white/10 bg-[#0B0E14] py-1.5 font-mono text-xs font-semibold text-[var(--accent-ice)] tabular-nums">
                {formatAudioSyncMs(audioSyncOffsetMs)}
              </div>
              <button
                type="button"
                disabled={audioSyncOffsetMs >= AUDIO_SYNC_MAX_MS}
                onClick={() =>
                  onChange({
                    audioSyncOffsetMs: clampAudioSyncMs(audioSyncOffsetMs + AUDIO_SYNC_STEP_MS),
                  })
                }
                className="rounded-lg border border-white/10 bg-[#1C2331] py-1.5 font-mono text-xs font-medium text-[#F8FAFC] transition hover:border-[var(--accent-ice)]/40 hover:bg-[#283347] disabled:opacity-40"
              >
                +50ms
              </button>
            </div>
          </div>
        )}
      </div>
      {video && <PlaybackInfo video={video} hlsJs={hlsJs} language={prefs.language} />}
    </div>
  );
}
