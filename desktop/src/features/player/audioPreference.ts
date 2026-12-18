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
