/// <reference types="vite/client" />
import { createVideoSeek } from "../../../../shared/videoSeek";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Hls from "hls.js";
import {
  Check,
  ChevronLeft,
  Gauge,
  Headphones,
  Loader2,
  Lock,
  LockOpen,
  Maximize,
  Maximize2,
  Minimize,
  Minimize2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Server,
  SkipForward,
  Subtitles,
  Sun,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { usePreferences } from "../../hooks/usePreferences";
import { setOrientationMode } from "../../lib/orientation";
import {
  isIOSRuntime,
  isMobileOS,
  useIsMobileLayout,
} from "../../lib/platform";
import {
  SUBTITLE_LANGUAGE_OPTIONS,
  matchesSubtitleLang,
  normalizeSubtitleLang,
} from "../../lib/subtitleLanguages";
import { api } from "../../lib/tauri";
import { useAppStore } from "../../store/appStore";
import type {
  MpvAudioTrack,
  AppPreferences,
  PlayerSession,
  StreamSource,
  SubtitleFormat,
  SubtitleTrack,
} from "../../types/models";
import { createPositionStore, createProgressWriter, isHlsStream, orderStreams } from "./playbackPolicy";
import { PlayerTimelineBar, type PlayerTimelineBarProps } from "./PlayerTimelineBar";
import { SubtitleOverlay } from "./SubtitleOverlay";

const isTauriEnv = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

interface PlayerOverlayProps {
  session: PlayerSession;
}

interface PlayerSubtitleTrack extends SubtitleTrack {
  id?: string;
  embeddedSource?: "hls" | "native";
  embeddedIndex?: number;
}

interface PlayerAudioTrack {
  id: string;
  label: string;
  lang: string;
  source: "libmpv" | "hls" | "native";
  index: number;
}

interface NativeAudioTrackItem {
  id?: string;
  label?: string;
  language?: string;
  enabled: boolean;
}

interface NativeAudioTrackList {
  length: number;
  [index: number]: NativeAudioTrackItem;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function deriveAnilistId(sourceId: string, mediaId: string): number | null {
  if (mediaId.includes("|")) {
    const parts = mediaId.split("|");
    const candidate = parts[parts.length - 1]?.trim();
    if (candidate && /^\d+$/.test(candidate)) {
      const parsed = Number(candidate);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
  }
  if (
    (sourceId === "reanime" || sourceId === "builtin_reanime") &&
    /^\d+$/.test(mediaId.trim())
  ) {
    const parsed = Number(mediaId.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function detectSubtitleFormat(fileName: string): SubtitleFormat {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".ass") || lower.endsWith(".ssa")) return "ASS";
  if (lower.endsWith(".srt")) return "SRT";
  return "VTT";
}

function scoreSubtitleTrackForAutoSelect(track: PlayerSubtitleTrack): number {
  const combined = `${track.label || ""} ${track.language || ""}`.toLowerCase();
  let score = 0;
  // Prefer full dialogue tracks over signs/songs, episode title, or forced tracks
  if (
    /\b(signs?\s*&?\s*songs?|signs?|songs?|forced|episode\s*name|titles?)\b/.test(
      combined
    )
  ) {
    score -= 100;
  }
  if (/\b(full|dialogue|dialog|complete|main)\b/.test(combined)) {
    score += 30;
  }
  if (/\b(dubtitle|generated|sdh|cc)\b/.test(combined)) {
    score -= 10;
  }
  return score;
}

function findBestAutoSubtitleIndex(
  tracks: PlayerSubtitleTrack[],
  preferredLang: string,
  excludeUrls?: Set<string>
): number {
  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    if (excludeUrls?.has(tr.url)) continue;
    if (!matchesSubtitleLang(tr.language, tr.label, preferredLang)) continue;
    const score = scoreSubtitleTrackForAutoSelect(tr);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function formatSubDelay(secs: number): string {
  if (Math.abs(secs) < 0.05) return "0.0s";
  return `${secs > 0 ? "+" : ""}${secs.toFixed(1)}s`;
}

function Timeline({ store, ...props }: PlayerTimelineBarProps & {
  store: ReturnType<typeof createPositionStore>;
}) {
  const position = useSyncExternalStore(
    props.hudVisible && props.useExternalPosition ? store.subscribe : skipPositionUpdates,
    store.read
  );
  return <PlayerTimelineBar {...props} externalPositionMs={position} />;
}
const skipPositionUpdates = () => () => {};

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function PlayerOverlay({ session }: PlayerOverlayProps) {
  const { prefs, t, savePreferences } = usePreferences();
  const mobileOS = isMobileOS();
  const iosRuntime = isIOSRuntime();
  const isMobileLayout = useIsMobileLayout();
  const queryClient = useQueryClient();
  const closePlayer = useAppStore((s) => s.closePlayer);
  const openPlayer = useAppStore((s) => s.openPlayer);

  const updatePreferences = useCallback(
    (patch: Partial<AppPreferences>) => {
      void savePreferences({
        ...prefs,
        ...patch,
        subtitleAppearance: {
          ...prefs.subtitleAppearance,
          ...(patch.subtitleAppearance ?? {}),
        },
      });
    },
    [prefs, savePreferences]
  );

  const playerContainerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideHudTimerRef = useRef<number | null>(null);
  const tapTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; zone: "left" | "center" | "right" }>({
    time: 0,
    zone: "center",
  });
  const seekFeedbackTimerRef = useRef<number | null>(null);
  const unlockTimerRef = useRef<number | null>(null);
  const resumeOverrideRef = useRef<{ posMs: number; autoPlay: boolean } | null>(
    null
  );

  const [hudVisible, setHudVisible] = useState(true);
  const [drawer, setDrawer] = useState<"servers" | "subtitles" | "audio" | null>(
    null
  );
  const [fallbackDismissed, setFallbackDismissed] = useState(false);
  const [libmpvRuntimeFailed, setLibmpvRuntimeFailed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [unlockHintVisible, setUnlockHintVisible] = useState(false);
  const [seekFeedback, setSeekFeedback] = useState<"back" | "forward" | null>(
    null
  );
  const [videoFit, setVideoFit] = useState<"contain" | "cover">("contain");
  const [brightness, setBrightness] = useState(1);
  const [gestureFeedback, setGestureFeedback] = useState<{
    kind: "brightness" | "volume";
    value: number;
  } | null>(null);
  const [proxyEpoch, setProxyEpoch] = useState(0);
  const [reconnectingProxy, setReconnectingProxy] = useState(false);
  const isFullscreenRef = useRef(isFullscreen);
  isFullscreenRef.current = isFullscreen;

  // Playback state (unified for both engines)
  const [paused, setPaused] = useState(false);
  const [position] = useState(() => createPositionStore(session.resumePositionMs));
  const [durationMs, setDurationMs] = useState(0);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [buffering, setBuffering] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Selected stream, audio & subtitles
  const [selectedStreamIdx, setSelectedStreamIdx] = useState(0);
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | null>(null);
  const [extraSubtitles, setExtraSubtitles] = useState<PlayerSubtitleTrack[]>(
    []
  );
  const [hlsSubTracks, setHlsSubTracks] = useState<PlayerSubtitleTrack[]>([]);
  const [nativeSubTracks, setNativeSubTracks] = useState<PlayerSubtitleTrack[]>(
    []
  );
  const [audioTracks, setAudioTracks] = useState<PlayerAudioTrack[]>([]);
  const [selectedAudioIdx, setSelectedAudioIdx] = useState(0);
  const [activeProxySubUrl, setActiveProxySubUrl] = useState<string | null>(
    null
  );
  const [activeVttText, setActiveVttText] = useState<string | null>(null);
  const [fallbackTrackBlobUrl, setFallbackTrackBlobUrl] = useState<
    string | null
  >(null);
  const [subRetryEpoch, setSubRetryEpoch] = useState(0);
  const [subFetchError, setSubFetchError] = useState<string | null>(null);
  const [fallbackStream, setFallbackStream] = useState<StreamSource | null>(null);
  const [extSubUrl, setExtSubUrl] = useState("");
  const [subDrawerTab, setSubDrawerTab] = useState<"tracks" | "appearance">(
    "tracks"
  );
  const [searchSubLang, setSearchSubLang] = useState<string>(() =>
    prefs.preferredSubtitleLang && prefs.preferredSubtitleLang !== "off"
      ? prefs.preferredSubtitleLang
      : prefs.language || "tr"
  );
  const [searchingSubs, setSearchingSubs] = useState(false);
  const [subSearchNotice, setSubSearchNotice] = useState<string | null>(null);
  const [subDelaySecs, setSubDelaySecs] = useState(0);
  const [mpvReadyEpoch, setMpvReadyEpoch] = useState(0);

  const subFileInputRef = useRef<HTMLInputElement>(null);
  const fallbackTrackRef = useRef<HTMLTrackElement>(null);
  const proxySubCacheRef = useRef<Map<string, string>>(new Map());
  const vttTextCacheRef = useRef<Map<string, string>>(new Map());
  const inlineSubVttRef = useRef<Map<string, string>>(new Map());
  const failedAutoSubUrlsRef = useRef<Set<string>>(new Set());
  const selectedSubUrlRef = useRef<string | null>(null);
  const subRecoveryTriedRef = useRef<string>("");
  const exitingRef = useRef(false);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const gestureFeedbackTimerRef = useRef<number | null>(null);
  const suppressNextTapRef = useRef(false);
  const touchGestureRef = useRef<{
    startX: number;
    startY: number;
    startVal: number;
    zone: "left" | "right";
    moved: boolean;
  } | null>(null);
  const mpvRegisteredSubUrlsRef = useRef<Set<string>>(new Set());
  const mpvLoadedRef = useRef(false);
  const pendingSelectSubIdxRef = useRef<number | null>(null);
  const userSelectedSubRef = useRef(false);
  const subtitleAppearanceRef = useRef(prefs.subtitleAppearance);
  subtitleAppearanceRef.current = prefs.subtitleAppearance;
  const manualOrientationLockUntilRef = useRef(0);
  const orientationSettleTimerRef = useRef<number | null>(null);

  const videoSeek = useRef<ReturnType<typeof createVideoSeek> | null>(null);
  const latestPosRef = useRef(session.resumePositionMs);
  const latestDurRef = useRef(durationMs);
  const writeProgress = useMemo(createProgressWriter, [session]);

  useEffect(() => {
    return () => {
      if (hideHudTimerRef.current !== null) {
        window.clearTimeout(hideHudTimerRef.current);
        hideHudTimerRef.current = null;
      }
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      if (seekFeedbackTimerRef.current !== null) {
        window.clearTimeout(seekFeedbackTimerRef.current);
        seekFeedbackTimerRef.current = null;
      }
      if (unlockTimerRef.current !== null) {
        window.clearTimeout(unlockTimerRef.current);
        unlockTimerRef.current = null;
      }
      if (gestureFeedbackTimerRef.current !== null) {
        window.clearTimeout(gestureFeedbackTimerRef.current);
        gestureFeedbackTimerRef.current = null;
      }
      if (orientationSettleTimerRef.current !== null) {
        window.clearTimeout(orientationSettleTimerRef.current);
        orientationSettleTimerRef.current = null;
      }
    };
  }, []);

  const { data: capabilities } = useQuery({
    queryKey: ["playerCapabilities"],
    queryFn: api.getPlayerCapabilities,
  });

  const useLibmpv =
    prefs.playerEngine === "libmpv" &&
    Boolean(capabilities?.libmpvAvailable) &&
    !libmpvRuntimeFailed;
  const showFallbackBanner =
    prefs.playerEngine === "libmpv" &&
    ((capabilities !== undefined && !capabilities.libmpvAvailable) ||
      libmpvRuntimeFailed) &&
    !fallbackDismissed;

  // Toggle html.mpv-active so WebView2 reveals the underlying native video surface
  useEffect(() => {
    if (useLibmpv) {
      document.documentElement.classList.add("mpv-active");
    } else {
      document.documentElement.classList.remove("mpv-active");
    }
    return () => {
      document.documentElement.classList.remove("mpv-active");
    };
  }, [useLibmpv]);

  // Sync fullscreen state with Tauri window / DOM fullscreen (desktop only)
  useEffect(() => {
    if (mobileOS) return;

    const syncFs = async () => {
      const domFs = document.fullscreenElement != null;
      if (!isTauriEnv()) {
        setIsFullscreen(domFs);
        return;
      }
      try {
        const winFs = await getCurrentWindow().isFullscreen();
        setIsFullscreen(domFs || winFs);
      } catch {
        setIsFullscreen(domFs);
      }
    };

    void syncFs();
    document.addEventListener("fullscreenchange", syncFs);

    let unlistenResize: (() => void) | undefined;
    if (isTauriEnv()) {
      getCurrentWindow()
        .onResized(() => {
          void syncFs();
        })
        .then((fn) => {
          unlistenResize = fn;
        })
        .catch(() => {});
    }

    return () => {
      document.removeEventListener("fullscreenchange", syncFs);
      unlistenResize?.();
    };
  }, [mobileOS]);

  // Mobile orientation lifecycle: allow auto-landscape in player, return to portrait on exit
  useEffect(() => {
    if (!mobileOS) return;
    void setOrientationMode("player_auto");

    const mql = window.matchMedia("(orientation: landscape)");
    const syncOrientation = (ev?: Event) => {
      if (Date.now() < manualOrientationLockUntilRef.current) return;
      const nextLandscape =
        ev instanceof CustomEvent &&
        typeof (ev.detail as { landscape?: unknown } | undefined)?.landscape ===
          "boolean"
          ? Boolean((ev.detail as { landscape: boolean }).landscape)
          : mql.matches;
      setIsFullscreen(nextLandscape);
      if (!(ev instanceof CustomEvent)) {
        // Re-notify native bridge so iOS/Android immediately hides/shows status bar & home indicator on physical rotation
        void setOrientationMode("player_auto");
      }
    };

    syncOrientation();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", syncOrientation);
    } else {
      mql.addListener(syncOrientation);
    }
    window.addEventListener("orientationchange", syncOrientation);
    window.addEventListener("resize", syncOrientation);
    window.addEventListener("atris-orientation-change", syncOrientation);

    return () => {
      if (orientationSettleTimerRef.current) {
        window.clearTimeout(orientationSettleTimerRef.current);
        orientationSettleTimerRef.current = null;
      }
      if (typeof mql.removeEventListener === "function") {
        mql.removeEventListener("change", syncOrientation);
      } else {
        mql.removeListener(syncOrientation);
      }
      window.removeEventListener("orientationchange", syncOrientation);
      window.removeEventListener("resize", syncOrientation);
      window.removeEventListener("atris-orientation-change", syncOrientation);
      void setOrientationMode("portrait");
    };
  }, [mobileOS]);

  // Keep native mpv host viewport aligned with TitleBar (36px windowed, 0px fullscreen)
  useEffect(() => {
    if (!useLibmpv) return;
    void api.mpvSetViewport(isFullscreen ? 0 : 36).catch(() => {});
  }, [useLibmpv, isFullscreen]);

  const {
    data: streamResult,
    isLoading: loadingStreams,
    isFetching: isFetchingStreams,
    error: streamError,
    refetch: refetchStreams,
  } = useQuery({
    queryKey: [
      "streams",
      session.sourceId,
      session.mediaId,
      session.mediaType,
      session.seasonNumber,
      session.episodeNumber,
    ],
    queryFn: () =>
      api.getStreams(
        session.sourceId,
        session.mediaId,
        session.mediaType,
        session.seasonNumber,
        session.episodeNumber
      ),
  });

  const streams = useMemo(() => orderStreams(
    streamResult?.streams ?? [], prefs.preferredQuality,
    iosRuntime && session.sourceId === "builtin_movy_sx" &&
      Boolean(document.createElement("video").canPlayType("application/vnd.apple.mpegurl"))
  ), [streamResult?.streams, prefs.preferredQuality, iosRuntime, session.sourceId]);
  const allSubtitles = useMemo<PlayerSubtitleTrack[]>(
    () => [
      ...(streamResult?.subtitles ?? []),
      ...hlsSubTracks,
      ...nativeSubTracks,
      ...extraSubtitles,
    ],
    [streamResult?.subtitles, hlsSubTracks, nativeSubTracks, extraSubtitles]
  );

  useEffect(() => {
    setSelectedStreamIdx(0);
  }, [streams]);

  // Reset episode-scoped subtitle & audio state on episode/session change
  useEffect(() => {
    userSelectedSubRef.current = false;
    pendingSelectSubIdxRef.current = null;
    selectedSubUrlRef.current = null;
    latestPosRef.current = session.resumePositionMs;
    position.update(session.resumePositionMs);
    setExtraSubtitles([]);
    setHlsSubTracks([]);
    setNativeSubTracks([]);
    setAudioTracks([]);
    setSelectedAudioIdx(0);
    setActiveProxySubUrl(null);
    setActiveVttText(null);
    setFallbackTrackBlobUrl(null);
    vttTextCacheRef.current.clear();
    inlineSubVttRef.current.clear();
    failedAutoSubUrlsRef.current.clear();
    setSubFetchError(null);
    subRecoveryTriedRef.current = "";
    setFallbackStream(null);
    setSelectedSubIdx(null);
    setSubSearchNotice(null);
    setSubDelaySecs(0);
  }, [
    session.sourceId,
    session.mediaId,
    session.seasonNumber,
    session.episodeNumber,
    session.resumePositionMs,
  ]);

  // Auto-select preferred subtitle (unless user explicitly picked or loaded a track)
  useEffect(() => {
    if (userSelectedSubRef.current) return;
    if (allSubtitles.length === 0 || prefs.preferredSubtitleLang === "off") {
      setSelectedSubIdx(null);
      return;
    }
    const idx = findBestAutoSubtitleIndex(
      allSubtitles,
      prefs.preferredSubtitleLang,
      failedAutoSubUrlsRef.current
    );
    if (idx >= 0) setSelectedSubIdx(idx);
  }, [allSubtitles, prefs.preferredSubtitleLang]);

  // Keep user-selected subtitle index pinned to its stable URL if native/HLS tracks arrive late
  useEffect(() => {
    if (
      !userSelectedSubRef.current ||
      selectedSubIdx === null ||
      !selectedSubUrlRef.current
    ) {
      return;
    }
    const current = allSubtitles[selectedSubIdx];
    if (current?.url === selectedSubUrlRef.current) {
      return;
    }
    const resolvedIdx = allSubtitles.findIndex(
      (s) => s.url === selectedSubUrlRef.current
    );
    if (resolvedIdx >= 0 && resolvedIdx !== selectedSubIdx) {
      setSelectedSubIdx(resolvedIdx);
    }
  }, [allSubtitles, selectedSubIdx]);

  const activeStream: StreamSource | undefined = streams[selectedStreamIdx];
  const forceHlsJs = fallbackStream === activeStream;

  // Reset subtitle sync offset & iOS HLS.js fallback flag when active stream changes
  useEffect(() => {
    setSubDelaySecs(0);
    setFallbackStream(null);
  }, [activeStream]);

  useEffect(() => {
    latestDurRef.current = 0;
    setDurationMs(0);
  }, [session, activeStream, useLibmpv, forceHlsJs, proxyEpoch]);

  const persistProgress = useCallback(
    async (isEnded: boolean) => {
      const pos = latestPosRef.current;
      const dur = latestDurRef.current;
      if (session.mediaType === "LIVE" || (!isEnded && pos < 10_000)) return;
      return writeProgress(pos, dur, isEnded, async () => {
        await api.saveWatchProgress(
          {
            mediaId: session.mediaId,
            sourceId: session.sourceId,
            type: session.mediaType,
            title: session.title,
            posterUrl: session.posterUrl,
            seasonNumber: session.seasonNumber,
            episodeNumber: session.episodeNumber,
            positionMs: pos,
            durationMs: dur,
            updatedAt: Date.now(),
            isCompleted: isEnded,
          },
          isEnded
        );
        if (isEnded) {
          queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
          queryClient.invalidateQueries({ queryKey: ["watchlist"] });
          queryClient.invalidateQueries({
            queryKey: ["allProgress", session.sourceId, session.mediaId],
          });
          queryClient.invalidateQueries({
            queryKey: ["latestProgress", session.sourceId, session.mediaId],
          });
        }
      });
    },
    [queryClient, session, writeProgress]
  );

  const saveSeekProgress = useRef(persistProgress);
  saveSeekProgress.current = persistProgress;

  // Periodic 25s progress save
  useEffect(() => {
    if (paused || session.mediaType === "LIVE") return;
    const interval = window.setInterval(() => {
      void persistProgress(false);
    }, 25_000);
    return () => window.clearInterval(interval);
  }, [paused, persistProgress, session.mediaType]);

  // Flush progress when app/tab goes to background
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        if (videoSeek.current?.holding) {
          videoSeek.current.cancelResume();
          setPaused(true);
        }
        void persistProgress(false);
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [persistProgress]);

  const stopWebViewVideo = useCallback(() => {
    videoSeek.current?.dispose();
    videoSeek.current = null;
    const video = videoRef.current;
    if (!video) return;
    try {
      video.pause();
      video.muted = true;
      video.removeAttribute("src");
      video.srcObject = null;
      video.load();
    } catch {
      // ignore teardown errors on detached video elements
    }
  }, []);

  // Ensure iOS AVPlayer / WebView video is torn down on unmount even if exiting before first frame
  useEffect(() => {
    exitingRef.current = false;
    return () => {
      exitingRef.current = true;
      stopWebViewVideo();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [stopWebViewVideo]);

  // Save & stop on exit
  const handleExit = useCallback(async () => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    // Immediately stop media synchronously before any async cleanup so iOS AVPlayer cannot start in background
    stopWebViewVideo();
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (useLibmpv) {
      void api.mpvStop().catch(() => {});
    }
    await persistProgress(false);
    queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
    queryClient.invalidateQueries({ queryKey: ["watchlist"] });
    queryClient.invalidateQueries({
      queryKey: ["allProgress", session.sourceId, session.mediaId],
    });
    queryClient.invalidateQueries({
      queryKey: ["latestProgress", session.sourceId, session.mediaId],
    });
    if (!mobileOS && document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    if (mobileOS) {
      void setOrientationMode("portrait");
    }
    if (!mobileOS && isTauriEnv() && isFullscreenRef.current) {
      await getCurrentWindow().setFullscreen(false).catch(() => {});
    }
    closePlayer();
  }, [
    closePlayer,
    mobileOS,
    persistProgress,
    queryClient,
    session.mediaId,
    session.sourceId,
    stopWebViewVideo,
    useLibmpv,
  ]);

  // Next episode resolution (supports cross-season rollover)
  const nextInSession = useMemo(() => {
    if (!session.episodes?.length || session.episodeNumber == null) return null;
    const idx = session.episodes.findIndex(
      (e) =>
        e.seasonNumber === session.seasonNumber &&
        e.episodeNumber === session.episodeNumber
    );
    if (idx >= 0) {
      return (
        session.episodes.slice(idx + 1).find((e) => e.isReleased !== false) ??
        null
      );
    }
    return null;
  }, [session.episodes, session.seasonNumber, session.episodeNumber]);

  const nextSeasonNumber = useMemo(() => {
    if (!session.seasons?.length || session.seasonNumber == null) return null;
    const current = session.seasonNumber;
    const next = session.seasons
      .filter((s) => s.seasonNumber > current)
      .sort((a, b) => a.seasonNumber - b.seasonNumber)[0];
    return next?.seasonNumber ?? null;
  }, [session.seasons, session.seasonNumber]);

  const nextSeasonObj = useMemo(
    () =>
      nextSeasonNumber != null
        ? session.seasons?.find((s) => s.seasonNumber === nextSeasonNumber)
        : undefined,
    [session.seasons, nextSeasonNumber]
  );

  const { data: fetchedNextSeasonEpisodes = [] } = useQuery({
    queryKey: ["episodes", session.sourceId, session.mediaId, nextSeasonNumber],
    queryFn: () =>
      api.getEpisodes(session.sourceId, session.mediaId, nextSeasonNumber!),
    enabled:
      !nextInSession &&
      nextSeasonNumber != null &&
      (nextSeasonObj?.episodes.length ?? 0) === 0,
  });

  const nextSeasonEpisodes = useMemo(() => {
    if (nextSeasonObj && nextSeasonObj.episodes.length > 0) {
      return nextSeasonObj.episodes;
    }
    return fetchedNextSeasonEpisodes;
  }, [nextSeasonObj, fetchedNextSeasonEpisodes]);

  const nextEpisode = useMemo(() => {
    if (nextInSession) return nextInSession;
    return nextSeasonEpisodes.find((e) => e.isReleased !== false) ?? null;
  }, [nextInSession, nextSeasonEpisodes]);

  const mergedEpisodes = useMemo(() => {
    const base = session.episodes ?? [];
    if (nextSeasonEpisodes.length === 0) return base;
    const seen = new Set(base.map((e) => `${e.seasonNumber}_${e.episodeNumber}`));
    const additions = nextSeasonEpisodes.filter(
      (e) => !seen.has(`${e.seasonNumber}_${e.episodeNumber}`)
    );
    return additions.length > 0 ? [...base, ...additions] : base;
  }, [session.episodes, nextSeasonEpisodes]);

  const handleNextEpisode = useCallback(async () => {
    if (!nextEpisode) return;
    await api
      .markWatchProgressCompleted(
        session.sourceId,
        session.mediaId,
        session.seasonNumber,
        session.episodeNumber
      )
      .catch(() => {});
    queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
    queryClient.invalidateQueries({ queryKey: ["watchlist"] });
    queryClient.invalidateQueries({
      queryKey: ["allProgress", session.sourceId, session.mediaId],
    });
    queryClient.invalidateQueries({
      queryKey: ["latestProgress", session.sourceId, session.mediaId],
    });
    if (useLibmpv) {
      await api.mpvStop().catch(() => {});
    }
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    openPlayer({
      ...session,
      seasonNumber: nextEpisode.seasonNumber,
      episodeNumber: nextEpisode.episodeNumber,
      episodeTitle: nextEpisode.title,
      resumePositionMs: 0,
      episodes: mergedEpisodes,
    });
  }, [mergedEpisodes, nextEpisode, openPlayer, queryClient, session, useLibmpv]);

  const allSubtitlesRef = useRef(allSubtitles);
  allSubtitlesRef.current = allSubtitles;

  const selectedSubTrack =
    selectedSubIdx !== null ? allSubtitles[selectedSubIdx] : undefined;

  // Clear cached subtitle proxy URLs whenever the local proxy restarts
  useEffect(() => {
    proxySubCacheRef.current.clear();
  }, [proxyEpoch]);

  // IPC-first subtitle loading (eliminates iOS WKWebView localhost fetch CORS/ATS/CSP/LiveContainer failures)
  useEffect(() => {
    if (
      useLibmpv ||
      !activeStream ||
      !selectedSubTrack ||
      selectedSubTrack.embeddedSource
    ) {
      setActiveProxySubUrl(null);
      setActiveVttText(null);
      setSubFetchError(null);
      return;
    }

    setSubFetchError(null);
    const subUrl = selectedSubTrack.url;

    // 1. Uploaded local file: already converted via IPC
    if (inlineSubVttRef.current.has(subUrl)) {
      setActiveVttText(inlineSubVttRef.current.get(subUrl) ?? null);
      setActiveProxySubUrl(subUrl);
      return;
    }

    // 2. Tauri runtime: fetch & convert subtitle to WebVTT directly over Tauri IPC
    if (isTauriEnv()) {
      const vttCacheKey = `${subUrl}|${selectedSubTrack.format}`;
      const cachedVtt = vttTextCacheRef.current.get(vttCacheKey);
      if (cachedVtt) {
        setActiveVttText(cachedVtt);
        setActiveProxySubUrl(null);
        return;
      }

      setActiveVttText(null);
      setActiveProxySubUrl(null);
      let cancelled = false;
      (async () => {
        const maxAttempts = 2;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            const vttText = await api.fetchSubtitleVtt(
              subUrl,
              selectedSubTrack.headers,
              selectedSubTrack.format,
              activeStream.headers
            );
            if (cancelled || exitingRef.current) return;
            vttTextCacheRef.current.set(vttCacheKey, vttText);
            setActiveVttText(vttText);
            setActiveProxySubUrl(null);
            setSubFetchError(null);
            return;
          } catch (err) {
            if (cancelled || exitingRef.current) return;
            if (attempt < maxAttempts) {
              await new Promise((resolve) => setTimeout(resolve, 350 * attempt));
              if (cancelled || exitingRef.current) return;
            } else {
              setActiveVttText(null);
              setActiveProxySubUrl(null);
              // When auto-selected track fails (e.g. dead mirror), automatically try next matching-language track
              if (
                !userSelectedSubRef.current &&
                prefs.preferredSubtitleLang &&
                prefs.preferredSubtitleLang !== "off"
              ) {
                failedAutoSubUrlsRef.current.add(subUrl);
                const nextIdx = findBestAutoSubtitleIndex(
                  allSubtitlesRef.current,
                  prefs.preferredSubtitleLang,
                  failedAutoSubUrlsRef.current
                );
                if (nextIdx >= 0 && nextIdx !== selectedSubIdxRef.current) {
                  setSelectedSubIdx(nextIdx);
                  return;
                }
              }
              setSubFetchError(
                err instanceof Error ? err.message : String(err)
              );
            }
          }
        }
      })();

      return () => {
        cancelled = true;
      };
    }

    // 3. Browser/mock mode: proxy URL + fetch() fallback
    setActiveVttText(null);
    const isLocalOrInline =
      subUrl.startsWith("http://127.0.0.1:") ||
      subUrl.startsWith("http://localhost:") ||
      subUrl.startsWith("blob:");
    if (isLocalOrInline) {
      setActiveProxySubUrl(subUrl);
      return;
    }

    const cacheKey = `${proxyEpoch}|${subUrl}|${selectedSubTrack.format}`;
    const cached = proxySubCacheRef.current.get(cacheKey);
    if (cached) {
      setActiveProxySubUrl(cached);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const proxied = await api.registerProxySubtitle(
          subUrl,
          selectedSubTrack.headers,
          selectedSubTrack.format
        );
        if (!cancelled) {
          proxySubCacheRef.current.set(cacheKey, proxied);
          setActiveProxySubUrl(proxied);
        }
      } catch (err) {
        if (!cancelled) {
          setActiveProxySubUrl(null);
          setSubFetchError(String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    useLibmpv,
    activeStream,
    selectedSubTrack,
    proxyEpoch,
    subRetryEpoch,
    prefs.preferredSubtitleLang,
  ]);

  // Same-origin blob: URL for iOS native fullscreen <track> (avoids cross-origin block on <video>)
  useEffect(() => {
    if (!iosRuntime || !activeVttText) {
      setFallbackTrackBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(
      new Blob([activeVttText], { type: "text/vtt;charset=utf-8" })
    );
    setFallbackTrackBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [iosRuntime, activeVttText]);

  const handleSubtitleFetchError = useCallback(
    (message: string | null) => {
      if (!message) {
        setSubFetchError(null);
        return;
      }
      if (!selectedSubTrack || selectedSubTrack.embeddedSource || isTauriEnv()) {
        setSubFetchError(message);
        return;
      }
      const cacheKey = `${proxyEpoch}|${selectedSubTrack.url}|${selectedSubTrack.format}`;
      if (subRecoveryTriedRef.current === cacheKey) {
        setSubFetchError(message);
        return;
      }
      subRecoveryTriedRef.current = cacheKey;
      proxySubCacheRef.current.delete(cacheKey);
      void api
        .proxyEnsureAlive()
        .then((status) => {
          if (status.restarted) {
            const video = videoRef.current;
            resumeOverrideRef.current = {
              posMs: video ? Math.floor(video.currentTime * 1000) : latestPosRef.current,
              autoPlay: video ? !video.paused : !pausedRef.current,
            };
            setProxyEpoch((e) => e + 1);
          } else {
            setSubRetryEpoch((e) => e + 1);
          }
        })
        .catch(() => {
          setSubFetchError(message);
        });
    },
    [proxyEpoch, selectedSubTrack]
  );

  // Engine A: libmpv initialization & event listener
  useEffect(() => {
    if (!useLibmpv || !activeStream) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const initialSubs = [...allSubtitlesRef.current];
    mpvLoadedRef.current = false;
    let lastAudio: MpvAudioTrack[] | undefined;
    mpvRegisteredSubUrlsRef.current = new Set(initialSubs.map((s) => s.url));

    (async () => {
      setBuffering(true);
      setErrorMsg(null);
      try {
        const unlistenFn = await api.onMpvState((st) => {
          if (cancelled || (st.active === false && !st.eofReached && !st.error)) return;
          latestPosRef.current = st.positionMs;
          setPaused(st.paused);
          position.update(st.positionMs);
          latestDurRef.current = st.durationMs;
          setDurationMs(st.durationMs);
          setVolume(st.volume);
          setSpeed(st.speed);
          setBuffering(st.buffering);
          if (st.audioTracks && (lastAudio?.length !== st.audioTracks.length ||
              st.audioTracks.some((track, i) => {
                const prev = lastAudio?.[i];
                return !prev || prev.id !== track.id || prev.title !== track.title ||
                  prev.lang !== track.lang || prev.selected !== track.selected;
              }))) {
            lastAudio = st.audioTracks;
            const tracks: PlayerAudioTrack[] = st.audioTracks.map((tr) => ({
              id: String(tr.id),
              label: tr.title || tr.lang || `Audio ${tr.id}`,
              lang: tr.lang || "und",
              source: "libmpv",
              index: tr.id,
            }));
            setAudioTracks(tracks);
            const selected = st.audioTracks.find((tr) => tr.selected);
            if (selected) {
              setSelectedAudioIdx(selected.id);
            }
          }
          if (st.error) setErrorMsg(st.error);
          if (st.eofReached) {
            void persistProgress(true);
          }
        });
        if (cancelled) {
          unlistenFn();
          return;
        }
        unlisten = unlistenFn;

        const needsLocalProxy = Object.keys(activeStream.headers ?? {}).some((k) =>
          k.toLowerCase().startsWith("x-atris-")
        );
        const mpvStreamUrl = needsLocalProxy
          ? await api.registerProxyStream(
              activeStream.url,
              activeStream.headers,
              activeStream.format
            )
          : activeStream.url;
        if (cancelled || exitingRef.current) return;

        await api.mpvLoad({
          url: mpvStreamUrl,
          headers: needsLocalProxy ? {} : activeStream.headers,
          resumePositionMs: latestPosRef.current,
          subtitles: initialSubs,
          subtitleAppearance: subtitleAppearanceRef.current,
          topInsetLogical: isFullscreenRef.current ? 0 : 36,
        });
        if (cancelled || exitingRef.current) {
          void api.mpvStop().catch(() => {});
          return;
        }
        mpvLoadedRef.current = true;
        setMpvReadyEpoch((e) => e + 1);
      } catch (err) {
        if (!cancelled) {
          console.warn("libmpv load failed, falling back to WebView player:", err);
          setLibmpvRuntimeFailed(true);
          setErrorMsg(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      mpvLoadedRef.current = false;
      mpvRegisteredSubUrlsRef.current.clear();
      unlisten?.();
      api.mpvStop().catch(() => {});
    };
  }, [
    useLibmpv,
    activeStream,
    session.resumePositionMs,
    persistProgress,
    proxyEpoch,
  ]);

  const selectedSubIdxRef = useRef(selectedSubIdx);
  selectedSubIdxRef.current = selectedSubIdx;

  // Sync selectedSubIdx with libmpv once mpvLoad completes
  useEffect(() => {
    if (!useLibmpv || mpvReadyEpoch === 0) return;
    if (pendingSelectSubIdxRef.current !== null) return;
    const idx = selectedSubIdxRef.current;
    void api.mpvSelectSubtitle(idx !== null ? idx + 1 : null).catch(() => {});
  }, [useLibmpv, mpvReadyEpoch]);

  // Live-update libmpv subtitle appearance without restarting playback
  useEffect(() => {
    if (!useLibmpv || !mpvLoadedRef.current) return;
    void api
      .mpvUpdateSubtitleAppearance(prefs.subtitleAppearance)
      .catch(() => {});
  }, [useLibmpv, prefs.subtitleAppearance]);

  // Register newly added extraSubtitles with libmpv without duplicating tracks already passed to mpvLoad
  useEffect(() => {
    if (!useLibmpv || !activeStream || !mpvLoadedRef.current) return;
    const pending = extraSubtitles.filter(
      (sub) => !mpvRegisteredSubUrlsRef.current.has(sub.url)
    );
    if (pending.length === 0) return;

    let cancelled = false;
    (async () => {
      for (const sub of pending) {
        if (cancelled) break;
        if (mpvRegisteredSubUrlsRef.current.has(sub.url)) continue;
        mpvRegisteredSubUrlsRef.current.add(sub.url);
        await api.mpvAddSubtitle(sub.url, sub.headers ?? {}).catch(() => {});
      }
      if (!cancelled && pendingSelectSubIdxRef.current !== null) {
        const targetIdx = pendingSelectSubIdxRef.current;
        pendingSelectSubIdxRef.current = null;
        await api.mpvSelectSubtitle(targetIdx + 1).catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [useLibmpv, activeStream, extraSubtitles, mpvReadyEpoch]);

  // Engine B: WebView HLS.js / Native HLS initialization
  useEffect(() => {
    if (useLibmpv || !activeStream || !videoRef.current || exitingRef.current) {
      return;
    }
    let cancelled = false;
    let cleanupNativeListenersRef: (() => void) | null = null;
    const video = videoRef.current;
    const seeks = createVideoSeek(video, seconds => {
      if (cancelled || exitingRef.current) return;
      latestPosRef.current = Math.round(seconds * 1000);
      setPaused(video.paused);
      void saveSeekProgress.current(false);
    }, iosRuntime);
    videoSeek.current = seeks;
    video.muted = mutedRef.current;
    const override = resumeOverrideRef.current;
    resumeOverrideRef.current = null;
    const targetResumeMs = override ? override.posMs : latestPosRef.current;
    const shouldAutoPlay = override ? override.autoPlay : true;

    setHlsSubTracks([]);
    setNativeSubTracks([]);
    setAudioTracks([]);
    setSelectedAudioIdx(0);

    (async () => {
      setBuffering(true);
      setErrorMsg(null);
      try {
        const proxyUrl = await api.registerProxyStream(
          activeStream.url,
          activeStream.headers,
          activeStream.format
        );
        if (cancelled || exitingRef.current) return;
        setReconnectingProxy(false);

        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }

        const isHls = isHlsStream(activeStream);
        const canPlayNativeHls =
          iosRuntime &&
          !forceHlsJs &&
          Boolean(video.canPlayType("application/vnd.apple.mpegurl"));

        const attemptVideoPlay = () => {
          if (cancelled || exitingRef.current) return;
          const playPromise = video.play();
          if (playPromise && typeof playPromise.catch === "function") {
            playPromise.catch((err: unknown) => {
              if (cancelled || exitingRef.current) return;
              const name = err instanceof DOMException ? err.name : "";
              if (name === "NotAllowedError") {
                setPaused(true);
                setBuffering(false);
                setHudVisible(true);
              }
            });
          }
        };

        const sameSubTracks = (
          a: PlayerSubtitleTrack[],
          b: PlayerSubtitleTrack[]
        ) =>
          a.length === b.length &&
          a.every(
            (t, idx) =>
              t.id === b[idx].id &&
              t.label === b[idx].label &&
              t.language === b[idx].language &&
              t.embeddedIndex === b[idx].embeddedIndex
          );

        const sameAudioTracks = (
          a: PlayerAudioTrack[],
          b: PlayerAudioTrack[]
        ) =>
          a.length === b.length &&
          a.every(
            (t, idx) =>
              t.id === b[idx].id &&
              t.label === b[idx].label &&
              t.lang === b[idx].lang &&
              t.index === b[idx].index
          );

        let onLoadedMetadataSeek: (() => void) | null = null;
        let onDiscoverNativeTracks: (() => void) | null = null;
        const textTracks = video.textTracks;
        const hasTextAddTrack =
          textTracks && typeof textTracks.addEventListener === "function";
        const nativeAudioTracks = (
          video as HTMLVideoElement & { audioTracks?: NativeAudioTrackList }
        ).audioTracks;
        const hasAudioAddTrack =
          nativeAudioTracks &&
          typeof nativeAudioTracks.addEventListener === "function";

        const cleanupNativeListeners = () => {
          if (onLoadedMetadataSeek) {
            video.removeEventListener("loadedmetadata", onLoadedMetadataSeek);
            onLoadedMetadataSeek = null;
          }
          if (onDiscoverNativeTracks) {
            video.removeEventListener("loadedmetadata", onDiscoverNativeTracks);
            if (hasTextAddTrack) {
              textTracks.removeEventListener("addtrack", onDiscoverNativeTracks);
            }
            if (hasAudioAddTrack && nativeAudioTracks?.removeEventListener) {
              nativeAudioTracks.removeEventListener(
                "addtrack",
                onDiscoverNativeTracks
              );
            }
            onDiscoverNativeTracks = null;
          }
        };
        cleanupNativeListenersRef = cleanupNativeListeners;

        if (isHls && !canPlayNativeHls && Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            // Bound retained, already-played segments on mobile without capping quality.
            ...(mobileOS ? { backBufferLength: 60 } : {}),
          });
          hlsRef.current = hls;
          if (import.meta.env.DEV) {
            hls.on(Hls.Events.LEVEL_SWITCHED, (_, { level }) => {
              const current = hls.levels[level];
              console.debug("HLS.js level", current?.videoCodec, current?.height, current?.bitrate);
            });
          }

          const syncHlsTracks = () => {
            if (cancelled) return;
            const subs: PlayerSubtitleTrack[] = (hls.subtitleTracks ?? []).map(
              (tr, idx) => ({
                id: `hls-sub-${idx}`,
                url: `hls-sub://${idx}`,
                language: tr.lang || "und",
                label: tr.name || tr.lang || `Track ${idx + 1}`,
                format: "VTT",
                headers: {},
                isExternal: false,
                embeddedSource: "hls",
                embeddedIndex: idx,
              })
            );
            setHlsSubTracks((prev) =>
              sameSubTracks(prev, subs) ? prev : subs
            );

            const audios: PlayerAudioTrack[] = (hls.audioTracks ?? []).map(
              (tr, idx) => ({
                id: `hls-audio-${idx}`,
                label: tr.name || tr.lang || `Audio ${idx + 1}`,
                lang: tr.lang || "und",
                source: "hls",
                index: idx,
              })
            );
            setAudioTracks((prev) =>
              sameAudioTracks(prev, audios) ? prev : audios
            );
            if (hls.audioTrack >= 0) {
              setSelectedAudioIdx(hls.audioTrack);
            }
          };

          hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, syncHlsTracks);
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, syncHlsTracks);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            syncHlsTracks();
            if (targetResumeMs > 0) {
              video.currentTime = targetResumeMs / 1000;
            }
            if (shouldAutoPlay) {
              attemptVideoPlay();
            }
          });
          let networkRecoveryTries = 0;
          let mediaRecoveryTries = 0;
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data.fatal) {
              if (
                data.type === Hls.ErrorTypes.NETWORK_ERROR &&
                networkRecoveryTries < 2
              ) {
                networkRecoveryTries += 1;
                hls.startLoad();
                return;
              }
              if (
                data.type === Hls.ErrorTypes.MEDIA_ERROR &&
                mediaRecoveryTries < 2
              ) {
                mediaRecoveryTries += 1;
                hls.recoverMediaError();
                return;
              }
              if (streams.length > 1 && selectedStreamIdx < streams.length - 1) {
                setSelectedStreamIdx((idx) => idx + 1);
                setErrorMsg(null);
                setBuffering(true);
                return;
              }
              setBuffering(false);
              setErrorMsg(`HLS Error: ${data.details}`);
            }
          });
          hls.loadSource(proxyUrl);
          hls.attachMedia(video);
        } else {
          const discoverNativeTracks = () => {
            if (cancelled) return;
            const fallbackTrack = fallbackTrackRef.current?.track;
            const domTracks = new Set<TextTrack>();
            video.querySelectorAll("track").forEach((el) => {
              if (el.track) domTracks.add(el.track);
            });
            const discoveredSubs: PlayerSubtitleTrack[] = [];
            if (video.textTracks) {
              for (let i = 0; i < video.textTracks.length; i++) {
                const tr = video.textTracks[i];
                if ((fallbackTrack && tr === fallbackTrack) || domTracks.has(tr)) {
                  continue;
                }
                if (tr.kind === "subtitles" || tr.kind === "captions") {
                  discoveredSubs.push({
                    id: `native-sub-${i}`,
                    url: `native-sub://${i}`,
                    language: tr.language || "und",
                    label: tr.label || tr.language || `Track ${i + 1}`,
                    format: "VTT",
                    headers: {},
                    isExternal: false,
                    embeddedSource: "native",
                    embeddedIndex: i,
                  });
                }
              }
            }
            setNativeSubTracks((prev) =>
              sameSubTracks(prev, discoveredSubs) ? prev : discoveredSubs
            );

            if (nativeAudioTracks && nativeAudioTracks.length > 0) {
              const discoveredAudio: PlayerAudioTrack[] = [];
              let activeIdx = 0;
              for (let i = 0; i < nativeAudioTracks.length; i++) {
                const tr = nativeAudioTracks[i];
                if (tr.enabled) activeIdx = i;
                discoveredAudio.push({
                  id: tr.id || `native-audio-${i}`,
                  label: tr.label || tr.language || `Audio ${i + 1}`,
                  lang: tr.language || "und",
                  source: "native",
                  index: i,
                });
              }
              setAudioTracks((prev) =>
                sameAudioTracks(prev, discoveredAudio) ? prev : discoveredAudio
              );
              setSelectedAudioIdx(activeIdx);
            }
          };

          onDiscoverNativeTracks = discoverNativeTracks;
          video.addEventListener("loadedmetadata", discoverNativeTracks);
          if (hasTextAddTrack) {
            textTracks.addEventListener("addtrack", discoverNativeTracks);
          }
          if (hasAudioAddTrack && nativeAudioTracks?.addEventListener) {
            nativeAudioTracks.addEventListener("addtrack", discoverNativeTracks);
          }

          const applySeekAndPlay = () => {
            if (cancelled || exitingRef.current) return;
            discoverNativeTracks();
            if (targetResumeMs > 0) {
              try {
                video.currentTime = targetResumeMs / 1000;
              } catch {
                // ignore if stream is non-seekable live
              }
            }
            if (shouldAutoPlay) {
              attemptVideoPlay();
            }
          };

          if (targetResumeMs > 0) {
            onLoadedMetadataSeek = () => {
              onLoadedMetadataSeek = null;
              applySeekAndPlay();
            };
            video.addEventListener("loadedmetadata", onLoadedMetadataSeek, {
              once: true,
            });
          }

          video.src = proxyUrl;

          if (targetResumeMs <= 0) {
            if (shouldAutoPlay) {
              attemptVideoPlay();
            }
          } else if (video.readyState >= 1) {
            if (onLoadedMetadataSeek) {
              video.removeEventListener("loadedmetadata", onLoadedMetadataSeek);
              onLoadedMetadataSeek = null;
            }
            applySeekAndPlay();
          }
        }
      } catch (err) {
        setReconnectingProxy(false);
        if (!cancelled) setErrorMsg(String(err));
      }
    })();

    return () => {
      cancelled = true;
      seeks.dispose();
      videoSeek.current = null;
      cleanupNativeListenersRef?.();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      try {
        video.pause();
        video.muted = true;
        video.removeAttribute("src");
        video.srcObject = null;
        video.load();
      } catch {
        // ignore teardown errors
      }
    };
  }, [
    useLibmpv,
    activeStream,
    session.resumePositionMs,
    proxyEpoch,
    iosRuntime,
    mobileOS,
    forceHlsJs,
    streams.length,
    selectedStreamIdx,
  ]);

  // Sync embedded HLS / native textTracks with selectedSubIdx
  useEffect(() => {
    if (useLibmpv) return;
    const hls = hlsRef.current;
    if (hls) {
      if (
        selectedSubTrack?.embeddedSource === "hls" &&
        selectedSubTrack.embeddedIndex != null
      ) {
        hls.subtitleTrack = selectedSubTrack.embeddedIndex;
        hls.subtitleDisplay = true;
      } else {
        hls.subtitleTrack = -1;
        hls.subtitleDisplay = false;
      }
    }

    const video = videoRef.current;
    if (!video || !video.textTracks) return;
    const webkitVideo = video as HTMLVideoElement & {
      webkitDisplayingFullscreen?: boolean;
    };
    if (webkitVideo.webkitDisplayingFullscreen) return;

    const fallbackTrack = fallbackTrackRef.current?.track;
    for (let i = 0; i < video.textTracks.length; i++) {
      const tr = video.textTracks[i];
      if (fallbackTrack && tr === fallbackTrack) {
        tr.mode = "hidden";
        continue;
      }
      if (
        selectedSubTrack?.embeddedSource === "native" &&
        selectedSubTrack.embeddedIndex === i
      ) {
        tr.mode = "showing";
      } else if (selectedSubTrack?.embeddedSource !== "hls") {
        tr.mode = "disabled";
      }
    }
  }, [
    useLibmpv,
    selectedSubTrack,
    hlsSubTracks,
    nativeSubTracks,
    activeProxySubUrl,
  ]);

  // iOS native fullscreen fallback: show external <track> during webkitbeginfullscreen, hide on webkitendfullscreen
  useEffect(() => {
    if (!iosRuntime || useLibmpv) return;
    const video = videoRef.current;
    if (!video) return;

    const onBeginFullscreen = () => {
      if (fallbackTrackRef.current?.track) {
        fallbackTrackRef.current.track.mode = fallbackTrackRef.current.src
          ? "showing"
          : "disabled";
      }
    };
    const onEndFullscreen = () => {
      if (fallbackTrackRef.current?.track) {
        fallbackTrackRef.current.track.mode = "hidden";
      }
    };

    video.addEventListener("webkitbeginfullscreen", onBeginFullscreen);
    video.addEventListener("webkitendfullscreen", onEndFullscreen);
    return () => {
      video.removeEventListener("webkitbeginfullscreen", onBeginFullscreen);
      video.removeEventListener("webkitendfullscreen", onEndFullscreen);
    };
  }, [iosRuntime, useLibmpv, activeStream]);

  const adjustSubDelay = useCallback(
    (nextDelay: number) => {
      const rounded = Math.round(nextDelay * 10) / 10;
      setSubDelaySecs(rounded);
      if (useLibmpv) {
        api.mpvSetSubDelay(rounded).catch(() => {});
      }
    },
    [useLibmpv]
  );

  // Mobile foreground resume: ensure local proxy is alive and re-register stream if restarted
  useEffect(() => {
    if (!mobileOS || useLibmpv || !activeStream) return;
    let disposed = false;
    const onVisibilityChange = async () => {
      if (document.visibilityState !== "visible") return;
      const video = videoRef.current;
      const savedPosMs = video
        ? Math.floor(video.currentTime * 1000)
        : latestPosRef.current;
      const wasPaused = video ? video.paused : paused;
      try {
        const status = await api.proxyEnsureAlive();
        if (!disposed && status.restarted) {
          setReconnectingProxy(true);
          resumeOverrideRef.current = {
            posMs: savedPosMs,
            autoPlay: !wasPaused,
          };
          setProxyEpoch((e) => e + 1);
        }
      } catch {
        // ignore transient foreground check errors
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [mobileOS, useLibmpv, activeStream, paused]);

  // Unified control actions
  const togglePlay = useCallback(() => {
    if (useLibmpv) {
      const nextPaused = !paused;
      api.mpvSetPaused(nextPaused).catch(() => {});
      setPaused(nextPaused);
      if (nextPaused) {
        void persistProgress(false);
      }
    } else if (videoRef.current) {
      if (videoSeek.current?.holding) {
        videoSeek.current.cancelResume();
        setPaused(true);
      } else if (videoRef.current.paused) {
        videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.pause();
      }
    }
  }, [paused, persistProgress, useLibmpv]);

  const syncDuration = useCallback(() => {
    const seconds = videoRef.current?.duration;
    if (seconds && Number.isFinite(seconds) && seconds > 0) {
      latestDurRef.current = Math.floor(seconds * 1000);
      setDurationMs(latestDurRef.current);
    }
  }, []);

  const seekTo = useCallback(
    (ms: number, relative = false) => {
      if (!useLibmpv) {
        videoSeek.current?.seek(ms / 1000, relative);
        return;
      }
      const target = relative ? latestPosRef.current + ms : ms;
      const clamped = Math.max(0, Math.min(durationMs || target, target));
      latestPosRef.current = clamped;
      position.update(clamped);
      api.mpvSeek(clamped).catch(() => {});
      void persistProgress(false);
    },
    [durationMs, persistProgress, useLibmpv]
  );

  const changeVolume = useCallback(
    (vol: number) => {
      const clamped = Math.max(0, Math.min(100, vol));
      setVolume(clamped);
      setMuted(clamped === 0);
      if (useLibmpv) {
        api.mpvSetVolume(clamped).catch(() => {});
      } else if (videoRef.current) {
        videoRef.current.volume = clamped / 100;
        videoRef.current.muted = clamped === 0;
      }
    },
    [useLibmpv]
  );

  const toggleMute = useCallback(() => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (useLibmpv) {
      api.mpvSetVolume(nextMuted ? 0 : volume || 100).catch(() => {});
    } else if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
  }, [muted, useLibmpv, volume]);

  const changeSpeed = useCallback(
    (nextSpeed: number) => {
      setSpeed(nextSpeed);
      if (useLibmpv) {
        api.mpvSetSpeed(nextSpeed).catch(() => {});
      } else if (videoRef.current) {
        videoRef.current.playbackRate = nextSpeed;
      }
    },
    [useLibmpv]
  );

  const selectAudioTrack = useCallback((track: PlayerAudioTrack) => {
    setSelectedAudioIdx(track.index);
    if (track.source === "libmpv") {
      void api.mpvSelectAudio(track.index).catch(() => {});
      return;
    }
    if (track.source === "hls" && hlsRef.current) {
      hlsRef.current.audioTrack = track.index;
      return;
    }
    const video = videoRef.current as
      | (HTMLVideoElement & { audioTracks?: NativeAudioTrackList })
      | null;
    if (video?.audioTracks) {
      for (let i = 0; i < video.audioTracks.length; i++) {
        video.audioTracks[i].enabled = i === track.index;
      }
    }
  }, []);

  // 22-second buffering timeout watchdog
  useEffect(() => {
    if (!buffering || paused || errorMsg || loadingStreams || !activeStream) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (streams.length > 1 && selectedStreamIdx < streams.length - 1) {
        setSelectedStreamIdx((idx) => idx + 1);
        setErrorMsg(null);
        setBuffering(true);
      } else {
        setBuffering(false);
        setErrorMsg(t.common.error);
      }
    }, 22_000);
    return () => window.clearTimeout(timer);
  }, [
    buffering,
    paused,
    errorMsg,
    loadingStreams,
    activeStream,
    streams.length,
    selectedStreamIdx,
    t.common.error,
  ]);

  const toggleFullscreen = useCallback(async () => {
    if (mobileOS) {
      if (orientationSettleTimerRef.current) {
        window.clearTimeout(orientationSettleTimerRef.current);
        orientationSettleTimerRef.current = null;
      }
      if (!isFullscreenRef.current) {
        manualOrientationLockUntilRef.current = Date.now() + 1500;
        setIsFullscreen(true);
        void setOrientationMode("landscape");
        orientationSettleTimerRef.current = window.setTimeout(() => {
          orientationSettleTimerRef.current = null;
          void setOrientationMode("player_auto");
        }, 1500);
      } else {
        manualOrientationLockUntilRef.current = Date.now() + 1200;
        setIsFullscreen(false);
        void setOrientationMode("portrait");
        orientationSettleTimerRef.current = window.setTimeout(() => {
          orientationSettleTimerRef.current = null;
          void setOrientationMode("player_auto");
        }, 800);
      }
      return;
    }

    if (isTauriEnv()) {
      try {
        const win = getCurrentWindow();
        const next = !(await win.isFullscreen());
        await win.setFullscreen(next);
        setIsFullscreen(next);
        return;
      } catch {
        // fall through to DOM fullscreen
      }
    }
    const targetEl = playerContainerRef.current ?? document.documentElement;
    if (!document.fullscreenElement) {
      await targetEl.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  }, [mobileOS]);

  // Hardware back button handler from App.tsx
  useEffect(() => {
    const onPlayerBack = () => {
      if (isLocked) {
        setUnlockHintVisible(true);
        return;
      }
      if (drawer) {
        setDrawer(null);
        return;
      }
      if (mobileOS && isFullscreenRef.current) {
        void toggleFullscreen();
        return;
      }
      void handleExit();
    };
    window.addEventListener("atris-player-back", onPlayerBack);
    return () => window.removeEventListener("atris-player-back", onPlayerBack);
  }, [drawer, handleExit, isLocked, mobileOS, toggleFullscreen]);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const drawerRef = useRef(drawer);
  drawerRef.current = drawer;
  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;
  const seekToRef = useRef(seekTo);
  seekToRef.current = seekTo;
  const toggleFullscreenRef = useRef(toggleFullscreen);
  toggleFullscreenRef.current = toggleFullscreen;
  const toggleMuteRef = useRef(toggleMute);
  toggleMuteRef.current = toggleMute;
  const changeVolumeRef = useRef(changeVolume);
  changeVolumeRef.current = changeVolume;
  const handleExitRef = useRef(handleExit);
  handleExitRef.current = handleExit;

  // Wire navigator.mediaSession metadata and playback controls
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    const episodeLabel =
      session.seasonNumber != null && session.episodeNumber != null
        ? `S${session.seasonNumber} E${session.episodeNumber}${
            session.episodeTitle ? ` · ${session.episodeTitle}` : ""
          }`
        : session.episodeTitle ?? undefined;

    try {
      ms.metadata = new MediaMetadata({
        title: session.title,
        artist: episodeLabel,
        artwork: session.posterUrl ? [{ src: session.posterUrl }] : [],
      });
    } catch {
      // ignore MediaMetadata errors
    }

    const safeSetHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // ignore unsupported action
      }
    };

    safeSetHandler("play", () => {
      if (pausedRef.current) togglePlayRef.current();
    });
    safeSetHandler("pause", () => {
      if (!pausedRef.current) togglePlayRef.current();
    });
    safeSetHandler("seekbackward", (details) => {
      const offsetMs = (details.seekOffset ?? 10) * 1000;
      seekToRef.current(-offsetMs, true);
    });
    safeSetHandler("seekforward", (details) => {
      const offsetMs = (details.seekOffset ?? 10) * 1000;
      seekToRef.current(offsetMs, true);
    });
    safeSetHandler("seekto", (details) => {
      if (details.seekTime != null) {
        seekToRef.current(details.seekTime * 1000);
      }
    });

    return () => {
      safeSetHandler("play", null);
      safeSetHandler("pause", null);
      safeSetHandler("seekbackward", null);
      safeSetHandler("seekforward", null);
      safeSetHandler("seekto", null);
    };
  }, [
    session.episodeNumber,
    session.episodeTitle,
    session.posterUrl,
    session.seasonNumber,
    session.title,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        (e.target instanceof HTMLElement &&
          (e.target.isContentEditable || e.target.closest("input, textarea, select, .xterm, [role=slider]")))
      ) {
        return;
      }
      switch (e.key) {
        case " ":
          e.preventDefault();
          togglePlayRef.current();
          break;
        case "f":
        case "F":
          e.preventDefault();
          void toggleFullscreenRef.current();
          break;
        case "m":
        case "M":
          e.preventDefault();
          toggleMuteRef.current();
          break;
        case "ArrowLeft":
          e.preventDefault();
          seekToRef.current(-10_000, true);
          break;
        case "ArrowRight":
          e.preventDefault();
          seekToRef.current(10_000, true);
          break;
        case "ArrowUp":
          e.preventDefault();
          changeVolumeRef.current(volumeRef.current + 10);
          break;
        case "ArrowDown":
          e.preventDefault();
          changeVolumeRef.current(volumeRef.current - 10);
          break;
        case "Escape":
          e.preventDefault();
          if (drawerRef.current) {
            setDrawer(null);
          } else {
            void handleExitRef.current();
          }
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Auto-hide HUD on idle
  const bumpHud = useCallback(() => {
    setHudVisible(true);
    if (hideHudTimerRef.current) {
      window.clearTimeout(hideHudTimerRef.current);
    }
    hideHudTimerRef.current = window.setTimeout(() => {
      if (!paused && !drawer) setHudVisible(false);
    }, 3000);
  }, [drawer, paused]);

  const showUnlockHint = useCallback(() => {
    setUnlockHintVisible(true);
    if (unlockTimerRef.current) {
      window.clearTimeout(unlockTimerRef.current);
    }
    unlockTimerRef.current = window.setTimeout(() => {
      setUnlockHintVisible(false);
    }, 2500);
  }, []);

  const triggerSeekFeedback = useCallback((dir: "back" | "forward") => {
    setSeekFeedback(dir);
    if (seekFeedbackTimerRef.current) {
      window.clearTimeout(seekFeedbackTimerRef.current);
    }
    seekFeedbackTimerRef.current = window.setTimeout(() => {
      setSeekFeedback(null);
    }, 700);
  }, []);

  const handleMobileStageTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (isLocked || drawer || e.touches.length !== 1) {
        touchGestureRef.current = null;
        return;
      }
      const touch = e.touches[0];
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = rect.width > 0 ? (touch.clientX - rect.left) / rect.width : 0.5;
      const zone: "left" | "right" = ratio < 0.5 ? "left" : "right";
      touchGestureRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startVal: zone === "left" ? brightness : volume,
        zone,
        moved: false,
      };
    },
    [brightness, drawer, isLocked, volume]
  );

  const handleMobileStageTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = touchGestureRef.current;
      if (!state || isLocked || drawer || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - state.startX;
      const dy = state.startY - touch.clientY;
      if (!state.moved) {
        if (Math.abs(dy) < 14 || Math.abs(dy) <= Math.abs(dx) * 1.2) {
          return;
        }
        state.moved = true;
        suppressNextTapRef.current = true;
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const span = Math.max(160, rect.height * 0.65);
      const delta = dy / span;

      if (gestureFeedbackTimerRef.current) {
        window.clearTimeout(gestureFeedbackTimerRef.current);
        gestureFeedbackTimerRef.current = null;
      }

      if (state.zone === "left") {
        const nextBrightness = Math.max(0.2, Math.min(1, state.startVal + delta));
        setBrightness(nextBrightness);
        setGestureFeedback({
          kind: "brightness",
          value: Math.round(nextBrightness * 100),
        });
      } else {
        const nextVol = Math.round(
          Math.max(0, Math.min(100, state.startVal + delta * 100))
        );
        changeVolume(nextVol);
        setGestureFeedback({
          kind: "volume",
          value: nextVol,
        });
      }
    },
    [changeVolume, drawer, isLocked]
  );

  const handleMobileStageTouchEnd = useCallback(() => {
    const state = touchGestureRef.current;
    touchGestureRef.current = null;
    if (state?.moved) {
      if (gestureFeedbackTimerRef.current) {
        window.clearTimeout(gestureFeedbackTimerRef.current);
      }
      gestureFeedbackTimerRef.current = window.setTimeout(() => {
        setGestureFeedback(null);
      }, 800);
    }
  }, []);

  const handleMobileStageTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (suppressNextTapRef.current) {
        suppressNextTapRef.current = false;
        return;
      }
      if (isLocked) {
        showUnlockHint();
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      const zone: "left" | "center" | "right" =
        ratio < 0.35 ? "left" : ratio > 0.65 ? "right" : "center";

      const now = Date.now();
      const prev = lastTapRef.current;
      if (now - prev.time < 280 && prev.zone === zone && zone !== "center") {
        if (tapTimerRef.current) {
          window.clearTimeout(tapTimerRef.current);
          tapTimerRef.current = null;
        }
        lastTapRef.current = { time: 0, zone: "center" };
        if (zone === "left") {
          seekTo(-10_000, true);
          triggerSeekFeedback("back");
        } else {
          seekTo(10_000, true);
          triggerSeekFeedback("forward");
        }
        return;
      }

      lastTapRef.current = { time: now, zone };
      if (tapTimerRef.current) {
        window.clearTimeout(tapTimerRef.current);
      }
      tapTimerRef.current = window.setTimeout(() => {
        setHudVisible((prevVisible) => {
          const next = !prevVisible;
          if (next) {
            if (hideHudTimerRef.current) {
              window.clearTimeout(hideHudTimerRef.current);
            }
            hideHudTimerRef.current = window.setTimeout(() => {
              if (!paused && !drawer) setHudVisible(false);
            }, 3000);
          }
          return next;
        });
      }, 220);
    },
    [drawer, isLocked, paused, seekTo, showUnlockHint, triggerSeekFeedback]
  );

  const activeVttUrl =
    !useLibmpv && selectedSubIdx !== null && !selectedSubTrack?.embeddedSource
      ? activeProxySubUrl
      : null;

  const fallbackTrackUrl = fallbackTrackBlobUrl ?? activeVttUrl;

  const handleAddExternalSub = async () => {
    const url = extSubUrl.trim();
    if (!url) return;
    const prevAll = allSubtitlesRef.current;
    const existingIdx = prevAll.findIndex((s) => s.url === url);
    let targetIdx = existingIdx;
    if (existingIdx < 0) {
      const format = detectSubtitleFormat(url);
      const track: SubtitleTrack = {
        url,
        language: "ext",
        label: "External",
        format,
        headers: {},
        isExternal: true,
      };
      targetIdx = prevAll.length;
      setExtraSubtitles((prev) =>
        prev.some((s) => s.url === url) ? prev : [...prev, track]
      );
    }
    userSelectedSubRef.current = true;
    selectedSubUrlRef.current = url;
    setSelectedSubIdx(targetIdx);
    if (useLibmpv) {
      pendingSelectSubIdxRef.current = targetIdx;
    }
    setExtSubUrl("");
  };

  const handleSearchSubtitles = async (langCode: string) => {
    if (searchingSubs) return;
    setSearchingSubs(true);
    setSubSearchNotice(null);
    try {
      const anilistId = deriveAnilistId(session.sourceId, session.mediaId);
      const results = await api.searchExternalSubtitles({
        title: session.title,
        mediaType: session.mediaType,
        season: session.seasonNumber ?? null,
        episode: session.episodeNumber ?? null,
        anilistId,
        lang: langCode === "all" ? null : langCode,
      });

      if (results.length === 0) {
        setSubSearchNotice(t.player.noSubtitlesFound);
        return;
      }

      const prevAll = allSubtitlesRef.current;
      const existingUrls = new Set(prevAll.map((s) => s.url));
      const uniqueNew = results.filter((s) => !existingUrls.has(s.url));
      const nextAll = [...prevAll, ...uniqueNew];

      if (uniqueNew.length > 0) {
        setExtraSubtitles((prev) => {
          const prevSet = new Set(prev.map((s) => s.url));
          const additions = uniqueNew.filter((s) => !prevSet.has(s.url));
          return additions.length > 0 ? [...prev, ...additions] : prev;
        });
      }

      const currentSelected =
        selectedSubIdx !== null ? prevAll[selectedSubIdx] : null;
      const hasSelectedMatch = Boolean(
        currentSelected &&
          (langCode === "all" ||
            matchesSubtitleLang(
              currentSelected.language,
              currentSelected.label,
              langCode
            ))
      );

      if (!hasSelectedMatch) {
        const firstMatch =
          (langCode !== "all"
            ? results.find((s) =>
                matchesSubtitleLang(s.language, s.label, langCode)
              )
            : undefined) ?? results[0];
        const targetIdx = nextAll.findIndex((s) => s.url === firstMatch.url);
        if (targetIdx >= 0) {
          userSelectedSubRef.current = true;
          selectedSubUrlRef.current = firstMatch.url;
          setSelectedSubIdx(targetIdx);
          if (useLibmpv) {
            if (uniqueNew.some((s) => s.url === firstMatch.url)) {
              pendingSelectSubIdxRef.current = targetIdx;
            } else {
              await api.mpvSelectSubtitle(targetIdx + 1).catch(() => {});
            }
          }
        }
      }
    } catch (err) {
      setSubSearchNotice(String(err));
    } finally {
      setSearchingSubs(false);
    }
  };

  const handleSubtitleFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const format = detectSubtitleFormat(file.name);
      const [convertedVtt, proxyUrl] = await Promise.all([
        api.convertInlineSubtitleVtt(text, format),
        api.registerInlineSubtitle(text, format),
      ]);
      inlineSubVttRef.current.set(proxyUrl, convertedVtt);
      const uploadLang =
        searchSubLang !== "all"
          ? searchSubLang
          : prefs.preferredSubtitleLang !== "off"
            ? prefs.preferredSubtitleLang
            : prefs.language;
      const track: SubtitleTrack = {
        url: proxyUrl,
        language: uploadLang,
        label: file.name,
        format,
        headers: {},
        isExternal: true,
      };
      const targetIdx = allSubtitlesRef.current.length;
      setExtraSubtitles((prev) => [...prev, track]);
      userSelectedSubRef.current = true;
      selectedSubUrlRef.current = proxyUrl;
      setSelectedSubIdx(targetIdx);
      setSubSearchNotice(null);
      if (useLibmpv) {
        pendingSelectSubIdxRef.current = targetIdx;
      }
    } catch (err) {
      setSubSearchNotice(String(err));
    }
  };

  return (
    <div
      ref={playerContainerRef}
      onMouseMove={isMobileLayout ? undefined : bumpHud}
      className={`fixed inset-x-0 bottom-0 z-50 flex flex-col justify-between ${
        isFullscreen || mobileOS ? "top-0" : "top-9"
      } ${useLibmpv && !loadingStreams && !errorMsg && mpvReadyEpoch > 0 ? "bg-transparent" : "bg-[#08090C]"}`}
    >
      {/* Interactive transparent stage for embedded libmpv */}
      {useLibmpv && (
        <div
          onClick={isMobileLayout ? handleMobileStageTap : togglePlay}
          onDoubleClick={
            isMobileLayout ? undefined : () => void toggleFullscreen()
          }
          className="absolute inset-0 z-0"
        />
      )}

      {/* WebView <video> element */}
      {!useLibmpv && (
        <video
          ref={videoRef}
          playsInline
          {...({
            "webkit-playsinline": "true",
            "x-webkit-airplay": "allow",
          } as Record<string, string>)}
          onClick={isMobileLayout ? undefined : togglePlay}
          onDoubleClick={
            isMobileLayout ? undefined : () => void toggleFullscreen()
          }
          onPlay={() => setPaused(false)}
          onPause={() => {
            if (videoSeek.current?.holding || !videoRef.current?.paused) return;
            setPaused(true);
            void persistProgress(false);
          }}
          onWaiting={() => setBuffering(true)}
          onPlaying={({ currentTarget: video }) => {
            setBuffering(false);
            if (import.meta.env.DEV) console.debug("Playback",
              hlsRef.current ? "HLS.js" : "native", video.videoWidth, video.videoHeight);
          }}
          onCanPlay={() => setBuffering(false)}
          onTimeUpdate={() => {
            if (videoRef.current && videoRef.current.readyState >= 1 &&
                !videoSeek.current?.pending && !videoRef.current.seeking) {
              latestPosRef.current = Math.floor(
                videoRef.current.currentTime * 1000
              );
            }
          }}
          onLoadedMetadata={syncDuration}
          onDurationChange={syncDuration}
          onEnded={() => {
            void persistProgress(true);
          }}
          onError={() => {
            const mediaErr = videoRef.current?.error;
            if (!mediaErr) {
              return;
            }
            if (iosRuntime && !forceHlsJs && !hlsRef.current && activeStream &&
                isHlsStream(activeStream) && Hls.isSupported()) {
              if (import.meta.env.DEV) console.debug("Native HLS fallback", mediaErr?.code);
              setFallbackStream(activeStream);
              setErrorMsg(null);
              setBuffering(true);
              return;
            }
            if (streams.length > 1 && selectedStreamIdx < streams.length - 1) {
              setSelectedStreamIdx((idx) => idx + 1);
              setErrorMsg(null);
              setBuffering(true);
              return;
            }
            setBuffering(false);
            const codeNames: Record<number, string> = {
              1: "MEDIA_ERR_ABORTED",
              2: "MEDIA_ERR_NETWORK",
              3: "MEDIA_ERR_DECODE",
              4: "MEDIA_ERR_SRC_NOT_SUPPORTED",
            };
            const codeLabel =
              mediaErr?.code && codeNames[mediaErr.code]
                ? codeNames[mediaErr.code]
                : null;
            setErrorMsg(
              mediaErr?.message
                ? `Playback error: ${mediaErr.message}`
                : codeLabel
                  ? `Playback error (${codeLabel})`
                  : t.common.error
            );
          }}
          className={`absolute inset-0 h-full w-full ${
            videoFit === "cover" ? "object-cover" : "object-contain"
          }`}
        >
          {iosRuntime && fallbackTrackUrl && (
            <track
              key={fallbackTrackUrl}
              ref={fallbackTrackRef}
              kind="subtitles"
              src={fallbackTrackUrl}
              label={selectedSubTrack?.label || "Subtitles"}
              srcLang={selectedSubTrack?.language || "en"}
            />
          )}
        </video>
      )}

      {/* Custom WebVTT Subtitle Overlay (WebView mode) */}
      {!useLibmpv && (
        <SubtitleOverlay
          videoRef={videoRef}
          vttText={activeVttText}
          vttUrl={activeVttText ? null : activeVttUrl}
          subDelaySecs={subDelaySecs}
          appearance={prefs.subtitleAppearance}
          hudVisible={hudVisible}
          isMobile={mobileOS}
          activeNativeTrackIndex={
            selectedSubTrack?.embeddedSource === "native"
              ? (selectedSubTrack.embeddedIndex ?? null)
              : null
          }
          allowNativeTextTracks={selectedSubTrack?.embeddedSource === "hls"}
          preserveFallbackTrackRef={fallbackTrackRef}
          onFetchError={handleSubtitleFetchError}
        />
      )}

      {/* Mobile Brightness Dimming Overlay */}
      {isMobileLayout && brightness < 1 && (
        <div
          className="pointer-events-none absolute inset-0 z-[4] bg-black"
          style={{ opacity: Math.max(0, 1 - brightness) }}
        />
      )}

      {/* Mobile Touch Stage Overlay (single-tap HUD toggle, left/right double-tap -10s/+10s, vertical drag brightness/volume, lock hint) */}
      {isMobileLayout && !useLibmpv && (
        <div
          onClick={handleMobileStageTap}
          onTouchStart={handleMobileStageTouchStart}
          onTouchMove={handleMobileStageTouchMove}
          onTouchEnd={handleMobileStageTouchEnd}
          onTouchCancel={handleMobileStageTouchEnd}
          className="absolute inset-0 z-[5]"
        />
      )}

      {/* Brightness / Volume Drag Gesture Pill */}
      {gestureFeedback && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-20 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-2xl bg-black/80 px-4 py-2.5 text-sm font-semibold text-white shadow-lg">
          {gestureFeedback.kind === "brightness" ? (
            <Sun className="h-4 w-4 text-[var(--accent-ice)]" />
          ) : (
            <Volume2 className="h-4 w-4 text-[var(--accent-ice)]" />
          )}
          <span className="tabular-nums">{gestureFeedback.value}%</span>
        </div>
      )}

      {/* Double-tap Seek Feedback Badge */}
      {seekFeedback && (
        <div
          className={`pointer-events-none absolute top-1/2 z-20 flex -translate-y-1/2 items-center gap-1.5 rounded-2xl bg-black/75 px-4 py-2.5 text-sm font-semibold text-white ${
            isMobileLayout ? "" : "backdrop-blur-md"
          } ${
            seekFeedback === "back"
              ? "left-[max(env(safe-area-inset-left),2rem)]"
              : "right-[max(env(safe-area-inset-right),2rem)]"
          }`}
        >
          {seekFeedback === "back" ? (
            <>
              <RotateCcw className="h-4 w-4 text-[var(--accent-ice)]" />
              <span>{t.player.seekBackward10}</span>
            </>
          ) : (
            <>
              <span>{t.player.seekForward10}</span>
              <RotateCw className="h-4 w-4 text-[var(--accent-ice)]" />
            </>
          )}
        </div>
      )}

      {/* Screen Lock Unlock Pill */}
      {isLocked && (
        <div
          className={`absolute left-1/2 top-[calc(1rem+env(safe-area-inset-top))] z-30 -translate-x-1/2 ${
            unlockHintVisible ? "block" : "hidden"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setIsLocked(false);
              setUnlockHintVisible(false);
              bumpHud();
            }}
            className="flex min-h-[44px] items-center gap-2 rounded-full border border-[var(--accent-ice)]/50 bg-[#141923]/95 px-4 py-2 text-xs font-semibold text-[#F8FAFC] shadow-xl"
          >
            <LockOpen className="h-4 w-4 text-[var(--accent-ice)]" />
            <span>{t.player.tapToUnlock}</span>
          </button>
        </div>
      )}

      {/* Non-blocking Subtitle Error Pill */}
      {!useLibmpv && subFetchError && drawer !== "subtitles" && (
        <div className="absolute left-1/2 top-[calc(1rem+env(safe-area-inset-top))] z-20 flex max-w-[90vw] -translate-x-1/2 items-center gap-2 rounded-full border border-rose-500/40 bg-[#141923]/95 px-3.5 py-1.5 text-xs text-rose-200 shadow-lg">
          <Subtitles className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span className="truncate">{subFetchError}</span>
          <button
            type="button"
            onClick={() => setSubFetchError(null)}
            aria-label={t.common.close}
            className="shrink-0 rounded-full p-0.5 text-rose-300 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Fallback Banner (desktop only — never overlap mobile status bar) */}
      {!mobileOS && showFallbackBanner && (
        <div className="relative z-20 mx-auto mt-3 flex items-center gap-3 rounded-xl border border-amber-500/40 bg-[#141923]/95 px-4 py-2 text-xs text-amber-200 shadow-lg">
          <span>{t.player.fallbackBanner}</span>
          <button
            onClick={() => setFallbackDismissed(true)}
            className="rounded p-0.5 hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top HUD */}
      <div
        className={`relative z-10 items-center justify-between bg-gradient-to-b from-black/85 via-black/40 to-transparent pb-4 pl-[max(env(safe-area-inset-left),1rem)] pr-[max(env(safe-area-inset-right),1rem)] pt-[max(env(safe-area-inset-top),0.75rem)] md:px-6 md:py-4 ${
          hudVisible && !isLocked ? "flex" : "hidden"
        }`}
      >
        <div className="flex min-w-0 items-center gap-3 md:gap-4">
          <button
            type="button"
            onClick={() => void handleExit()}
            aria-label={t.player.back}
            title={t.player.back}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/15 text-white transition-all hover:border-[var(--accent-ice)]/45 hover:bg-white/20 active:scale-95 ${
              isMobileLayout ? "bg-black/75" : "bg-white/10 backdrop-blur-sm"
            }`}
          >
            <ChevronLeft className="h-5 w-5" strokeWidth={2.25} />
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-white md:text-base">
              {session.title}
              {session.seasonNumber != null && session.episodeNumber != null
                ? ` · S${session.seasonNumber} E${session.episodeNumber}`
                : ""}
            </h2>
            {session.episodeTitle && (
              <p className="truncate text-xs text-slate-300">
                {session.episodeTitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isMobileLayout && !useLibmpv && (
            <button
              type="button"
              onClick={() => {
                setVideoFit((f) => (f === "contain" ? "cover" : "contain"));
                bumpHud();
              }}
              aria-label={videoFit === "cover" ? "Fit" : "Fill"}
              title={videoFit === "cover" ? "Contain" : "Cover"}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-black/75 px-3 py-2 text-xs font-medium text-white hover:bg-white/20"
            >
              {videoFit === "cover" ? (
                <Minimize className="h-4 w-4 text-[var(--accent-ice)]" />
              ) : (
                <Maximize className="h-4 w-4" />
              )}
            </button>
          )}
          {isMobileLayout && (
            <button
              type="button"
              onClick={() => {
                setDrawer(null);
                setIsLocked(true);
                setHudVisible(false);
                showUnlockHint();
              }}
              title={t.player.lockScreen}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-black/75 px-3 py-2 text-xs font-medium text-white hover:bg-white/20"
            >
              <Lock className="h-4 w-4" />
            </button>
          )}
          <span className="hidden rounded-full border border-[var(--accent-ice)]/40 bg-[var(--accent-ice)]/15 px-3 py-1 text-xs font-semibold text-[var(--accent-ice)] sm:inline-flex">
            {useLibmpv
              ? t.player.engineBadgeLibmpv
              : t.player.engineBadgeWebview}
          </span>
        </div>
      </div>

      {/* Center Loading / Error / Mobile Transport Cluster */}
      {(() => {
        const hasError =
          !isFetchingStreams &&
          Boolean(
            errorMsg || streamError || (!loadingStreams && streams.length === 0)
          );
        const showSpinner =
          (loadingStreams ||
            isFetchingStreams ||
            buffering ||
            reconnectingProxy) &&
          !hasError;
        const showMobileCluster =
          isMobileLayout &&
          hudVisible &&
          !isLocked &&
          !hasError &&
          !loadingStreams;

        return (
          <div className="pointer-events-none relative z-10 flex flex-1 items-center justify-center px-4">
            {showSpinner && (
              <div
                className={`flex flex-col items-center gap-2 rounded-2xl bg-black/75 px-6 py-4 ${
                  isMobileLayout ? "" : "backdrop-blur-md"
                }`}
              >
                <Loader2 className="h-8 w-8 animate-spin text-[var(--accent-ice)]" />
                {(reconnectingProxy || loadingStreams) && (
                  <span className="text-xs text-slate-200">
                    {reconnectingProxy
                      ? t.player.reconnectingProxy
                      : t.player.loadingStream}
                  </span>
                )}
              </div>
            )}

            {hasError && (
              <div
                className={`pointer-events-auto w-full max-w-md rounded-2xl border border-rose-500/40 bg-[#141923]/95 p-6 text-center shadow-2xl ${
                  isMobileLayout ? "" : "backdrop-blur-md"
                }`}
              >
                <p className="text-sm font-medium text-rose-300">
                  {errorMsg ||
                    (streamError ? String(streamError) : t.player.noStreams)}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setFallbackStream(null);
                      setBuffering(true);
                      if (streamError || streams.length === 0) {
                        void refetchStreams();
                      } else {
                        setProxyEpoch((e) => e + 1);
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[var(--accent-ice)] px-4 py-2 text-xs font-semibold text-[#0B0E14] transition hover:bg-[var(--accent-ice)]/90"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>{t.common.retry}</span>
                  </button>
                  {streams.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setDrawer("servers")}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
                    >
                      <Server className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                      <span>{t.player.switchServer}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleExit()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-white/15 hover:text-white"
                  >
                    <span>{t.player.back}</span>
                  </button>
                </div>
              </div>
            )}

            {showMobileCluster && !showSpinner && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="pointer-events-auto flex items-center gap-7"
              >
                <button
                  type="button"
                  aria-label={t.player.seekBackward10}
                  onClick={() => {
                    seekTo(-10_000, true);
                    triggerSeekFeedback("back");
                    bumpHud();
                  }}
                  className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/75 text-white transition active:scale-95"
                >
                  <RotateCcw className="h-5 w-5" />
                </button>

                <button
                  type="button"
                  aria-label={paused ? t.details.play : "Pause"}
                  onClick={() => {
                    togglePlay();
                    bumpHud();
                  }}
                  className="flex h-[60px] w-[60px] items-center justify-center rounded-full border border-[var(--accent-ice)]/50 bg-[var(--accent-ice)] text-[#0B0E14] shadow-[0_0_24px_rgba(56,189,248,0.45)] transition active:scale-95"
                >
                  {paused ? (
                    <Play className="ml-0.5 h-7 w-7 fill-current" />
                  ) : (
                    <Pause className="h-7 w-7 fill-current" />
                  )}
                </button>

                <button
                  type="button"
                  aria-label={t.player.seekForward10}
                  onClick={() => {
                    seekTo(10_000, true);
                    triggerSeekFeedback("forward");
                    bumpHud();
                  }}
                  className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/75 text-white transition active:scale-95"
                >
                  <RotateCw className="h-5 w-5" />
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {/* Drawers (Servers / Subtitles): Mobile Bottom Sheet vs Desktop Side Drawer */}
      {drawer && (
        <>
          {isMobileLayout && (
            <div
              onClick={() => setDrawer(null)}
              className="fixed inset-0 z-20 bg-black/70"
            />
          )}
          <div
            className={
              isMobileLayout
                ? "fixed inset-x-0 bottom-0 z-30 max-h-[70vh] overflow-y-auto rounded-t-3xl border-t border-white/15 bg-[#141923]/95 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pl-[max(env(safe-area-inset-left),1rem)] pr-[max(env(safe-area-inset-right),1rem)] shadow-2xl"
                : "relative z-20 mx-6 mb-2 ml-auto w-80 rounded-2xl border border-[#283347] bg-[#141923]/95 p-4 shadow-2xl backdrop-blur-md"
            }
          >
          {isMobileLayout && (
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20" />
          )}
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">
              {drawer === "servers"
                ? t.player.servers
                : drawer === "audio"
                  ? "Audio"
                  : t.player.subtitles}
            </h3>
            <button
              onClick={() => setDrawer(null)}
              className="rounded-lg p-1.5 text-[#94A3B8] hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {drawer === "audio" ? (
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {audioTracks.map((tr) => (
                <button
                  key={tr.id}
                  type="button"
                  onClick={() => {
                    selectAudioTrack(tr);
                    setDrawer(null);
                  }}
                  className={`flex min-h-[48px] w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs transition ${
                    tr.index === selectedAudioIdx
                      ? "border border-[var(--accent-ice)]/40 bg-[var(--accent-ice)]/20 font-semibold text-[var(--accent-ice)]"
                      : "bg-[#1C2331] text-[#F8FAFC] hover:bg-[#283347]"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {tr.index === selectedAudioIdx && (
                      <Check className="h-4 w-4 shrink-0" />
                    )}
                    <span>{tr.label}</span>
                  </div>
                  <span className="text-[11px] uppercase opacity-80">
                    {tr.lang}
                  </span>
                </button>
              ))}
            </div>
          ) : drawer === "servers" ? (
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {streams.map((s, idx) => (
                <button
                  key={`${s.serverName}_${idx}`}
                  onClick={() => {
                    setSelectedStreamIdx(idx);
                    setErrorMsg(null);
                    setDrawer(null);
                  }}
                  className={`flex min-h-[48px] w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs transition ${
                    idx === selectedStreamIdx
                      ? "border border-[var(--accent-ice)]/40 bg-[var(--accent-ice)]/20 font-semibold text-[var(--accent-ice)]"
                      : "bg-[#1C2331] text-[#F8FAFC] hover:bg-[#283347]"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {idx === selectedStreamIdx && <Check className="h-4 w-4 shrink-0" />}
                    <span>{s.serverName}</span>
                  </div>
                  <span className="text-[11px] opacity-80">
                    {s.quality} · {s.format}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {/* 2-Tab Header: Tracks | Appearance */}
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-[#283347] bg-[#0B0E14] p-1">
                <button
                  type="button"
                  onClick={() => setSubDrawerTab("tracks")}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                    subDrawerTab === "tracks"
                      ? "bg-[var(--accent-ice)] text-[#0B0E14]"
                      : "text-[#94A3B8] hover:text-white"
                  }`}
                >
                  {t.player.subtitleTracksTab}
                </button>
                <button
                  type="button"
                  onClick={() => setSubDrawerTab("appearance")}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                    subDrawerTab === "appearance"
                      ? "bg-[var(--accent-ice)] text-[#0B0E14]"
                      : "text-[#94A3B8] hover:text-white"
                  }`}
                >
                  {t.player.subtitleSettingsTab}
                </button>
              </div>

              {subDrawerTab === "tracks" ? (
                <>
                  {/* Multi-Language External Subtitle Search & Local File Picker */}
                  <div className="grid grid-cols-1 gap-2">
                    <div className="flex gap-1.5">
                      <select
                        value={searchSubLang}
                        onChange={(e) => setSearchSubLang(e.target.value)}
                        aria-label={t.player.subtitles}
                        className="min-w-0 flex-1 rounded-xl border border-[#283347] bg-[#0B0E14] px-2.5 py-2 text-xs font-medium text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]"
                      >
                        {SUBTITLE_LANGUAGE_OPTIONS.map((opt) => (
                          <option key={opt.code} value={opt.code} className="bg-[#141923]">
                            {prefs.language === "tr" ? opt.labelTr : opt.labelEn}
                          </option>
                        ))}
                        <option value="all" className="bg-[#141923]">
                          {t.player.allLanguages}
                        </option>
                      </select>
                      <button
                        type="button"
                        disabled={searchingSubs}
                        onClick={() => void handleSearchSubtitles(searchSubLang)}
                        className="flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[var(--accent-ice)]/40 bg-[var(--accent-ice)]/15 px-3 py-2 text-xs font-semibold text-[var(--accent-ice)] transition hover:bg-[var(--accent-ice)]/25 disabled:opacity-60"
                      >
                        {searchingSubs ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Search className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {searchingSubs
                            ? t.player.searchingSubtitles
                            : t.player.searchSubtitles}
                        </span>
                      </button>
                    </div>

                    <input
                      ref={subFileInputRef}
                      type="file"
                      accept=".srt,.ass,.ssa,.vtt"
                      onChange={(e) => void handleSubtitleFileSelected(e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => subFileInputRef.current?.click()}
                      className="flex min-h-[36px] w-full items-center justify-center gap-2 rounded-xl border border-[#283347] bg-[#1C2331] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] transition hover:border-[var(--accent-ice)]/40 hover:bg-[#283347]"
                    >
                      <Upload className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                      <span>{t.player.uploadSubFile}</span>
                    </button>

                    {(subSearchNotice || subFetchError) && (
                      <p className="rounded-lg bg-white/5 px-2.5 py-1.5 text-center text-[11px] text-slate-300">
                        {subFetchError ?? subSearchNotice}
                      </p>
                    )}
                  </div>

                  <div className="max-h-48 space-y-2 overflow-y-auto">
                    <button
                      onClick={() => {
                        userSelectedSubRef.current = true;
                        selectedSubUrlRef.current = null;
                        setSelectedSubIdx(null);
                        if (useLibmpv) api.mpvSelectSubtitle(null).catch(() => {});
                        if (prefs.rememberLastSubtitleLang !== false) {
                          updatePreferences({ preferredSubtitleLang: "off" });
                        }
                      }}
                      className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 py-2 text-left text-xs transition ${
                        selectedSubIdx === null
                          ? "border border-[var(--accent-ice)]/40 bg-[var(--accent-ice)]/20 font-semibold text-[var(--accent-ice)]"
                          : "bg-[#1C2331] text-[#F8FAFC] hover:bg-[#283347]"
                      }`}
                    >
                      <span>{t.player.off}</span>
                      {selectedSubIdx === null && <Check className="h-4 w-4 shrink-0" />}
                    </button>
                    {allSubtitles.map((sub, idx) => (
                      <button
                        key={`${sub.url}_${idx}`}
                        onClick={() => {
                          userSelectedSubRef.current = true;
                          selectedSubUrlRef.current = sub.url;
                          setSelectedSubIdx(idx);
                          if (useLibmpv) {
                            api.mpvSelectSubtitle(idx + 1).catch(() => {});
                          }
                          if (prefs.rememberLastSubtitleLang !== false) {
                            const normalized =
                              normalizeSubtitleLang(sub.language) ||
                              normalizeSubtitleLang(sub.label) ||
                              sub.language;
                            if (normalized) {
                              updatePreferences({ preferredSubtitleLang: normalized });
                            }
                          }
                        }}
                        className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 py-2 text-left text-xs transition ${
                          selectedSubIdx === idx
                            ? "border border-[var(--accent-ice)]/40 bg-[var(--accent-ice)]/20 font-semibold text-[var(--accent-ice)]"
                            : "bg-[#1C2331] text-[#F8FAFC] hover:bg-[#283347]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {selectedSubIdx === idx && <Check className="h-4 w-4 shrink-0" />}
                          <span className="truncate">{sub.label || sub.language}</span>
                        </div>
                        <span className="ml-2 shrink-0 text-[10px] opacity-70">
                          {sub.format}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div className="flex gap-1.5 border-t border-[#283347] pt-3">
                    <input
                      type="url"
                      value={extSubUrl}
                      onChange={(e) => setExtSubUrl(e.target.value)}
                      placeholder={t.player.addExternalSub}
                      className="min-w-0 flex-1 rounded-lg border border-[#283347] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]"
                    />
                    <button
                      onClick={() => void handleAddExternalSub()}
                      className="rounded-lg bg-[var(--accent-ice)] px-2.5 py-1.5 text-xs font-semibold text-[#0B0E14]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </>
              ) : (
                <div className="space-y-3.5">
                  {/* Vertical Offset */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-300">
                        {t.settings.subtitleVerticalOffset}
                      </span>
                      <span className="font-mono font-semibold text-[var(--accent-ice)] tabular-nums">
                        {prefs.subtitleAppearance.verticalOffsetPct ?? 8}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={35}
                      value={prefs.subtitleAppearance.verticalOffsetPct ?? 8}
                      onChange={(e) =>
                        updatePreferences({
                          subtitleAppearance: {
                            ...prefs.subtitleAppearance,
                            verticalOffsetPct: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-[var(--accent-ice)]"
                    />
                  </div>

                  {/* Font Size */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-300">
                        {t.settings.fontSize}
                      </span>
                      <span className="font-mono font-semibold text-[var(--accent-ice)] tabular-nums">
                        {prefs.subtitleAppearance.fontSizeSp}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={14}
                      max={36}
                      value={prefs.subtitleAppearance.fontSizeSp}
                      onChange={(e) =>
                        updatePreferences({
                          subtitleAppearance: {
                            ...prefs.subtitleAppearance,
                            fontSizeSp: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-[var(--accent-ice)]"
                    />
                  </div>

                  {/* Background Opacity */}
                  {(() => {
                    const bgOpacity = Math.round(
                      (((prefs.subtitleAppearance.backgroundColorArgb >>> 24) & 0xff) /
                        255) *
                        100
                    );
                    return (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-300">
                            {t.settings.bgOpacity}
                          </span>
                          <span className="font-mono font-semibold text-[var(--accent-ice)] tabular-nums">
                            {bgOpacity}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={bgOpacity}
                          onChange={(e) => {
                            const alpha = Math.round(
                              (Number(e.target.value) / 100) * 255
                            );
                            updatePreferences({
                              subtitleAppearance: {
                                ...prefs.subtitleAppearance,
                                backgroundColorArgb: (alpha << 24) >>> 0,
                              },
                            });
                          }}
                          className="w-full accent-[var(--accent-ice)]"
                        />
                      </div>
                    );
                  })()}

                  {/* Edge Style */}
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-slate-300">
                      {t.settings.subtitleEdgeStyle}
                    </span>
                    <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#283347] bg-[#0B0E14] p-1">
                      {[
                        { value: 0, label: t.settings.edgeNone },
                        { value: 1, label: t.settings.edgeDropShadow },
                        { value: 2, label: t.settings.edgeOutline },
                      ].map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() =>
                            updatePreferences({
                              subtitleAppearance: {
                                ...prefs.subtitleAppearance,
                                edgeType: opt.value,
                              },
                            })
                          }
                          className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                            (prefs.subtitleAppearance.edgeType ?? 1) === opt.value
                              ? "bg-[var(--accent-ice)] text-[#0B0E14]"
                              : "text-slate-300 hover:text-white"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Subtitle Sync Offset */}
                  <div className="space-y-2 border-t border-[#283347] pt-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-300">
                        {t.player.subSync}
                      </span>
                      <button
                        type="button"
                        disabled={Math.abs(subDelaySecs) < 0.05}
                        onClick={() => adjustSubDelay(0)}
                        className="text-[11px] font-medium text-[var(--accent-ice)] hover:underline disabled:cursor-default disabled:text-slate-500 disabled:no-underline"
                      >
                        {t.player.reset}
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => adjustSubDelay(subDelaySecs - 0.5)}
                        className="rounded-lg border border-[#283347] bg-[#1C2331] py-1.5 font-mono text-xs font-medium text-[#F8FAFC] transition hover:border-[var(--accent-ice)]/40 hover:bg-[#283347]"
                      >
                        -0.5s
                      </button>
                      <div className="flex items-center justify-center rounded-lg border border-[#283347] bg-[#0B0E14] py-1.5 font-mono text-xs font-semibold text-[var(--accent-ice)] tabular-nums">
                        {formatSubDelay(subDelaySecs)}
                      </div>
                      <button
                        type="button"
                        onClick={() => adjustSubDelay(subDelaySecs + 0.5)}
                        className="rounded-lg border border-[#283347] bg-[#1C2331] py-1.5 font-mono text-xs font-medium text-[#F8FAFC] transition hover:border-[var(--accent-ice)]/40 hover:bg-[#283347]"
                      >
                        +0.5s
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          </div>
        </>
      )}

      {/* Bottom HUD Controls */}
      <div
        className={`relative z-10 space-y-3 bg-gradient-to-t from-black/95 via-black/60 to-transparent pb-[calc(1rem+env(safe-area-inset-bottom))] pl-[max(env(safe-area-inset-left),1rem)] pr-[max(env(safe-area-inset-right),1rem)] pt-8 md:px-6 md:pb-5 ${
          hudVisible && !isLocked ? "block" : "hidden"
        }`}
      >
        {/* Sleek Custom Scrubber */}
        <Timeline
          videoRef={videoRef}
          durationMs={durationMs}
          store={position}
          useExternalPosition={useLibmpv}
          hudVisible={hudVisible && !isLocked}
          onSeek={seekTo}
          onInteract={bumpHud}
          formatTime={formatTime}
          compact={isMobileLayout}
        />

        {/* Control Buttons */}
        {isMobileLayout ? (
          <div className="flex w-full items-center justify-between gap-1">
            <div className="flex min-h-[40px] shrink-0 items-center gap-1 rounded-full border border-white/10 bg-black/75 px-2 text-[11px] text-white">
              <Gauge className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
              <select
                value={speed}
                onChange={(e) => changeSpeed(Number(e.target.value))}
                className="bg-transparent text-[11px] font-medium outline-none"
              >
                {[0.75, 1, 1.25, 1.5, 2].map((sp) => (
                  <option key={sp} value={sp} className="bg-[#141923]">
                    {sp}x
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() =>
                setDrawer((d) => (d === "subtitles" ? null : "subtitles"))
              }
              className={`flex min-h-[40px] min-w-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition ${
                drawer === "subtitles"
                  ? "border-[var(--accent-ice)] bg-[var(--accent-ice)] text-[#0B0E14]"
                  : "border-white/10 bg-black/75 text-white"
              }`}
            >
              <Subtitles className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t.player.subtitles}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setDrawer((d) => (d === "servers" ? null : "servers"))
              }
              className={`flex min-h-[40px] min-w-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition ${
                drawer === "servers"
                  ? "border-[var(--accent-ice)] bg-[var(--accent-ice)] text-[#0B0E14]"
                  : "border-white/10 bg-black/75 text-white"
              }`}
            >
              <Server className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t.player.servers}</span>
            </button>

            {audioTracks.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setDrawer((d) => (d === "audio" ? null : "audio"))
                }
                aria-label="Audio"
                className={`flex min-h-[40px] min-w-[38px] shrink-0 items-center justify-center gap-1 rounded-full border px-2 text-[11px] font-medium transition ${
                  drawer === "audio"
                    ? "border-[var(--accent-ice)] bg-[var(--accent-ice)] text-[#0B0E14]"
                    : "border-white/10 bg-black/75 text-white"
                }`}
              >
                <Headphones className="h-3.5 w-3.5 shrink-0" />
              </button>
            )}

            {nextEpisode && (
              <button
                type="button"
                onClick={() => void handleNextEpisode()}
                title={t.player.nextEpisode}
                className="flex min-h-[40px] min-w-[38px] shrink-0 items-center justify-center gap-1 rounded-full border border-white/10 bg-black/75 px-2 text-[11px] font-semibold text-white transition active:bg-[var(--accent-ice)] active:text-[#0B0E14]"
              >
                <SkipForward className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                <span className="hidden sm:inline">{t.player.nextEpisode}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleMute}
              aria-label="Mute"
              className="flex min-h-[40px] min-w-[38px] shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/75 text-white"
            >
              {muted || volume === 0 ? (
                <VolumeX className="h-4 w-4 text-rose-300" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? t.player.exitFullscreen : t.player.fullscreen}
              className="flex min-h-[40px] min-w-[38px] shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/75 text-white"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                onClick={togglePlay}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-ice)] text-[#0B0E14] transition-transform hover:scale-105"
              >
                {paused ? (
                  <Play className="ml-0.5 h-5 w-5 fill-current" />
                ) : (
                  <Pause className="h-5 w-5 fill-current" />
                )}
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={toggleMute}
                  className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg p-2 text-white hover:bg-white/10"
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-5 w-5" />
                  ) : (
                    <Volume2 className="h-5 w-5" />
                  )}
                </button>
                {!iosRuntime && (
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={muted ? 0 : volume}
                    onChange={(e) => changeVolume(Number(e.target.value))}
                    className="w-24 accent-[var(--accent-ice)]"
                  />
                )}
              </div>

              {nextEpisode && (
                <button
                  onClick={() => void handleNextEpisode()}
                  className="flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-ice)] hover:text-[#0B0E14]"
                >
                  <SkipForward className="h-4 w-4" />
                  <span>{t.player.nextEpisode}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {/* Speed */}
              <div className="flex items-center gap-1 rounded-xl bg-white/10 px-2.5 py-1.5 text-xs text-white">
                <Gauge className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                <select
                  value={speed}
                  onChange={(e) => changeSpeed(Number(e.target.value))}
                  className="bg-transparent text-xs font-medium outline-none"
                >
                  {[0.75, 1, 1.25, 1.5, 2].map((sp) => (
                    <option key={sp} value={sp} className="bg-[#141923]">
                      {sp}x
                    </option>
                  ))}
                </select>
              </div>

              <button
                onClick={() =>
                  setDrawer((d) => (d === "subtitles" ? null : "subtitles"))
                }
                className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ${
                  drawer === "subtitles"
                    ? "bg-[var(--accent-ice)] text-[#0B0E14]"
                    : "bg-white/10 text-white hover:bg-white/20"
                }`}
              >
                <Subtitles className="h-4 w-4" />
                <span>{t.player.subtitles}</span>
              </button>

              {audioTracks.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setDrawer((d) => (d === "audio" ? null : "audio"))
                  }
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ${
                    drawer === "audio"
                      ? "bg-[var(--accent-ice)] text-[#0B0E14]"
                      : "bg-white/10 text-white hover:bg-white/20"
                  }`}
                >
                  <Headphones className="h-4 w-4" />
                  <span>Audio</span>
                </button>
              )}

              <button
                onClick={() =>
                  setDrawer((d) => (d === "servers" ? null : "servers"))
                }
                className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ${
                  drawer === "servers"
                    ? "bg-[var(--accent-ice)] text-[#0B0E14]"
                    : "bg-white/10 text-white hover:bg-white/20"
                }`}
              >
                <Server className="h-4 w-4" />
                <span>{t.player.servers}</span>
              </button>

              <button
                onClick={toggleFullscreen}
                className="rounded-xl bg-white/10 p-2 text-white hover:bg-white/20"
              >
                {isFullscreen ? (
                  <Minimize2 className="h-4 w-4" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
