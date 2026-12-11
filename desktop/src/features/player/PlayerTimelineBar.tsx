import { useCallback, useEffect, useRef, useState } from "react";

export interface PlayerTimelineBarProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  durationMs: number;
  externalPositionMs?: number;
  useExternalPosition: boolean;
  hudVisible: boolean;
  onSeek: (targetMs: number) => void;
  onInteract?: () => void;
  formatTime: (ms: number) => string;
  compact?: boolean;
}

export function PlayerTimelineBar({
  videoRef,
  durationMs,
  externalPositionMs = 0,
  useExternalPosition,
  hudVisible,
  onSeek,
  onInteract,
  formatTime,
  compact = false,
}: PlayerTimelineBarProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const hudVisibleRef = useRef(hudVisible);
  const isScrubbingRef = useRef(false);

  const [positionMs, setPositionMs] = useState(0);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);

  hudVisibleRef.current = hudVisible;
  isScrubbingRef.current = isScrubbing;

  // Attach timeupdate/seeked listeners when driven by HTMLVideoElement
  useEffect(() => {
    if (useExternalPosition) return;
    const video = videoRef.current;
    if (!video) return;

    const handleTimeSync = () => {
      if (!hudVisibleRef.current && !isScrubbingRef.current) return;
      const ms = Math.max(0, Math.round(video.currentTime * 1000));
      setPositionMs(ms);
    };

    if (hudVisibleRef.current) {
      handleTimeSync();
    }

    video.addEventListener("timeupdate", handleTimeSync);
    video.addEventListener("seeked", handleTimeSync);

    return () => {
      video.removeEventListener("timeupdate", handleTimeSync);
      video.removeEventListener("seeked", handleTimeSync);
    };
  }, [useExternalPosition, videoRef]);

  // Immediately sync video position when HUD becomes visible
  useEffect(() => {
    if (!hudVisible || useExternalPosition) return;
    const video = videoRef.current;
    if (!video) return;
    setPositionMs(Math.max(0, Math.round(video.currentTime * 1000)));
  }, [hudVisible, useExternalPosition, videoRef]);

  const maxMs = Math.max(durationMs, 1);

  const computeTargetMs = useCallback(
    (clientX: number): number => {
      const track = trackRef.current;
      if (!track) return 0;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.round(ratio * maxMs);
    },
    [maxMs]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const targetMs = computeTargetMs(e.clientX);
      isScrubbingRef.current = true;
      setIsScrubbing(true);
      setScrubMs(targetMs);
      onInteract?.();
    },
    [computeTargetMs, onInteract]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isScrubbingRef.current) return;
      const targetMs = computeTargetMs(e.clientX);
      setScrubMs(targetMs);
      onInteract?.();
    },
    [computeTargetMs, onInteract]
  );

  const commitScrub = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, shouldSeek: boolean) => {
      if (!isScrubbingRef.current) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const targetMs = computeTargetMs(e.clientX);
      isScrubbingRef.current = false;
      setIsScrubbing(false);
      setScrubMs(null);
      if (shouldSeek) {
        setPositionMs(targetMs);
        onSeek(targetMs);
      }
    },
    [computeTargetMs, onSeek]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const stepMs = 5000;
      const currentMs = useExternalPosition ? externalPositionMs : positionMs;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const next = Math.min(maxMs, currentMs + stepMs);
        setPositionMs(next);
        onSeek(next);
        onInteract?.();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const next = Math.max(0, currentMs - stepMs);
        setPositionMs(next);
        onSeek(next);
        onInteract?.();
      }
    },
    [
      externalPositionMs,
      maxMs,
      onInteract,
      onSeek,
      positionMs,
      useExternalPosition,
    ]
  );

  const basePositionMs = useExternalPosition ? externalPositionMs : positionMs;
  const displayMs = Math.min(
    maxMs,
    Math.max(0, scrubMs !== null ? scrubMs : basePositionMs)
  );
  const pct = Math.min(100, Math.max(0, (displayMs / maxMs) * 100));

  return (
    <div className={`flex items-center ${compact ? "gap-2" : "gap-3"}`}>
      <span
        className={`text-right font-mono text-xs tabular-nums text-slate-200 ${
          compact ? "w-10" : "w-12"
        }`}
      >
        {formatTime(displayMs)}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Playback position"
        aria-valuemin={0}
        aria-valuemax={maxMs}
        aria-valuenow={displayMs}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => commitScrub(e, true)}
        onPointerCancel={(e) => commitScrub(e, false)}
        onKeyDown={handleKeyDown}
        className={`group relative flex flex-1 cursor-pointer touch-none items-center select-none focus:outline-none ${
          compact ? "h-5" : "h-6"
        }`}
      >
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
          <div
            className="h-full rounded-full bg-[var(--accent-ice)]"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div
          className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent-ice)] shadow-[0_0_10px_rgba(56,189,248,0.85)] ring-2 ring-white transition-transform ${
            isScrubbing
              ? "h-4 w-4 scale-110"
              : "h-3.5 w-3.5 group-hover:scale-110"
          }`}
          style={{ left: `${pct}%` }}
        />
      </div>

      <span
        className={`font-mono text-xs tabular-nums text-slate-200 ${
          compact ? "w-10" : "w-12"
        }`}
      >
        {formatTime(durationMs)}
      </span>
    </div>
  );
}
