import { normalizeSubtitleLang, SUBTITLE_LANGUAGE_OPTIONS } from "../../lib/subtitleLanguages.ts";
import type { StreamSource } from "../../types/models";

type AudioInfo = { lang: string; label: string; original?: boolean };

function language({ lang, label }: AudioInfo): string {
  for (const token of [lang, label]) {
    const code = normalizeSubtitleLang(token);
    if (SUBTITLE_LANGUAGE_OPTIONS.some(option => option.code === code)) return code;
  }
  return "";
}

function isOriginal(track: AudioInfo) {
  return track.original || /\b(original|orijinal|native|sub|subbed)\b/i.test(track.lang + " " + track.label);
}

function isDub(track: AudioInfo) {
  return /\b(dub|dubbed|dublaj)\b/i.test(track.lang + " " + track.label);
}

export function audioChoice(track: AudioInfo) {
  if (isOriginal(track)) return "original";
  return language(track) || (isDub(track) ? "dub" : "");
}

export function preferredTrack<T extends AudioInfo>(tracks: T[], choice: string, anime: boolean) {
  if (!choice) return undefined;
  if (choice === "original") {
    return tracks.find(isOriginal) ??
      (anime ? tracks.find(t => language(t) === "ja" && !isDub(t)) : undefined);
  }
  return tracks.find(t => choice === "dub" ? isDub(t) : language(t) === choice);
}

export function streamAudio(stream: StreamSource) {
  return { lang: stream.audioLang ?? "", label: stream.serverName };
}

export function preferAudio(streams: StreamSource[], choice: string, anime: boolean) {
  const options = streams.map(s => ({ ...streamAudio(s), stream: s }));
  const match = preferredTrack(options, choice, anime)?.stream;
  return match && match !== streams[0] ? [match, ...streams.filter(s => s !== match)] : streams;
}

export type NativeAudioTrackItemLike = { enabled: boolean };
export type NativeAudioTrackListLike = {
  length: number;
  [index: number]: NativeAudioTrackItemLike | undefined;
};
export type PendingAudioSwitch = { targetIndex: number; untilMs: number };
export type AppliedAudioPref = { stream: unknown; pref: string };

export const NATIVE_AUDIO_SWITCH_GUARD_MS = 1000;

export function selectNativeAudioTrack(
  tracks: NativeAudioTrackListLike | null | undefined,
  targetIndex: number
): boolean {
  if (!tracks || targetIndex < 0 || targetIndex >= tracks.length) return false;
  const target = tracks[targetIndex];
  if (!target) return false;
  // Enable target first so WebKit/AVPlayer never enters a 0-enabled-tracks state.
  if (!target.enabled) {
    target.enabled = true;
  }
  for (let i = 0; i < tracks.length; i++) {
    if (i === targetIndex) continue;
    const tr = tracks[i];
    if (tr && tr.enabled) {
      tr.enabled = false;
    }
  }
  return true;
}

export function resolveActiveNativeAudioIndex(
  tracks: NativeAudioTrackListLike | null | undefined,
  guard?: PendingAudioSwitch | null,
  now = Date.now()
): number | null {
  if (!tracks || tracks.length === 0) return null;
  let enabledIdx = -1;
  for (let i = 0; i < tracks.length; i++) {
    if (tracks[i]?.enabled) {
      enabledIdx = i;
    }
  }
  if (guard && now < guard.untilMs) {
    return enabledIdx === guard.targetIndex ? enabledIdx : null;
  }
  return enabledIdx >= 0 ? enabledIdx : null;
}

export function shouldAutoApplyAudioPreference(
  activeStream: unknown,
  manualStream: unknown,
  audioTrackCount: number,
  pref: string,
  lastApplied: AppliedAudioPref | null
): boolean {
  if (!activeStream || manualStream === activeStream || audioTrackCount < 2) {
    return false;
  }
  return !(lastApplied && lastApplied.stream === activeStream && lastApplied.pref === pref);
}
