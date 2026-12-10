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
  subDelaySecs: number;
  appearance: SubtitleAppearanceConfig;
  hudVisible: boolean;
  isMobile: boolean;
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
  return NaN;
}

function sanitizeCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

function parseWebVtt(vttText: string): ParsedCue[] {
  const normalized = vttText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  const blocks = normalized.split(/\n{2,}/);
  const rawCues: Array<{ start: number; end: number; text: string }> = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i].trim();
    if (!block) continue;

    // Ignore WEBVTT header, NOTE comments, STYLE, and REGION blocks
    if (
      block.startsWith("WEBVTT") ||
      block.startsWith("NOTE") ||
      block.startsWith("STYLE") ||
      block.startsWith("REGION")
    ) {
      continue;
    }

    const lines = block.split("\n");
    let timingLineIdx = -1;
    for (let j = 0; j < lines.length; j++) {
      if (lines[j].includes("-->")) {
        timingLineIdx = j;
        break;
      }
    }
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx];
    const arrowIdx = timingLine.indexOf("-->");
    const startRaw = timingLine.slice(0, arrowIdx).trim();
    // Strip optional cue settings after the end timestamp (e.g. "align:center position:50%")
    const endPart = timingLine.slice(arrowIdx + 3).trim();
    const endRaw = endPart.split(/\s+/)[0] ?? "";

    const start = parseVttTimestamp(startRaw);
    const end = parseVttTimestamp(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      continue;
    }

    const textLines = lines
      .slice(timingLineIdx + 1)
      .map(sanitizeCueText)
      .filter((line) => line.length > 0);

    if (textLines.length === 0) continue;

    rawCues.push({
      start,
      end,
      text: textLines.join("\n"),
    });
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
  subDelaySecs,
  appearance,
  hudVisible,
  isMobile,
}: SubtitleOverlayProps) {
  const [cues, setCues] = useState<ParsedCue[]>([]);
  const [activeLines, setActiveLines] = useState<string[]>([]);
  const lastJoinedRef = useRef<string>("");
  const cuesRef = useRef<ParsedCue[]>([]);
  const subDelayRef = useRef<number>(subDelaySecs);

  cuesRef.current = cues;
  subDelayRef.current = subDelaySecs;

  // Fetch & parse WebVTT when vttUrl changes
  useEffect(() => {
    if (!vttUrl) {
      setCues([]);
      lastJoinedRef.current = "";
      setActiveLines([]);
      return;
    }

    const abortController = new AbortController();
    let active = true;

    fetch(vttUrl, { signal: abortController.signal })
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Subtitle fetch failed (${res.status})`);
        }
        return res.text();
      })
      .then((text) => {
        if (!active) return;
        const parsed = parseWebVtt(text);
        setCues(parsed);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!active) return;
        setCues([]);
        lastJoinedRef.current = "";
        setActiveLines([]);
      });

    return () => {
      active = false;
      abortController.abort();
    };
  }, [vttUrl]);

  // Disable native video.textTracks and attach timeupdate/seeked listeners
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const disableNativeTracks = () => {
      const tracks = video.textTracks;
      if (!tracks) return;
      for (let i = 0; i < tracks.length; i++) {
        if (tracks[i].mode !== "disabled") {
          tracks[i].mode = "disabled";
        }
      }
    };

    const syncCues = () => {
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
    video.addEventListener("timeupdate", syncCues);
    video.addEventListener("seeked", syncCues);

    const textTracks = video.textTracks;
    const hasAddTrack =
      textTracks && typeof textTracks.addEventListener === "function";
    if (hasAddTrack) {
      textTracks.addEventListener("addtrack", disableNativeTracks);
    }

    return () => {
      video.removeEventListener("loadedmetadata", disableNativeTracks);
      video.removeEventListener("timeupdate", syncCues);
      video.removeEventListener("seeked", syncCues);
      if (hasAddTrack) {
        textTracks.removeEventListener("addtrack", disableNativeTracks);
      }
    };
  }, [videoRef, vttUrl]);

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

  if (!vttUrl || activeLines.length === 0) {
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
        bottom: `calc(${clampedOffsetPct}% + env(safe-area-inset-bottom, 0px))`,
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
