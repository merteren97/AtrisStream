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
  const isScrubbingRef = useRef(false);
  const reconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [positionMs, setPositionMs] = useState(0);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const clearReconcileTimer = useCallback(() => {
    if (reconcileTimerRef.current !== null) {
      clearTimeout(reconcileTimerRef.current);
      reconcileTimerRef.current = null;
    }
  }, []);

  isScrubbingRef.current = isScrubbing;

  const hasValidDuration = Number.isFinite(durationMs) && durationMs > 0;
  const safeExternalPositionMs = Number.isFinite(externalPositionMs)
    ? Math.max(0, externalPositionMs)
    : 0;

  const readVideoPositionMs = useCallback((video: HTMLVideoElement): number => {
    const rawTime = video.currentTime;
    return Number.isFinite(rawTime) ? Math.max(0, Math.round(rawTime * 1000)) : 0;
  }, []);

  // Attach timeupdate/seeked/canplay/metadata listeners when driven by HTMLVideoElement
  useEffect(() => {
    if (useExternalPosition || !hudVisible) return;
    const video = videoRef.current;
    if (!video) return;

    const handleTimeSync = () => {
      if (isScrubbingRef.current) return;
      clearReconcileTimer();
      setPositionMs(readVideoPositionMs(video));
    };

    handleTimeSync();

    video.addEventListener("timeupdate", handleTimeSync);
    video.addEventListener("seeked", handleTimeSync);
    video.addEventListener("canplay", handleTimeSync);
    video.addEventListener("loadedmetadata", handleTimeSync);
    video.addEventListener("durationchange", handleTimeSync);

    return () => {
      clearReconcileTimer();
      video.removeEventListener("timeupdate", handleTimeSync);
      video.removeEventListener("seeked", handleTimeSync);
      video.removeEventListener("canplay", handleTimeSync);
      video.removeEventListener("loadedmetadata", handleTimeSync);
      video.removeEventListener("durationchange", handleTimeSync);
    };
  }, [clearReconcileTimer, hudVisible, readVideoPositionMs, useExternalPosition, videoRef]);

  // Cancel active scrub if HUD hides or duration becomes invalid
  useEffect(() => {
    if ((!hudVisible || !hasValidDuration) && (isScrubbingRef.current || scrubMs !== null)) {
      isScrubbingRef.current = false;
      setIsScrubbing(false);
      setScrubMs(null);
    }
  }, [hasValidDuration, hudVisible, scrubMs]);

  // Immediately sync video position when HUD becomes visible or duration arrives late
  useEffect(() => {
    if (!hudVisible || useExternalPosition || isScrubbingRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    setPositionMs(readVideoPositionMs(video));
  }, [durationMs, hasValidDuration, hudVisible, readVideoPositionMs, useExternalPosition, videoRef]);

  const computeTargetMs = useCallback(
    (clientX: number): number => {
      if (!hasValidDuration) return 0;
      const track = trackRef.current;
      if (!track) return 0;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.round(ratio * durationMs);
    },
    [durationMs, hasValidDuration]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!hasValidDuration) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const targetMs = computeTargetMs(e.clientX);
      isScrubbingRef.current = true;
      setIsScrubbing(true);
      setScrubMs(targetMs);
      onInteract?.();
    },
    [computeTargetMs, hasValidDuration, onInteract]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!hasValidDuration || !isScrubbingRef.current) return;
      const targetMs = computeTargetMs(e.clientX);
      setScrubMs(targetMs);
      onInteract?.();
    },
    [computeTargetMs, hasValidDuration, onInteract]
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
      clearReconcileTimer();
      if (shouldSeek && hasValidDuration) {
        setPositionMs(targetMs);
        onSeek(targetMs);
        if (!useExternalPosition) {
          reconcileTimerRef.current = setTimeout(() => {
            reconcileTimerRef.current = null;
            const video = videoRef.current;
            if (!video || isScrubbingRef.current || video.seeking) return;
            setPositionMs(readVideoPositionMs(video));
          }, 600);
        }
      } else if (!useExternalPosition && videoRef.current) {
        setPositionMs(readVideoPositionMs(videoRef.current));
      }
    },
    [
      clearReconcileTimer,
      computeTargetMs,
      hasValidDuration,
      onSeek,
      readVideoPositionMs,
      useExternalPosition,
      videoRef,
    ]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!hasValidDuration) return;
      const stepMs = 5000;
      const currentMs = useExternalPosition ? safeExternalPositionMs : positionMs;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        const next = Math.min(durationMs, currentMs + stepMs);
        setPositionMs(next);
        onSeek(next);
        onInteract?.();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        const next = Math.max(0, currentMs - stepMs);
        setPositionMs(next);
        onSeek(next);
        onInteract?.();
      }
    },
    [
      durationMs,
      hasValidDuration,
      onInteract,
      onSeek,
      positionMs,
      safeExternalPositionMs,
      useExternalPosition,
    ]
  );

  const basePositionMs = useExternalPosition ? safeExternalPositionMs : positionMs;
  const displayMs = hasValidDuration
    ? Math.min(durationMs, Math.max(0, scrubMs !== null ? scrubMs : basePositionMs))
    : basePositionMs;
  const pct = hasValidDuration
    ? Math.min(100, Math.max(0, (displayMs / durationMs) * 100))
    : 0;

  return (
    <div className={`flex items-center ${compact ? "gap-2" : "gap-3"}`}>
      <span
        className={`text-right font-mono text-xs tabular-nums text-slate-200 ${
          compact ? "min-w-10" : "min-w-12"
        }`}
      >
        {formatTime(displayMs)}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={hasValidDuration ? 0 : undefined}
        aria-label="Playback position"
        aria-disabled={!hasValidDuration}
        aria-valuemin={0}
        aria-valuemax={hasValidDuration ? durationMs : 0}
        aria-valuenow={hasValidDuration ? displayMs : 0}
        aria-valuetext={formatTime(displayMs)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => commitScrub(e, true)}
        onPointerCancel={(e) => commitScrub(e, false)}
        onKeyDown={handleKeyDown}
        className={`group relative mx-1 flex flex-1 touch-none items-center select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-ice)] ${
          hasValidDuration ? "cursor-pointer" : "cursor-default"
        } ${compact ? "h-5" : "h-6"}`}
      >
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
          <div
            className="h-full rounded-full bg-[var(--accent-ice)]"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div
          className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent-ice)] shadow-[0_0_10px_rgba(56,189,248,0.85)] ring-2 ring-white transition-transform ${
            !hasValidDuration
              ? "hidden"
              : isScrubbing
                ? "h-4 w-4 scale-110"
                : "h-3.5 w-3.5 group-hover:scale-110"
          }`}
          style={{ left: `${pct}%` }}
        />
      </div>

      <span
        className={`font-mono text-xs tabular-nums text-slate-200 ${
          compact ? "min-w-10" : "min-w-12"
        }`}
      >
        {hasValidDuration ? formatTime(durationMs) : "--:--"}
      </span>
    </div>
  );
}
