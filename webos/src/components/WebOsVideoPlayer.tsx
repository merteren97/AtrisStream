import { createVideoSeek } from "../../../shared/videoSeek";
import { prepareSubtitles } from "../lib/subtitleQueue";
import { now, timings } from "../lib/performance";
import { useSessionActivity } from "../lib/sessionActivity";
import Hls from "hls.js";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Search,
  Server,
  Subtitles,
  Volume2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { clearTvFocus, moveSpatialFocus, setTvFocus, TV_KEYS } from "../lib/spatialNav";
import { argbToCssColor } from "../pages/SettingsPage";
import { useTvStore } from "../store/tvStore";
import { StreamSource, SubtitleTrack } from "../types";

function formatTime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "00:00";
  const whole = Math.floor(secs);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const mm = m < 10 ? `0${m}` : String(m);
  const ss = s < 10 ? `0${s}` : String(s);
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

async function detectHlsThroughProxy(
  stream: StreamSource,
  proxiedUrl: string
): Promise<boolean> {
  if (stream.format === "HLS") return true;
  if (stream.format === "DASH") return false;
  const pathLower = stream.url.split("?")[0].split("#")[0].toLowerCase();
  if (pathLower.indexOf(".m3u8") >= 0) return true;
  if (stream.format === "MP4") return false;
  if (
    pathLower.slice(-4) === ".mp4" ||
    pathLower.slice(-4) === ".mkv" ||
    pathLower.slice(-5) === ".webm" ||
    pathLower.slice(-4) === ".mov" ||
    pathLower.slice(-4) === ".avi"
  ) {
    return false;
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(proxiedUrl, {
      method: "HEAD",
      signal: controller.signal,
    });
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    controller.abort();
    return ct.indexOf("mpegurl") >= 0 || ct.indexOf("m3u8") >= 0;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function WebOsVideoPlayer() {
  const session = useTvStore((s) => s.playerSession);
  const prefs = useTvStore((s) => s.preferences);
  const openPlayer = useTvStore((s) => s.openPlayer);
  const closePlayer = useTvStore((s) => s.closePlayer);
  const t = (k: Parameters<typeof translate>[1]) => translate(prefs.language, k);

  const videoSeek = useRef<ReturnType<typeof createVideoSeek> | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hudTimerRef = useRef<number | null>(null);
  const progressRef = useRef({ currentMs: 0, durationMs: 0 });

  const [streams, setStreams] = useState<StreamSource[]>([]);
  const [subtitles, setSubtitles] = useState<Array<SubtitleTrack & { proxiedUrl: string }>>([]);
  const [hlsSubtitles, setHlsSubtitles] = useState<Array<{ id: number; label: string; language: string }>>([]);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<Array<{ id: number; label: string; language: string }>>([]);
  const [activeStreamIdx, setActiveStreamIdx] = useState(0);
  const [activeSubIdx, setActiveSubIdx] = useState<number>(-1);
  const [activeHlsSubIdx, setActiveHlsSubIdx] = useState<number>(-1);
  const [activeAudioIdx, setActiveAudioIdx] = useState<number>(0);
  const [searchingSubs, setSearchingSubs] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const hudVisibleRef = useRef(true);
  const [paused, setPaused] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [currentSec, setCurrentSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);

  const playStart = useRef(0);
  const proxyPort = useRef(0);
  const formatCache = useRef(new Map<string, boolean>());
  const [generation, setGeneration] = useState(0);
  useSessionActivity(!!session && streams.length > 0 && !errorMsg, port => {
    if (!proxyPort.current || port === proxyPort.current) return;
    proxyPort.current = 0;
    setGeneration(n => n + 1);
    void prepareSubtitles(subtitles).then(setSubtitles);
  });

  const { prevEp, nextEp } = useMemo(() => {
    const list = session?.episodes || [];
    if (!session || list.length === 0 || session.episodeNumber == null) {
      return { prevEp: null, nextEp: null };
    }
    const idx = list.findIndex(
      (e) =>
        e.episodeNumber === session.episodeNumber &&
        e.seasonNumber === (session.seasonNumber ?? e.seasonNumber)
    );
    return {
      prevEp: idx > 0 ? list[idx - 1] : null,
      nextEp: idx >= 0 && idx + 1 < list.length ? list[idx + 1] : null,
    };
  }, [session]);

  const bumpHud = () => {
    hudVisibleRef.current = true;
    setHudVisible(true);
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
    }
    hudTimerRef.current = window.setTimeout(() => {
      hudVisibleRef.current = false;
      setHudVisible(false);
    }, 4500);
  };

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    setErrorMsg(null);
    setBuffering(true);
    playStart.current = now();
    formatCache.current.clear();
    setStreams([]);
    setSubtitles([]);
    setHlsSubtitles([]);
    setHlsAudioTracks([]);
    setActiveStreamIdx(0);
    setActiveSubIdx(-1);
    setActiveHlsSubIdx(-1);
    setActiveAudioIdx(0);
    setCurrentSec(0);
    setDurationSec(0);
    progressRef.current = { currentMs: 0, durationMs: 0 };

    tvApi
      .getStreams(
        session.sourceId,
        session.mediaId,
        session.mediaType,
        session.seasonNumber ?? null,
        session.episodeNumber ?? null
      )
      .then(async (res) => {
        if (cancelled) return;
        if (!res.streams || res.streams.length === 0) {
          setErrorMsg(t("noPlayableStreams"));
          setBuffering(false);
          return;
        }
        // Order streams by preferred quality if specified
        const prefQ = (prefs.preferredQuality || "").toLowerCase();
        const sorted = res.streams.slice().sort((a, b) => {
          if (!prefQ || prefQ === "auto") return 0;
          const am = a.quality.toLowerCase().indexOf(prefQ) >= 0 ? 0 : 1;
          const bm = b.quality.toLowerCase().indexOf(prefQ) >= 0 ? 0 : 1;
          return am - bm;
        });
        setStreams(sorted);

        const mappedSubs = await prepareSubtitles(res.subtitles || [], () => cancelled);
        if (!cancelled) {
          setSubtitles(mappedSubs);
          if (prefs.preferredSubtitleLang !== "off" && mappedSubs.length > 0) {
            const langMatchIdx = mappedSubs.findIndex(
              (s) => s.language.toLowerCase().indexOf(prefs.preferredSubtitleLang.toLowerCase()) >= 0
            );
            setActiveSubIdx(langMatchIdx >= 0 ? langMatchIdx : 0);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : t("playbackError"));
          setBuffering(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [session]);

  useEffect(() => {
    if (!session || streams.length === 0) return;
    const stream = streams[activeStreamIdx] || streams[0];
    const video = videoRef.current;
    if (!video || !stream) return;

    let cancelled = false;
    setErrorMsg(null);
    setBuffering(true);

    const destroyPlayback = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      setHlsSubtitles([]);
      setHlsAudioTracks([]);
      setActiveHlsSubIdx(-1);
      setActiveAudioIdx(0);
      video.pause();
      video.onerror = null;
      video.onloadedmetadata = null;
      video.removeAttribute("src");
      video.load();
    };

    const failOrAdvance = (reason: string) => {
      if (cancelled) return;
      if (activeStreamIdx + 1 < streams.length) {
        setErrorMsg(t("tryingNextServer"));
        setActiveStreamIdx((idx) => idx + 1);
      } else {
        setErrorMsg(`${t("playbackError")}: ${reason}`);
        setBuffering(false);
      }
    };

    destroyPlayback();
    videoSeek.current = createVideoSeek(video, seconds => {
      setCurrentSec(seconds);
      progressRef.current.currentMs = seconds * 1000;
    });

    tvApi
      .registerProxyStream(stream.url, stream.headers || {})
      .then(async (proxiedUrl) => {
        if (cancelled) return;
        proxyPort.current = Number(new URL(proxiedUrl).port);
        const formatKey = JSON.stringify([stream.url, stream.format, stream.headers]);
        const isHls = formatCache.current.get(formatKey) ?? await detectHlsThroughProxy(stream, proxiedUrl);
        if (cancelled) return;
        formatCache.current.set(formatKey, isHls);
        const useHls = isHls && Hls.isSupported();
        if (cancelled) return;
        const resumeMs = generation ? progressRef.current.currentMs || session.resumePositionMs : session.resumePositionMs;
        const startSec = resumeMs > 1500 ? resumeMs / 1000 : 0;

        if (useHls) {
          const startHls = (enableWorker: boolean) => {
            let networkRecoveryCount = 0;
            let mediaRecoveryCount = 0;
            let hls: Hls;
            try {
              hls = new Hls({
                enableWorker,
                lowLatencyMode: false,
                maxBufferLength: 15,
                maxMaxBufferLength: 30,
                backBufferLength: 10,
                startPosition: startSec,
              });
            } catch {
              if (enableWorker) {
                startHls(false);
                return;
              }
              failOrAdvance("HLS initialization failed");
              return;
            }
            hlsRef.current = hls;
            hls.loadSource(proxiedUrl);
            hls.attachMedia(video);
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (!cancelled) {
                setBuffering(false);
                void video.play().catch(() => {});
              }
            });
            hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_ev, data) => {
              if (cancelled) return;
              const tracks = (data.audioTracks || []).map((tr, idx) => ({
                id: typeof tr.id === "number" ? tr.id : idx,
                label: tr.name || tr.lang || `Audio ${idx + 1}`,
                language: tr.lang || "",
              }));
              setHlsAudioTracks(tracks);
              const currentIdx = tracks.findIndex((tr) => tr.id === hls.audioTrack);
              setActiveAudioIdx(currentIdx >= 0 ? currentIdx : 0);
            });
            hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_ev, data) => {
              if (cancelled) return;
              const tracks = (data.subtitleTracks || []).map((tr, idx) => ({
                id: typeof tr.id === "number" ? tr.id : idx,
                label: tr.name || tr.lang || `Track ${idx + 1}`,
                language: tr.lang || "",
              }));
              setHlsSubtitles(tracks);
              if (prefs.preferredSubtitleLang !== "off" && tracks.length > 0) {
                setActiveSubIdx((prevExt) => {
                  if (prevExt >= 0) return prevExt;
                  const langMatchIdx = tracks.findIndex(
                    (tr) =>
                      tr.language.toLowerCase().indexOf(prefs.preferredSubtitleLang.toLowerCase()) >= 0
                  );
                  if (langMatchIdx >= 0) {
                    setActiveHlsSubIdx(langMatchIdx);
                  }
                  return prevExt;
                });
              }
            });
            hls.on(Hls.Events.ERROR, (_ev, data) => {
              if (data.fatal) {
                if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveryCount < 2) {
                  networkRecoveryCount += 1;
                  hls.startLoad();
                  return;
                }
                if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryCount < 2) {
                  mediaRecoveryCount += 1;
                  hls.recoverMediaError();
                  return;
                }
                hls.destroy();
                hlsRef.current = null;
                if (enableWorker && data.details === Hls.ErrorDetails.INTERNAL_EXCEPTION) {
                  startHls(false);
                  return;
                }
                failOrAdvance(data.details || "HLS fatal error");
              }
            });
          };
          const allowWorker = typeof window !== "undefined" && window.location.protocol !== "file:";
          startHls(allowWorker);
        } else {
          video.src = proxiedUrl;
          video.onloadedmetadata = () => {
            if (startSec > 0 && Number.isFinite(video.duration)) {
              video.currentTime = Math.min(startSec, Math.max(0, video.duration - 2));
            }
            setBuffering(false);
            void video.play().catch(() => {});
          };
          video.onerror = () => {
            const mediaErr = video.error?.message || `Code ${video.error?.code || "unknown"}`;
            failOrAdvance(mediaErr);
          };
        }
      })
      .catch((err) => {
        failOrAdvance(err instanceof Error ? err.message : "Proxy failed");
      });

    return () => {
      cancelled = true;
      videoSeek.current?.dispose();
      videoSeek.current = null;
      destroyPlayback();
    };
  }, [session, streams, activeStreamIdx, generation]);

  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls) return;
    if (activeSubIdx < 0 && activeHlsSubIdx >= 0 && hlsSubtitles[activeHlsSubIdx]) {
      hls.subtitleTrack = hlsSubtitles[activeHlsSubIdx].id;
    } else {
      hls.subtitleTrack = -1;
    }
  }, [activeSubIdx, activeHlsSubIdx, hlsSubtitles]);

  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || hlsAudioTracks.length <= 1) return;
    const track = hlsAudioTracks[activeAudioIdx];
    if (track) {
      hls.audioTrack = track.id;
    }
  }, [activeAudioIdx, hlsAudioTracks]);

  useEffect(() => {
    if (!session) return;
    let saved = -1;
    const persistNow = (checkpoint = false) => {
      const { currentMs, durationMs } = progressRef.current;
      if (currentMs <= 0 || (checkpoint && saved === currentMs)) return;
      const completed = durationMs > 0 && currentMs / durationMs >= 0.92;
      void tvApi
        .saveWatchProgress({
          mediaId: session.mediaId,
          sourceId: session.sourceId,
          type: session.mediaType,
          title: session.title,
          posterUrl: session.posterUrl || null,
          seasonNumber: session.seasonNumber ?? null,
          episodeNumber: session.episodeNumber ?? null,
          positionMs: Math.floor(currentMs),
          durationMs: Math.floor(durationMs),
          updatedAt: Date.now(),
          isCompleted: completed,
        }, checkpoint)
        .then(() => { saved = currentMs; })
        .catch(() => {});
    };

    const timer = window.setInterval(() => persistNow(true), 10000);
    return () => {
      window.clearInterval(timer);
      persistNow();
    };
  }, [session]);

  useEffect(() => {
    if (!session) return;
    bumpHud();
    const togglePlayPause = () => {
      const v = videoRef.current;
      if (!v) return;
      if (v.paused) void v.play().catch(() => {});
      else v.pause();
      bumpHud();
    };
    const seekBy = (deltaSec: number) => {
      videoSeek.current?.seek(deltaSec, true);
      bumpHud();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.keyCode === TV_KEYS.BACK || e.key === "Escape" || e.key === "Backspace") {
        e.preventDefault();
        e.stopPropagation();
        closePlayer();
        return;
      }
      if (e.keyCode === TV_KEYS.STOP) {
        e.preventDefault();
        e.stopPropagation();
        closePlayer();
        return;
      }
      if (
        e.keyCode === TV_KEYS.PLAY ||
        e.keyCode === TV_KEYS.PAUSE ||
        e.keyCode === TV_KEYS.PLAY_PAUSE ||
        e.key === " "
      ) {
        e.preventDefault();
        e.stopPropagation();
        togglePlayPause();
        return;
      }
      if (e.keyCode === TV_KEYS.FAST_FORWARD) {
        e.preventDefault();
        e.stopPropagation();
        seekBy(15);
        return;
      }
      if (e.keyCode === TV_KEYS.REWIND) {
        e.preventDefault();
        e.stopPropagation();
        seekBy(-15);
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        if (hudVisibleRef.current && document.activeElement?.closest(".tv-player-hud")) {
          bumpHud();
          if (!moveSpatialFocus("left", ".tv-player-hud")) seekBy(-10);
        } else {
          seekBy(-10);
        }
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        if (hudVisibleRef.current && document.activeElement?.closest(".tv-player-hud")) {
          bumpHud();
          if (!moveSpatialFocus("right", ".tv-player-hud")) seekBy(10);
        } else {
          seekBy(10);
        }
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        bumpHud();
        const moved = moveSpatialFocus(
          e.key === "ArrowUp" ? "up" : "down",
          ".tv-player-hud"
        );
        if (!moved) {
          const playBtn = document.querySelector<HTMLElement>("[data-tv-player-play='true']");
          if (playBtn) setTvFocus(playBtn);
        }
      } else if (e.key === "Enter") {
        if (!hudVisibleRef.current) {
          e.preventDefault();
          e.stopPropagation();
          togglePlayPause();
          const playBtn = document.querySelector<HTMLElement>("[data-tv-player-play='true']");
          if (playBtn) setTvFocus(playBtn);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current);
      clearTvFocus();
    };
  }, [session, closePlayer]);

  if (!session) return null;
  const pct = durationSec > 0 ? (currentSec / durationSec) * 100 : 0;
  const activeStream = streams[activeStreamIdx];

  const handleSearchExternalSubtitles = async () => {
    setSearchingSubs(true);
    try {
      const tracks = await tvApi.searchExternalSubtitles({
        title: session.title,
        mediaType: session.mediaType,
        season: session.seasonNumber ?? null,
        episode: session.episodeNumber ?? null,
        anilistId: session.externalIds?.anilistId ?? null,
        imdbId: session.externalIds?.imdbId ?? null,
        lang: prefs.preferredSubtitleLang === "off" ? "tr" : prefs.preferredSubtitleLang,
      });
      const existingUrls = new Set(subtitles.map((s) => s.url));
      const added = await prepareSubtitles(tracks.slice(0, 6).filter(sub => !existingUrls.has(sub.url)));
      if (added.length > 0) {
        setSubtitles((prev) => {
          const next = [...prev, ...added];
          if (activeSubIdx < 0) setActiveSubIdx(prev.length);
          return next;
        });
      }
    } finally {
      setSearchingSubs(false);
    }
  };

  const switchEpisode = (ep: NonNullable<typeof nextEp>) => {
    openPlayer({
      ...session,
      seasonNumber: ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      episodeTitle: ep.title,
      resumePositionMs: 0,
    });
  };

  return (
    <div className="tv-player-backdrop" onMouseMove={bumpHud}>
      <style>{`
        .tv-player-video::cue {
          font-size: ${prefs.subtitleAppearance.fontSizeSp}px;
          color: ${argbToCssColor(prefs.subtitleAppearance.textColorArgb)};
          background-color: ${argbToCssColor(prefs.subtitleAppearance.backgroundColorArgb)};
        }
      `}</style>
      <video
        ref={videoRef}
        className="tv-player-video"
        playsInline
        crossOrigin="anonymous"
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => {
          if (playStart.current) {
            timings.play = Math.round(now() - playStart.current);
            playStart.current = 0;
          }
          setBuffering(false);
        }}
        onTimeUpdate={() => {
          const v = videoRef.current;
          if (!v || videoSeek.current?.pending || v.seeking) return;
          setCurrentSec(v.currentTime || 0);
          progressRef.current.currentMs = (v.currentTime || 0) * 1000;
        }}
        onDurationChange={() => {
          const v = videoRef.current;
          if (!v) return;
          const dur = Number.isFinite(v.duration) ? v.duration : 0;
          setDurationSec(dur);
          progressRef.current.durationMs = dur * 1000;
        }}
      >
        {activeSubIdx >= 0 && subtitles[activeSubIdx] && (
          <track
            kind="subtitles"
            src={subtitles[activeSubIdx].proxiedUrl}
            srcLang={subtitles[activeSubIdx].language || "en"}
            label={subtitles[activeSubIdx].label || "Subtitle"}
            default
          />
        )}
      </video>

      {(buffering || errorMsg) && (
        <div
          style={{
            position: "fixed",
            zIndex: 51,
            maxWidth: 680,
            padding: "16px 24px",
            borderRadius: 12,
            backgroundColor: "rgba(10, 14, 23, 0.92)",
            border: "1px solid var(--tv-border-strong)",
            fontSize: 17,
            color: errorMsg ? "#fda4af" : "var(--tv-text)",
          }}
        >
          {errorMsg || t("buffering")}
        </div>
      )}

      <div className={`tv-player-hud${hudVisible ? "" : " hidden"}`}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <button
              type="button"
              data-tv-focusable="true"
              className="tv-btn"
              onClick={closePlayer}
            >
              <ArrowLeft size={18} />
              <span>{t("back")}</span>
            </button>
            <div>
              <div style={{ fontSize: 22, fontWeight: 700 }}>{session.title}</div>
              {session.episodeNumber != null && (
                <div style={{ fontSize: 14, color: "var(--tv-text-muted)" }}>
                  S{session.seasonNumber ?? 1}E{session.episodeNumber}
                  {session.episodeTitle ? ` · ${session.episodeTitle}` : ""}
                </div>
              )}
            </div>
          </div>
          {activeStream && (
            <div style={{ fontSize: 14, color: "var(--tv-text-muted)" }}>
              {activeStream.serverName} · {activeStream.quality}
            </div>
          )}
        </div>

        <div>
          <div className="tv-seek-track">
            <div className="tv-seek-fill" style={{ width: `${Math.min(100, pct)}%` }} />
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 14,
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {prevEp && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  className="tv-btn"
                  onClick={() => switchEpisode(prevEp)}
                >
                  <ChevronLeft size={18} />
                  <span>{t("prevEpisode")}</span>
                </button>
              )}

              <button
                type="button"
                data-tv-focusable="true"
                className="tv-btn"
                onClick={() => {
                  videoSeek.current?.seek(-10, true);
                  bumpHud();
                }}
              >
                <RotateCcw size={18} />
                <span>-10s</span>
              </button>

              <button
                type="button"
                data-tv-focusable="true"
                data-tv-player-play="true"
                className="tv-btn tv-btn-primary"
                onClick={() => {
                  const v = videoRef.current;
                  if (!v) return;
                  if (v.paused) void v.play().catch(() => {});
                  else v.pause();
                  bumpHud();
                }}
              >
                {paused ? <Play size={18} /> : <Pause size={18} />}
              </button>

              <button
                type="button"
                data-tv-focusable="true"
                className="tv-btn"
                onClick={() => {
                  videoSeek.current?.seek(10, true);
                  bumpHud();
                }}
              >
                <RotateCw size={18} />
                <span>+10s</span>
              </button>

              {nextEp && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  className="tv-btn"
                  onClick={() => switchEpisode(nextEp)}
                >
                  <span>{t("nextEpisode")}</span>
                  <ChevronRight size={18} />
                </button>
              )}

              {streams.length > 1 && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  className="tv-btn"
                  onClick={() => {
                    setActiveStreamIdx((idx) => (idx + 1) % streams.length);
                    bumpHud();
                  }}
                >
                  <Server size={18} />
                  <span>
                    {t("servers")} ({activeStreamIdx + 1}/{streams.length})
                  </span>
                </button>
              )}

              {hlsAudioTracks.length > 1 && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  className="tv-btn"
                  onClick={() => {
                    setActiveAudioIdx((idx) => (idx + 1) % hlsAudioTracks.length);
                    bumpHud();
                  }}
                >
                  <Volume2 size={18} />
                  <span>
                    {hlsAudioTracks[activeAudioIdx]?.label || `Audio ${activeAudioIdx + 1}`}
                  </span>
                </button>
              )}

              {(subtitles.length > 0 || hlsSubtitles.length > 0) && (
                <button
                  type="button"
                  data-tv-focusable="true"
                  className="tv-btn"
                  onClick={() => {
                    if (activeSubIdx >= 0) {
                      if (activeSubIdx + 1 < subtitles.length) {
                        setActiveSubIdx(activeSubIdx + 1);
                      } else if (hlsSubtitles.length > 0) {
                        setActiveSubIdx(-1);
                        setActiveHlsSubIdx(0);
                      } else {
                        setActiveSubIdx(-1);
                        setActiveHlsSubIdx(-1);
                      }
                    } else if (activeHlsSubIdx >= 0) {
                      if (activeHlsSubIdx + 1 < hlsSubtitles.length) {
                        setActiveHlsSubIdx(activeHlsSubIdx + 1);
                      } else {
                        setActiveHlsSubIdx(-1);
                      }
                    } else if (subtitles.length > 0) {
                      setActiveSubIdx(0);
                    } else if (hlsSubtitles.length > 0) {
                      setActiveHlsSubIdx(0);
                    }
                    bumpHud();
                  }}
                >
                  <Subtitles size={18} />
                  <span>
                    {activeSubIdx >= 0
                      ? subtitles[activeSubIdx].label || subtitles[activeSubIdx].language
                      : activeHlsSubIdx >= 0 && hlsSubtitles[activeHlsSubIdx]
                      ? `${hlsSubtitles[activeHlsSubIdx].label} (HLS)`
                      : t("subtitleOff")}
                  </span>
                </button>
              )}

              <button
                type="button"
                data-tv-focusable="true"
                className="tv-btn"
                disabled={searchingSubs}
                onClick={() => void handleSearchExternalSubtitles()}
              >
                <Search size={16} />
                <span>{t("searchExternalSubtitles")}</span>
              </button>
            </div>

            <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 600 }}>
              {formatTime(currentSec)} / {formatTime(durationSec)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
