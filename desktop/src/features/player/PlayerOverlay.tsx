import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Hls from "hls.js";
import {
  ArrowLeft,
  Check,
  Gauge,
  Loader2,
  Lock,
  LockOpen,
  Maximize2,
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
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { usePreferences } from "../../hooks/usePreferences";
import {
  isIOSRuntime,
  isMobileOS,
  useIsMobileLayout,
} from "../../lib/platform";
import { api } from "../../lib/tauri";
import { useAppStore } from "../../store/appStore";
import type {
  PlayerSession,
  StreamSource,
  SubtitleFormat,
  SubtitleTrack,
} from "../../types/models";

const isTauriEnv = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

interface PlayerOverlayProps {
  session: PlayerSession;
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

function formatSubDelay(secs: number): string {
  if (Math.abs(secs) < 0.05) return "0.0s";
  return `${secs > 0 ? "+" : ""}${secs.toFixed(1)}s`;
}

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
  const { prefs, t } = usePreferences();
  const mobileOS = isMobileOS();
  const iosRuntime = isIOSRuntime();
  const isMobileLayout = useIsMobileLayout();
  const queryClient = useQueryClient();
  const closePlayer = useAppStore((s) => s.closePlayer);
  const openPlayer = useAppStore((s) => s.openPlayer);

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
  const [drawer, setDrawer] = useState<"servers" | "subtitles" | null>(null);
  const [fallbackDismissed, setFallbackDismissed] = useState(false);
  const [libmpvRuntimeFailed, setLibmpvRuntimeFailed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [unlockHintVisible, setUnlockHintVisible] = useState(false);
  const [seekFeedback, setSeekFeedback] = useState<"back" | "forward" | null>(
    null
  );
  const [proxyEpoch, setProxyEpoch] = useState(0);
  const [reconnectingProxy, setReconnectingProxy] = useState(false);
  const isFullscreenRef = useRef(isFullscreen);
  isFullscreenRef.current = isFullscreen;

  // Playback state (unified for both engines)
  const [paused, setPaused] = useState(false);
  const [positionMs, setPositionMs] = useState(session.resumePositionMs);
  const [durationMs, setDurationMs] = useState(0);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [buffering, setBuffering] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Selected stream & subtitles
  const [selectedStreamIdx, setSelectedStreamIdx] = useState(0);
  const [selectedSubIdx, setSelectedSubIdx] = useState<number | null>(null);
  const [extraSubtitles, setExtraSubtitles] = useState<SubtitleTrack[]>([]);
  const [proxySubUrls, setProxySubUrls] = useState<Record<number, string>>({});
  const [extSubUrl, setExtSubUrl] = useState("");
  const [searchingSubs, setSearchingSubs] = useState(false);
  const [subSearchNotice, setSubSearchNotice] = useState<string | null>(null);
  const [subDelaySecs, setSubDelaySecs] = useState(0);
  const [mpvReadyEpoch, setMpvReadyEpoch] = useState(0);

  const subFileInputRef = useRef<HTMLInputElement>(null);
  const cueOrigTimesRef = useRef<
    WeakMap<TextTrackCue, { start: number; end: number }>
  >(new WeakMap());
  const mpvRegisteredSubUrlsRef = useRef<Set<string>>(new Set());
  const mpvLoadedRef = useRef(false);
  const pendingSelectSubIdxRef = useRef<number | null>(null);
  const userSelectedSubRef = useRef(false);
  const subDelaySecsRef = useRef(subDelaySecs);
  subDelaySecsRef.current = subDelaySecs;

  const latestPosRef = useRef(positionMs);
  const latestDurRef = useRef(durationMs);
  latestPosRef.current = positionMs;
  latestDurRef.current = durationMs;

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

  // Sync fullscreen state with Tauri window / DOM fullscreen
  useEffect(() => {
    const syncFs = async () => {
      const domFs = document.fullscreenElement != null;
      if (mobileOS || !isTauriEnv()) {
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
    if (!mobileOS && isTauriEnv()) {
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

  // Keep native mpv host viewport aligned with TitleBar (36px windowed, 0px fullscreen)
  useEffect(() => {
    if (!useLibmpv) return;
    void api.mpvSetViewport(isFullscreen ? 0 : 36).catch(() => {});
  }, [useLibmpv, isFullscreen]);

  const {
    data: streamResult,
    isLoading: loadingStreams,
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

  const streams = streamResult?.streams ?? [];
  const allSubtitles = useMemo(
    () => [...(streamResult?.subtitles ?? []), ...extraSubtitles],
    [streamResult?.subtitles, extraSubtitles]
  );

  // Pick preferred quality on initial load
  useEffect(() => {
    if (streams.length === 0) return;
    if (prefs.preferredQuality !== "Auto") {
      const idx = streams.findIndex((s) =>
        s.quality.toLowerCase().includes(prefs.preferredQuality.toLowerCase())
      );
      if (idx >= 0) {
        setSelectedStreamIdx(idx);
        return;
      }
    }
    setSelectedStreamIdx(0);
  }, [streams, prefs.preferredQuality]);

  // Reset episode-scoped subtitle state on episode/session change
  useEffect(() => {
    userSelectedSubRef.current = false;
    pendingSelectSubIdxRef.current = null;
    setExtraSubtitles([]);
    setProxySubUrls({});
    setSelectedSubIdx(null);
    setSubSearchNotice(null);
    setSubDelaySecs(0);
  }, [
    session.sourceId,
    session.mediaId,
    session.seasonNumber,
    session.episodeNumber,
  ]);

  // Auto-select preferred subtitle (unless user explicitly picked or loaded a track)
  useEffect(() => {
    if (userSelectedSubRef.current) return;
    if (allSubtitles.length === 0 || prefs.preferredSubtitleLang === "off") {
      setSelectedSubIdx(null);
      return;
    }
    const idx = allSubtitles.findIndex((s) =>
      s.language.toLowerCase().startsWith(prefs.preferredSubtitleLang.toLowerCase())
    );
    if (idx >= 0) setSelectedSubIdx(idx);
  }, [allSubtitles, prefs.preferredSubtitleLang]);

  const activeStream: StreamSource | undefined = streams[selectedStreamIdx];

  // Reset subtitle sync offset when active stream changes
  useEffect(() => {
    setSubDelaySecs(0);
  }, [activeStream]);

  const persistProgress = useCallback(
    async (isEnded: boolean) => {
      const pos = latestPosRef.current;
      const dur = latestDurRef.current;
      if (!isEnded && pos < 10_000) return;
      try {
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
        queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
        queryClient.invalidateQueries({ queryKey: ["watchlist"] });
        queryClient.invalidateQueries({
          queryKey: ["allProgress", session.sourceId, session.mediaId],
        });
        queryClient.invalidateQueries({
          queryKey: ["latestProgress", session.sourceId, session.mediaId],
        });
      } catch {
        // Ignore transient save errors
      }
    },
    [queryClient, session]
  );

  // Periodic 5s progress save
  useEffect(() => {
    const interval = window.setInterval(() => {
      void persistProgress(false);
    }, 5000);
    return () => window.clearInterval(interval);
  }, [persistProgress]);

  // Save & stop on exit
  const handleExit = useCallback(async () => {
    await persistProgress(false);
    if (useLibmpv) {
      await api.mpvStop().catch(() => {});
    }
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    if (mobileOS) {
      try {
        (screen.orientation as { unlock?: () => void })?.unlock?.();
      } catch {
        // ignore orientation unlock errors
      }
    }
    if (!mobileOS && isTauriEnv() && isFullscreenRef.current) {
      await getCurrentWindow().setFullscreen(false).catch(() => {});
    }
    closePlayer();
  }, [closePlayer, mobileOS, persistProgress, useLibmpv]);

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

  // Register newly added external subtitles (and re-register on proxy restart)
  useEffect(() => {
    if (useLibmpv || !activeStream) return;
    let cancelled = false;
    (async () => {
      const subEntries = await Promise.all(
        allSubtitles.map(async (sub, i) => {
          const isLocalOrInline =
            sub.url.startsWith("http://127.0.0.1:") ||
            sub.url.startsWith("http://localhost:") ||
            sub.url.startsWith("blob:");
          const url = isLocalOrInline
            ? sub.url
            : await api.registerProxySubtitle(
                sub.url,
                sub.headers,
                sub.format
              );
          return [i, url] as const;
        })
      );
      if (!cancelled) {
        setProxySubUrls(Object.fromEntries(subEntries));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [useLibmpv, activeStream, allSubtitles, proxyEpoch]);

  // Engine A: libmpv initialization & event listener
  useEffect(() => {
    if (!useLibmpv || !activeStream) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const initialSubs = [...allSubtitlesRef.current];
    mpvLoadedRef.current = false;
    mpvRegisteredSubUrlsRef.current = new Set(initialSubs.map((s) => s.url));

    (async () => {
      setBuffering(true);
      setErrorMsg(null);
      try {
        unlisten = await api.onMpvState((st) => {
          if (cancelled) return;
          setPaused(st.paused);
          setPositionMs(st.positionMs);
          setDurationMs(st.durationMs);
          setVolume(st.volume);
          setSpeed(st.speed);
          setBuffering(st.buffering);
          if (st.error) setErrorMsg(st.error);
          if (st.eofReached) {
            void persistProgress(true);
          }
        });

        await api.mpvLoad({
          url: activeStream.url,
          headers: activeStream.headers,
          resumePositionMs: session.resumePositionMs,
          subtitles: initialSubs,
          subtitleAppearance: prefs.subtitleAppearance,
          topInsetLogical: isFullscreenRef.current ? 0 : 36,
        });
        if (!cancelled) {
          mpvLoadedRef.current = true;
          setMpvReadyEpoch((e) => e + 1);
        }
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
    prefs.subtitleAppearance,
    persistProgress,
  ]);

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

  // Engine B: WebView HLS.js initialization
  useEffect(() => {
    if (useLibmpv || !activeStream || !videoRef.current) return;
    let cancelled = false;
    let cleanupNativeSeekRef: (() => void) | null = null;
    const video = videoRef.current;
    const override = resumeOverrideRef.current;
    resumeOverrideRef.current = null;
    const targetResumeMs = override ? override.posMs : session.resumePositionMs;
    const shouldAutoPlay = override ? override.autoPlay : true;

    (async () => {
      setBuffering(true);
      setErrorMsg(null);
      try {
        const proxyUrl = await api.registerProxyStream(
          activeStream.url,
          activeStream.headers
        );
        if (cancelled) return;
        setReconnectingProxy(false);

        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }

        const isHls =
          activeStream.format === "HLS" ||
          activeStream.url.toLowerCase().includes(".m3u8");

        let onLoadedMetadata: (() => void) | null = null;
        const cleanupNativeSeek = () => {
          if (onLoadedMetadata) {
            video.removeEventListener("loadedmetadata", onLoadedMetadata);
            onLoadedMetadata = null;
          }
        };
        cleanupNativeSeekRef = cleanupNativeSeek;

        if (isHls && Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
          });
          hlsRef.current = hls;
          hls.loadSource(proxyUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (targetResumeMs > 0) {
              video.currentTime = targetResumeMs / 1000;
            }
            if (shouldAutoPlay) {
              video.play().catch(() => {});
            }
          });
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data.fatal) {
              setErrorMsg(`HLS Error: ${data.details}`);
            }
          });
        } else {
          const applySeekAndPlay = () => {
            if (cancelled) return;
            if (targetResumeMs > 0) {
              try {
                video.currentTime = targetResumeMs / 1000;
              } catch {
                // ignore if stream is non-seekable live
              }
            }
            if (shouldAutoPlay) {
              video.play().catch(() => {});
            }
          };

          if (targetResumeMs > 0) {
            onLoadedMetadata = () => {
              onLoadedMetadata = null;
              applySeekAndPlay();
            };
            video.addEventListener("loadedmetadata", onLoadedMetadata, { once: true });
          }

          video.src = proxyUrl;

          if (targetResumeMs <= 0) {
            if (shouldAutoPlay) {
              video.play().catch(() => {});
            }
          } else if (video.readyState >= 1) {
            cleanupNativeSeek();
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
      cleanupNativeSeekRef?.();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [useLibmpv, activeStream, session.resumePositionMs, proxyEpoch]);

  const applyWebViewSubDelay = useCallback(
    (delaySecs: number) => {
      const video = videoRef.current;
      if (!video || useLibmpv) return;
      const tracks = video.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        const cues = tracks[i].cues;
        if (!cues) continue;
        for (let j = 0; j < cues.length; j++) {
          const cue = cues[j];
          let orig = cueOrigTimesRef.current.get(cue);
          if (!orig) {
            orig = { start: cue.startTime, end: cue.endTime };
            cueOrigTimesRef.current.set(cue, orig);
          }
          cue.startTime = Math.max(0, orig.start + delaySecs);
          cue.endTime = Math.max(0, orig.end + delaySecs);
        }
      }
    },
    [useLibmpv]
  );

  const adjustSubDelay = useCallback(
    (nextDelay: number) => {
      const rounded = Math.round(nextDelay * 10) / 10;
      setSubDelaySecs(rounded);
      if (useLibmpv) {
        api.mpvSetSubDelay(rounded).catch(() => {});
      } else {
        applyWebViewSubDelay(rounded);
      }
    },
    [applyWebViewSubDelay, useLibmpv]
  );

  // Sync HTML5 video.textTracks[i].mode for iOS WKWebView & WebView subtitle switching
  const syncWebViewTextTracks = useCallback(() => {
    const video = videoRef.current;
    if (!video || useLibmpv) return;
    const renderedIndices = allSubtitles
      .map((_, i) => i)
      .filter((i) => Boolean(proxySubUrls[i]));
    const tracks = video.textTracks;
    for (let tIdx = 0; tIdx < tracks.length; tIdx++) {
      const subIdx = renderedIndices[tIdx];
      tracks[tIdx].mode =
        selectedSubIdx !== null && subIdx === selectedSubIdx
          ? "showing"
          : "disabled";
    }
    applyWebViewSubDelay(subDelaySecsRef.current);
  }, [allSubtitles, applyWebViewSubDelay, proxySubUrls, selectedSubIdx, useLibmpv]);

  useEffect(() => {
    syncWebViewTextTracks();
    const tracks = videoRef.current?.textTracks;
    if (!tracks) return;
    const onAddTrack = () => syncWebViewTextTracks();
    tracks.addEventListener("addtrack", onAddTrack);
    return () => tracks.removeEventListener("addtrack", onAddTrack);
  }, [syncWebViewTextTracks]);

  // Mobile foreground resume: ensure local proxy is alive and re-register stream if restarted
  useEffect(() => {
    if (!mobileOS || useLibmpv || !activeStream) return;
    const onVisibilityChange = async () => {
      if (document.visibilityState !== "visible") return;
      const video = videoRef.current;
      const savedPosMs = video
        ? Math.floor(video.currentTime * 1000)
        : latestPosRef.current;
      const wasPaused = video ? video.paused : paused;
      try {
        const status = await api.proxyEnsureAlive();
        if (status.restarted) {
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
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [mobileOS, useLibmpv, activeStream, paused]);

  // Unified control actions
  const togglePlay = useCallback(() => {
    if (useLibmpv) {
      api.mpvSetPaused(!paused).catch(() => {});
      setPaused(!paused);
    } else if (videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.pause();
      }
    }
  }, [paused, useLibmpv]);

  const seekTo = useCallback(
    (ms: number) => {
      const clamped = Math.max(0, Math.min(durationMs || ms, ms));
      setPositionMs(clamped);
      if (useLibmpv) {
        api.mpvSeek(clamped).catch(() => {});
      } else if (videoRef.current) {
        videoRef.current.currentTime = clamped / 1000;
      }
    },
    [durationMs, useLibmpv]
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

  const toggleFullscreen = useCallback(async () => {
    if (!mobileOS && isTauriEnv()) {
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
      if (mobileOS) {
        try {
          await (
            screen.orientation as { lock?: (o: string) => Promise<void> }
          )?.lock?.("landscape");
        } catch {
          // ignore orientation lock errors on unsupported WebViews
        }
      }
    } else {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
      if (mobileOS) {
        try {
          (screen.orientation as { unlock?: () => void })?.unlock?.();
        } catch {
          // ignore
        }
      }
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
      void handleExit();
    };
    window.addEventListener("atris-player-back", onPlayerBack);
    return () => window.removeEventListener("atris-player-back", onPlayerBack);
  }, [drawer, handleExit, isLocked]);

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
      if (paused) togglePlay();
    });
    safeSetHandler("pause", () => {
      if (!paused) togglePlay();
    });
    safeSetHandler("seekbackward", (details) => {
      const offsetMs = (details.seekOffset ?? 10) * 1000;
      seekTo(latestPosRef.current - offsetMs);
    });
    safeSetHandler("seekforward", (details) => {
      const offsetMs = (details.seekOffset ?? 10) * 1000;
      seekTo(latestPosRef.current + offsetMs);
    });
    safeSetHandler("seekto", (details) => {
      if (details.seekTime != null) {
        seekTo(details.seekTime * 1000);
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
    paused,
    seekTo,
    session.episodeNumber,
    session.episodeTitle,
    session.posterUrl,
    session.seasonNumber,
    session.title,
    togglePlay,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      switch (e.key) {
        case " ":
          e.preventDefault();
          togglePlay();
          break;
        case "f":
        case "F":
          e.preventDefault();
          toggleFullscreen();
          break;
        case "m":
        case "M":
          e.preventDefault();
          toggleMute();
          break;
        case "ArrowLeft":
          e.preventDefault();
          seekTo(latestPosRef.current - 10_000);
          break;
        case "ArrowRight":
          e.preventDefault();
          seekTo(latestPosRef.current + 10_000);
          break;
        case "ArrowUp":
          e.preventDefault();
          changeVolume(volume + 10);
          break;
        case "ArrowDown":
          e.preventDefault();
          changeVolume(volume - 10);
          break;
        case "Escape":
          e.preventDefault();
          if (drawer) {
            setDrawer(null);
          } else {
            void handleExit();
          }
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    changeVolume,
    drawer,
    handleExit,
    seekTo,
    toggleFullscreen,
    toggleMute,
    togglePlay,
    volume,
  ]);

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

  const handleMobileStageTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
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
          seekTo(latestPosRef.current - 10_000);
          triggerSeekFeedback("back");
        } else {
          seekTo(latestPosRef.current + 10_000);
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

  const cueStyle = useMemo(() => {
    const colorHex = `#${(prefs.subtitleAppearance.textColorArgb & 0xffffff)
      .toString(16)
      .padStart(6, "0")}`;
    const bgAlpha = (
      ((prefs.subtitleAppearance.backgroundColorArgb >>> 24) & 0xff) /
      255
    ).toFixed(2);
    return {
      "--atris-cue-size": `${prefs.subtitleAppearance.fontSizeSp}px`,
      "--atris-cue-color": colorHex,
      "--atris-cue-bg": `rgba(0, 0, 0, ${bgAlpha})`,
    } as React.CSSProperties;
  }, [prefs.subtitleAppearance]);

  const handleAddExternalSub = async () => {
    const url = extSubUrl.trim();
    if (!url) return;
    const format = detectSubtitleFormat(url);
    const track: SubtitleTrack = {
      url,
      language: "ext",
      label: "External",
      format,
      headers: {},
      isExternal: true,
    };
    setExtraSubtitles((prev) =>
      prev.some((s) => s.url === url) ? prev : [...prev, track]
    );
    setExtSubUrl("");
  };

  const handleSearchTurkishSubtitles = async () => {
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
        lang: "tr",
      });

      if (results.length === 0) {
        setSubSearchNotice(t.player.noTurkishSubsFound);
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
      const hasSelectedTr = Boolean(
        currentSelected &&
          currentSelected.language.toLowerCase().startsWith("tr")
      );

      if (!hasSelectedTr) {
        const firstTr =
          results.find((s) => s.language.toLowerCase().startsWith("tr")) ??
          results[0];
        const targetIdx = nextAll.findIndex((s) => s.url === firstTr.url);
        if (targetIdx >= 0) {
          userSelectedSubRef.current = true;
          setSelectedSubIdx(targetIdx);
          if (useLibmpv) {
            if (uniqueNew.some((s) => s.url === firstTr.url)) {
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
      const proxyUrl = await api.registerInlineSubtitle(text, format);
      const track: SubtitleTrack = {
        url: proxyUrl,
        language: "tr",
        label: file.name,
        format,
        headers: {},
        isExternal: true,
      };
      const targetIdx = allSubtitlesRef.current.length;
      setExtraSubtitles((prev) => [...prev, track]);
      userSelectedSubRef.current = true;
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
      style={cueStyle}
      onMouseMove={isMobileLayout ? undefined : bumpHud}
      className={`fixed inset-x-0 bottom-0 z-50 flex flex-col justify-between ${
        isFullscreen || mobileOS ? "top-0" : "top-9"
      } ${useLibmpv ? "bg-transparent" : "bg-black"}`}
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
          onPause={() => setPaused(true)}
          onWaiting={() => setBuffering(true)}
          onPlaying={() => setBuffering(false)}
          onCanPlay={() => setBuffering(false)}
          onTimeUpdate={() => {
            if (videoRef.current) {
              setPositionMs(Math.floor(videoRef.current.currentTime * 1000));
            }
          }}
          onLoadedMetadata={() => {
            if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
              setDurationMs(Math.floor(videoRef.current.duration * 1000));
            }
            syncWebViewTextTracks();
          }}
          onEnded={() => {
            void persistProgress(true);
          }}
          className="absolute inset-0 h-full w-full object-contain"
          crossOrigin="anonymous"
        >
          {allSubtitles.map((sub, i) =>
            proxySubUrls[i] ? (
              <track
                key={`${sub.url}_${i}_${proxyEpoch}`}
                kind="subtitles"
                label={sub.label}
                srcLang={sub.language}
                src={proxySubUrls[i]}
                default={selectedSubIdx === i}
                onLoad={() => applyWebViewSubDelay(subDelaySecsRef.current)}
              />
            ) : null
          )}
        </video>
      )}

      {/* Mobile Touch Stage Overlay (single-tap HUD toggle, left/right double-tap -10s/+10s, lock hint) */}
      {isMobileLayout && !useLibmpv && (
        <div
          onClick={handleMobileStageTap}
          className="absolute inset-0 z-[5]"
        />
      )}

      {/* Double-tap Seek Feedback Badge */}
      {seekFeedback && (
        <div
          className={`pointer-events-none absolute top-1/2 z-20 flex -translate-y-1/2 items-center gap-1.5 rounded-2xl bg-black/75 px-4 py-2.5 text-sm font-semibold text-white backdrop-blur-md ${
            seekFeedback === "back" ? "left-8" : "right-8"
          }`}
        >
          {seekFeedback === "back" ? (
            <>
              <RotateCcw className="h-4 w-4 text-[#38BDF8]" />
              <span>{t.player.seekBackward10}</span>
            </>
          ) : (
            <>
              <span>{t.player.seekForward10}</span>
              <RotateCw className="h-4 w-4 text-[#38BDF8]" />
            </>
          )}
        </div>
      )}

      {/* Screen Lock Unlock Pill */}
      {isLocked && (
        <div
          className={`absolute left-1/2 top-[calc(1rem+env(safe-area-inset-top))] z-30 -translate-x-1/2 transition-opacity duration-200 ${
            unlockHintVisible ? "opacity-100" : "opacity-0"
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setIsLocked(false);
              setUnlockHintVisible(false);
              bumpHud();
            }}
            className="flex min-h-[44px] items-center gap-2 rounded-full border border-[#38BDF8]/50 bg-[#141923]/95 px-4 py-2 text-xs font-semibold text-[#F8FAFC] shadow-xl backdrop-blur-md"
          >
            <LockOpen className="h-4 w-4 text-[#38BDF8]" />
            <span>{t.player.tapToUnlock}</span>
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
        className={`relative z-10 flex items-center justify-between bg-gradient-to-b from-black/85 via-black/40 to-transparent px-4 pb-4 pt-[max(env(safe-area-inset-top),0.75rem)] transition-opacity duration-300 md:px-6 md:py-4 ${
          hudVisible && !isLocked
            ? "opacity-100"
            : "pointer-events-none opacity-0"
        }`}
      >
        <div className="flex min-w-0 items-center gap-3 md:gap-4">
          <button
            onClick={() => void handleExit()}
            className="flex min-h-[40px] shrink-0 items-center gap-2 rounded-xl bg-white/10 px-3 py-2 text-xs font-medium text-white backdrop-blur-sm hover:bg-white/20"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">{t.player.back}</span>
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
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-medium text-white backdrop-blur-sm hover:bg-white/20"
            >
              <Lock className="h-4 w-4" />
            </button>
          )}
          <span className="hidden rounded-full border border-[#38BDF8]/40 bg-[#38BDF8]/15 px-3 py-1 text-xs font-semibold text-[#38BDF8] sm:inline-flex">
            {useLibmpv
              ? t.player.engineBadgeLibmpv
              : t.player.engineBadgeWebview}
          </span>
        </div>
      </div>

      {/* Center Loading / Error / Mobile Transport Cluster */}
      {(() => {
        const hasError = Boolean(
          errorMsg || streamError || (!loadingStreams && streams.length === 0)
        );
        const showSpinner =
          (loadingStreams || buffering || reconnectingProxy) && !hasError;
        const showMobileCluster =
          isMobileLayout &&
          hudVisible &&
          !isLocked &&
          !hasError &&
          !loadingStreams;

        return (
          <div className="pointer-events-none relative z-10 flex flex-1 items-center justify-center px-4">
            {showSpinner && (
              <div className="flex flex-col items-center gap-2 rounded-2xl bg-black/70 px-6 py-4 backdrop-blur-md">
                <Loader2 className="h-8 w-8 animate-spin text-[#38BDF8]" />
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
              <div className="pointer-events-auto w-full max-w-md rounded-2xl border border-rose-500/40 bg-[#141923]/95 p-6 text-center shadow-2xl backdrop-blur-md">
                <p className="text-sm font-medium text-rose-300">
                  {errorMsg ||
                    (streamError ? String(streamError) : t.player.noStreams)}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setBuffering(true);
                      if (streamError || streams.length === 0) {
                        void refetchStreams();
                      } else {
                        setProxyEpoch((e) => e + 1);
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#0B0E14] transition hover:bg-[#38BDF8]/90"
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
                      <Server className="h-3.5 w-3.5 text-[#38BDF8]" />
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
                    seekTo(latestPosRef.current - 10_000);
                    triggerSeekFeedback("back");
                    bumpHud();
                  }}
                  className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur-md transition active:scale-95"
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
                  className="flex h-[60px] w-[60px] items-center justify-center rounded-full border border-[#38BDF8]/50 bg-[#38BDF8]/90 text-[#0B0E14] shadow-[0_0_24px_rgba(56,189,248,0.45)] backdrop-blur-md transition active:scale-95"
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
                    seekTo(latestPosRef.current + 10_000);
                    triggerSeekFeedback("forward");
                    bumpHud();
                  }}
                  className="flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur-md transition active:scale-95"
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
              className="fixed inset-0 z-20 bg-black/60 backdrop-blur-[2px]"
            />
          )}
          <div
            className={
              isMobileLayout
                ? "fixed inset-x-0 bottom-0 z-30 max-h-[70vh] overflow-y-auto rounded-t-3xl border-t border-white/15 bg-[#141923]/95 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl backdrop-blur-xl"
                : "relative z-20 mx-6 mb-2 ml-auto w-80 rounded-2xl border border-[#283347] bg-[#141923]/95 p-4 shadow-2xl backdrop-blur-md"
            }
          >
          {isMobileLayout && (
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20" />
          )}
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">
              {drawer === "servers" ? t.player.servers : t.player.subtitles}
            </h3>
            <button
              onClick={() => setDrawer(null)}
              className="rounded-lg p-1.5 text-[#94A3B8] hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {drawer === "servers" ? (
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
                      ? "border border-[#38BDF8]/40 bg-[#38BDF8]/20 font-semibold text-[#38BDF8]"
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
              {/* External Turkish Subtitle Search & Local File Picker */}
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  disabled={searchingSubs}
                  onClick={() => void handleSearchTurkishSubtitles()}
                  className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-xl border border-[#38BDF8]/40 bg-[#38BDF8]/15 px-3 py-2 text-xs font-semibold text-[#38BDF8] transition hover:bg-[#38BDF8]/25 disabled:opacity-60"
                >
                  {searchingSubs ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {searchingSubs
                      ? t.player.searchingSubs
                      : t.player.searchTurkishSubs}
                  </span>
                </button>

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
                  className="flex min-h-[36px] w-full items-center justify-center gap-2 rounded-xl border border-[#283347] bg-[#1C2331] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] transition hover:border-[#38BDF8]/40 hover:bg-[#283347]"
                >
                  <Upload className="h-3.5 w-3.5 text-[#38BDF8]" />
                  <span>{t.player.uploadSubFile}</span>
                </button>

                {subSearchNotice && (
                  <p className="rounded-lg bg-white/5 px-2.5 py-1.5 text-center text-[11px] text-slate-300">
                    {subSearchNotice}
                  </p>
                )}
              </div>

              <div className="max-h-48 space-y-2 overflow-y-auto">
                <button
                  onClick={() => {
                    userSelectedSubRef.current = true;
                    setSelectedSubIdx(null);
                    if (useLibmpv) api.mpvSelectSubtitle(null).catch(() => {});
                  }}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 py-2 text-left text-xs transition ${
                    selectedSubIdx === null
                      ? "border border-[#38BDF8]/40 bg-[#38BDF8]/20 font-semibold text-[#38BDF8]"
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
                      setSelectedSubIdx(idx);
                      if (useLibmpv) {
                        api.mpvSelectSubtitle(idx + 1).catch(() => {});
                      }
                    }}
                    className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 py-2 text-left text-xs transition ${
                      selectedSubIdx === idx
                        ? "border border-[#38BDF8]/40 bg-[#38BDF8]/20 font-semibold text-[#38BDF8]"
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
                    className="text-[11px] font-medium text-[#38BDF8] hover:underline disabled:cursor-default disabled:text-slate-500 disabled:no-underline"
                  >
                    {t.player.reset}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => adjustSubDelay(subDelaySecs - 0.5)}
                    className="rounded-lg border border-[#283347] bg-[#1C2331] py-1.5 font-mono text-xs font-medium text-[#F8FAFC] transition hover:border-[#38BDF8]/40 hover:bg-[#283347]"
                  >
                    -0.5s
                  </button>
                  <div className="flex items-center justify-center rounded-lg border border-[#283347] bg-[#0B0E14] py-1.5 font-mono text-xs font-semibold text-[#38BDF8] tabular-nums">
                    {formatSubDelay(subDelaySecs)}
                  </div>
                  <button
                    type="button"
                    onClick={() => adjustSubDelay(subDelaySecs + 0.5)}
                    className="rounded-lg border border-[#283347] bg-[#1C2331] py-1.5 font-mono text-xs font-medium text-[#F8FAFC] transition hover:border-[#38BDF8]/40 hover:bg-[#283347]"
                  >
                    +0.5s
                  </button>
                </div>
              </div>

              <div className="flex gap-1.5 border-t border-[#283347] pt-3">
                <input
                  type="url"
                  value={extSubUrl}
                  onChange={(e) => setExtSubUrl(e.target.value)}
                  placeholder={t.player.addExternalSub}
                  className="min-w-0 flex-1 rounded-lg border border-[#283347] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#F8FAFC] outline-none focus:border-[#38BDF8]"
                />
                <button
                  onClick={() => void handleAddExternalSub()}
                  className="rounded-lg bg-[#38BDF8] px-2.5 py-1.5 text-xs font-semibold text-[#0B0E14]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          </div>
        </>
      )}

      {/* Bottom HUD Controls */}
      <div
        className={`relative z-10 space-y-3 bg-gradient-to-t from-black/95 via-black/60 to-transparent px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-8 transition-opacity duration-300 md:px-6 md:pb-5 ${
          hudVisible && !isLocked
            ? "opacity-100"
            : "pointer-events-none opacity-0"
        }`}
      >
        {/* Sleek Custom Scrubber */}
        {(() => {
          const maxMs = Math.max(durationMs, 1);
          const pct = Math.min(100, Math.max(0, (positionMs / maxMs) * 100));
          return (
            <div className="flex items-center gap-3">
              <span className="w-12 text-right font-mono text-xs tabular-nums text-slate-200">
                {formatTime(positionMs)}
              </span>
              <div className="group relative flex h-6 flex-1 items-center">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                  <div
                    className="h-full rounded-full bg-[#38BDF8] transition-[width] duration-75"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div
                  className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#38BDF8] shadow-[0_0_10px_rgba(56,189,248,0.85)] ring-2 ring-white transition-transform group-hover:scale-110"
                  style={{ left: `${pct}%` }}
                />
                <input
                  type="range"
                  min={0}
                  max={maxMs}
                  value={Math.min(positionMs, maxMs)}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </div>
              <span className="w-12 font-mono text-xs tabular-nums text-slate-200">
                {formatTime(durationMs)}
              </span>
            </div>
          );
        })()}

        {/* Control Buttons */}
        {isMobileLayout ? (
          <div className="flex w-full items-center justify-between gap-1">
            <div className="flex min-h-[40px] shrink-0 items-center gap-1 rounded-full border border-white/10 bg-white/10 px-2 text-[11px] text-white backdrop-blur-md">
              <Gauge className="h-3.5 w-3.5 text-[#38BDF8]" />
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
              className={`flex min-h-[40px] min-w-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium backdrop-blur-md transition ${
                drawer === "subtitles"
                  ? "border-[#38BDF8] bg-[#38BDF8] text-[#0B0E14]"
                  : "border-white/10 bg-white/10 text-white"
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
              className={`flex min-h-[40px] min-w-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium backdrop-blur-md transition ${
                drawer === "servers"
                  ? "border-[#38BDF8] bg-[#38BDF8] text-[#0B0E14]"
                  : "border-white/10 bg-white/10 text-white"
              }`}
            >
              <Server className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t.player.servers}</span>
            </button>

            {nextEpisode && (
              <button
                type="button"
                onClick={() => void handleNextEpisode()}
                title={t.player.nextEpisode}
                className="flex min-h-[40px] min-w-[38px] shrink-0 items-center justify-center gap-1 rounded-full border border-white/10 bg-white/10 px-2 text-[11px] font-semibold text-white backdrop-blur-md transition active:bg-[#38BDF8] active:text-[#0B0E14]"
              >
                <SkipForward className="h-3.5 w-3.5 text-[#38BDF8]" />
                <span className="hidden sm:inline">{t.player.nextEpisode}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleMute}
              aria-label="Mute"
              className="flex min-h-[40px] min-w-[38px] shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/10 text-white backdrop-blur-md"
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
              className="flex min-h-[40px] min-w-[38px] shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/10 text-white backdrop-blur-md"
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
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[#38BDF8] text-[#0B0E14] transition-transform hover:scale-105"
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
                    className="w-24 accent-[#38BDF8]"
                  />
                )}
              </div>

              {nextEpisode && (
                <button
                  onClick={() => void handleNextEpisode()}
                  className="flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#38BDF8] hover:text-[#0B0E14]"
                >
                  <SkipForward className="h-4 w-4" />
                  <span>{t.player.nextEpisode}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {/* Speed */}
              <div className="flex items-center gap-1 rounded-xl bg-white/10 px-2.5 py-1.5 text-xs text-white">
                <Gauge className="h-3.5 w-3.5 text-[#38BDF8]" />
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
                    ? "bg-[#38BDF8] text-[#0B0E14]"
                    : "bg-white/10 text-white hover:bg-white/20"
                }`}
              >
                <Subtitles className="h-4 w-4" />
                <span>{t.player.subtitles}</span>
              </button>

              <button
                onClick={() =>
                  setDrawer((d) => (d === "servers" ? null : "servers"))
                }
                className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ${
                  drawer === "servers"
                    ? "bg-[#38BDF8] text-[#0B0E14]"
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
