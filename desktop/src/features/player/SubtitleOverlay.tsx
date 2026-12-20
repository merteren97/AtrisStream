import { useEffect, useMemo, useRef, useState } from "react";

export interface SubtitleAppearanceConfig {
  fontSizeSp: number;
  textColorArgb: number;
  backgroundColorArgb: number;
  edgeType: string | number;
  verticalOffsetPct?: number;
}

export interface SubtitleOverlayProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  vttUrl: string | null;
  vttText?: string | null;
  subDelaySecs: number;
  appearance: SubtitleAppearanceConfig;
  hudVisible: boolean;
  isMobile: boolean;
  activeNativeTrackIndex?: number | null;
  allowNativeTextTracks?: boolean;
  preserveFallbackTrackRef?: React.RefObject<HTMLTrackElement | null>;
  onFetchError?: (message: string | null) => void;
}

interface ParsedCue {
  start: number;
  end: number;
  text: string;
  /** Prefix maximum of `end` up to this index, enabling exact O(log N + K) lookup. */
  maxEndPrefix: number;
}

function parseVttTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 2) {
    const minutes = Number(parts[0]);
    const seconds = Number(parts[1]);
    if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
      return minutes * 60 + seconds;
    }
    return NaN;
  }
  if (parts.length === 3) {
    const hours = Number(parts[0]);
    const minutes = Number(parts[1]);
    const seconds = Number(parts[2]);
    if (
      Number.isFinite(hours) &&
      Number.isFinite(minutes) &&
      Number.isFinite(seconds)
    ) {
      return hours * 3600 + minutes * 60 + seconds;
    }
    return NaN;
  }
  if (parts.length === 4) {
    const hours = Number(parts[0]);
    const minutes = Number(parts[1]);
    const seconds = Number(parts[2]);
    const millis = Number(parts[3]);
    if (
      Number.isFinite(hours) &&
      Number.isFinite(minutes) &&
      Number.isFinite(seconds) &&
      Number.isFinite(millis)
    ) {
      return hours * 3600 + minutes * 60 + seconds + millis / 1000;
    }
    return NaN;
  }
  return NaN;
}

function sanitizeCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

export function parseWebVtt(vttText: string): ParsedCue[] {
  const normalized = vttText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  const lines = normalized.split("\n");
  const rawCues: Array<{ start: number; end: number; text: string }> = [];

  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // Skip WEBVTT header, NOTE comments, STYLE, and REGION blocks, stopping if a timing line appears
    if (
      trimmed.startsWith("WEBVTT") ||
      trimmed.startsWith("NOTE") ||
      trimmed.startsWith("STYLE") ||
      trimmed.startsWith("REGION")
    ) {
      i++;
      while (i < lines.length) {
        const nextTrimmed = lines[i].trim();
        if (!nextTrimmed || nextTrimmed.includes("-->")) {
          break;
        }
        i++;
      }
      continue;
    }

    if (!trimmed.includes("-->")) {
      // Cue identifier or SRT numeric index line; advance to next line
      i++;
      continue;
    }

    const arrowIdx = trimmed.indexOf("-->");
    const startRaw = trimmed.slice(0, arrowIdx).trim();
    // Strip optional cue settings after the end timestamp (e.g. "align:center position:50%")
    const endPart = trimmed.slice(arrowIdx + 3).trim();
    const endRaw = endPart.split(/\s+/)[0] ?? "";

    const start = parseVttTimestamp(startRaw);
    const end = parseVttTimestamp(endRaw);
    i++;

    const cueTextLines: string[] = [];
    while (i < lines.length) {
      const nextTrimmed = lines[i].trim();
      if (!nextTrimmed || nextTrimmed.includes("-->")) {
        break;
      }
      // Handle SRT-style numeric index immediately preceding a timing line without a blank separator
      if (
        /^\d+$/.test(nextTrimmed) &&
        i + 1 < lines.length &&
        lines[i + 1].includes("-->")
      ) {
        break;
      }
      const cleaned = sanitizeCueText(nextTrimmed);
      if (cleaned.length > 0) {
        cueTextLines.push(cleaned);
      }
      i++;
    }

    if (
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      end > start &&
      cueTextLines.length > 0
    ) {
      rawCues.push({
        start,
        end,
        text: cueTextLines.join("\n"),
      });
    }
  }

  rawCues.sort((a, b) => a.start - b.start || a.end - b.end);

  let runningMaxEnd = -Infinity;
  return rawCues.map((cue) => {
    if (cue.end > runningMaxEnd) {
      runningMaxEnd = cue.end;
    }
    return {
      start: cue.start,
      end: cue.end,
      text: cue.text,
      maxEndPrefix: runningMaxEnd,
    };
  });
}

function findActiveCueLines(cues: ParsedCue[], timeSec: number): string[] {
  if (cues.length === 0 || !Number.isFinite(timeSec)) return [];

  // Binary search for the first cue with cue.start > timeSec
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= timeSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const active: string[] = [];
  for (let i = lo - 1; i >= 0; i--) {
    if (cues[i].maxEndPrefix < timeSec) {
      break;
    }
    if (cues[i].end >= timeSec) {
      active.push(cues[i].text);
    }
  }

  if (active.length > 1) {
    active.reverse();
  }
  return active;
}

function argbToRgba(argb: number): string {
  const unsigned = argb >>> 0;
  const a = ((unsigned >>> 24) & 0xff) / 255;
  const r = (unsigned >>> 16) & 0xff;
  const g = (unsigned >>> 8) & 0xff;
  const b = unsigned & 0xff;
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

function getEdgeTextShadow(edgeType: string | number): string {
  const normalized =
    typeof edgeType === "number"
      ? edgeType === 2
        ? "OUTLINE"
        : edgeType === 1
          ? "DROP_SHADOW"
          : "NONE"
      : edgeType.toUpperCase();

  switch (normalized) {
    case "OUTLINE":
      return [
        "-1.5px -1.5px 0 #000",
        "1.5px -1.5px 0 #000",
        "-1.5px 1.5px 0 #000",
        "1.5px 1.5px 0 #000",
        "0 1.5px 2px rgba(0, 0, 0, 0.85)",
      ].join(", ");
    case "DROP_SHADOW":
      return "0 2px 4px rgba(0, 0, 0, 0.92), 0 0 2px rgba(0, 0, 0, 0.75)";
    case "NONE":
    default:
      return "none";
  }
}

export function SubtitleOverlay({
  videoRef,
  vttUrl,
  vttText = null,
  subDelaySecs,
  appearance,
  hudVisible,
  isMobile,
  activeNativeTrackIndex = null,
  allowNativeTextTracks = false,
  preserveFallbackTrackRef,
  onFetchError,
}: SubtitleOverlayProps) {
  const [cues, setCues] = useState<ParsedCue[]>([]);
  const [activeLines, setActiveLines] = useState<string[]>([]);
  const lastJoinedRef = useRef<string>("");
  const cuesRef = useRef<ParsedCue[]>([]);
  const subDelayRef = useRef<number>(subDelaySecs);
  const onFetchErrorRef = useRef(onFetchError);

  cuesRef.current = cues;
  subDelayRef.current = subDelaySecs;
  onFetchErrorRef.current = onFetchError;

  // Parse direct vttText (IPC-first) or fetch & parse WebVTT when vttUrl changes
  useEffect(() => {
    if (vttText) {
      const parsed = parseWebVtt(vttText);
      if (parsed.length === 0) {
        setCues([]);
        lastJoinedRef.current = "";
        setActiveLines([]);
        onFetchErrorRef.current?.("Subtitle file contains no playable cues");
      } else {
        setCues(parsed);
        onFetchErrorRef.current?.(null);
      }
      return;
    }

    if (!vttUrl) {
      setCues([]);
      lastJoinedRef.current = "";
      setActiveLines([]);
      onFetchErrorRef.current?.(null);
      return;
    }

    const abortController = new AbortController();
    let active = true;
    onFetchErrorRef.current?.(null);

    const loadSubtitle = async () => {
      const maxAttempts = 3;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const res = await fetch(vttUrl, { signal: abortController.signal });
          if (!res.ok) {
            throw new Error(`Subtitle fetch failed (${res.status})`);
          }
          const text = await res.text();
          if (!active) return;
          const parsed = parseWebVtt(text);
          if (parsed.length === 0) {
            throw new Error("Subtitle file contains no playable cues");
          }
          setCues(parsed);
          onFetchErrorRef.current?.(null);
          return;
        } catch (err: unknown) {
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (!active) return;
          if (attempt < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
            if (!active || abortController.signal.aborted) return;
          } else {
            console.warn("[SubtitleOverlay] Failed to fetch subtitle:", vttUrl, err);
            setCues([]);
            lastJoinedRef.current = "";
            setActiveLines([]);
            onFetchErrorRef.current?.(
              err instanceof Error ? err.message : "Subtitle fetch failed"
            );
          }
        }
      }
    };

    void loadSubtitle();

    return () => {
      active = false;
      abortController.abort();
    };
  }, [vttText, vttUrl]);

  // Disable unused native video.textTracks (preserving active embedded track or iOS fallback <track>) and attach playback listeners
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const disableNativeTracks = () => {
      if (allowNativeTextTracks) return;
      const webkitVideo = video as HTMLVideoElement & {
        webkitDisplayingFullscreen?: boolean;
      };
      if (webkitVideo.webkitDisplayingFullscreen) return;

      const fallbackTrack = preserveFallbackTrackRef?.current?.track;
      const tracks = video.textTracks;
      if (!tracks) return;
      for (let i = 0; i < tracks.length; i++) {
        if (activeNativeTrackIndex != null && i === activeNativeTrackIndex) {
          continue;
        }
        if (fallbackTrack && tracks[i] === fallbackTrack) {
          if (tracks[i].mode !== "disabled") {
            tracks[i].mode = "disabled";
          }
          continue;
        }
        if (tracks[i].mode !== "disabled") {
          tracks[i].mode = "disabled";
        }
      }
    };

    const syncCues = () => {
      if ((video as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }).webkitDisplayingFullscreen) return;
      const currentCues = cuesRef.current;
      if (currentCues.length === 0) {
        if (lastJoinedRef.current !== "") {
          lastJoinedRef.current = "";
          setActiveLines([]);
        }
        return;
      }
      const t = video.currentTime - subDelayRef.current;
      const nextLines = findActiveCueLines(currentCues, t);
      const nextJoined = nextLines.join("\n");
      if (nextJoined !== lastJoinedRef.current) {
        lastJoinedRef.current = nextJoined;
        setActiveLines(nextLines);
      }
    };

    disableNativeTracks();
    syncCues();

    video.addEventListener("loadedmetadata", disableNativeTracks);
    video.addEventListener("loadeddata", syncCues);
    video.addEventListener("durationchange", syncCues);
    video.addEventListener("playing", syncCues);
    if (vttText || vttUrl) video.addEventListener("timeupdate", syncCues);
    video.addEventListener("webkitendfullscreen", syncCues);
    video.addEventListener("seeked", syncCues);

    const textTracks = video.textTracks;
    const hasAddTrack =
      textTracks && typeof textTracks.addEventListener === "function";
    if (hasAddTrack) {
      textTracks.addEventListener("addtrack", disableNativeTracks);
    }

    return () => {
      video.removeEventListener("loadedmetadata", disableNativeTracks);
      video.removeEventListener("loadeddata", syncCues);
      video.removeEventListener("durationchange", syncCues);
      video.removeEventListener("playing", syncCues);
      video.removeEventListener("timeupdate", syncCues);
      video.removeEventListener("webkitendfullscreen", syncCues);
      video.removeEventListener("seeked", syncCues);
      if (hasAddTrack) {
        textTracks.removeEventListener("addtrack", disableNativeTracks);
      }
    };
  }, [
    videoRef,
    vttText,
    vttUrl,
    activeNativeTrackIndex,
    allowNativeTextTracks,
    preserveFallbackTrackRef,
  ]);

  // Recompute immediately when parsed cues or subDelaySecs change
  useEffect(() => {
    const video = videoRef.current;
    if (!video || cues.length === 0) {
      if (lastJoinedRef.current !== "") {
        lastJoinedRef.current = "";
        setActiveLines([]);
      }
      return;
    }
    const t = video.currentTime - subDelaySecs;
    const nextLines = findActiveCueLines(cues, t);
    const nextJoined = nextLines.join("\n");
    if (nextJoined !== lastJoinedRef.current) {
      lastJoinedRef.current = nextJoined;
      setActiveLines(nextLines);
    }
  }, [cues, subDelaySecs, videoRef]);

  const cueTextStyle = useMemo<React.CSSProperties>(() => {
    const fontSizePx = Math.max(12, appearance.fontSizeSp);
    return {
      fontSize: `${fontSizePx}px`,
      lineHeight: 1.35,
      color: argbToRgba(appearance.textColorArgb),
      backgroundColor: argbToRgba(appearance.backgroundColorArgb),
      textShadow: getEdgeTextShadow(appearance.edgeType),
    };
  }, [
    appearance.fontSizeSp,
    appearance.textColorArgb,
    appearance.backgroundColorArgb,
    appearance.edgeType,
  ]);

  if ((!vttText && !vttUrl) || activeLines.length === 0) {
    return null;
  }

  const clampedOffsetPct = Math.max(
    0,
    Math.min(35, appearance.verticalOffsetPct ?? 8)
  );

  return (
    <div
      data-hud-visible={hudVisible ? "true" : "false"}
      className="absolute inset-x-0 pointer-events-none z-20 flex justify-center px-4"
      style={{
        bottom: `calc(${clampedOffsetPct}% + var(--safe-bottom, env(safe-area-inset-bottom, 0px)))`,
      }}
    >
      <div
        className={`rounded-md text-center font-medium whitespace-pre-line select-none ${
          isMobile ? "max-w-[92%] px-2.5 py-1" : "max-w-[80%] px-3.5 py-1.5"
        }`}
        style={cueTextStyle}
      >
        {activeLines.join("\n")}
      </div>
    </div>
  );
}
