type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

// One controller per media resource. Times here are seconds, as in HTMLMediaElement.
export function createVideoSeek(
  video: HTMLVideoElement,
  onSettled: (seconds: number) => void,
  holdPlayback = false,
) {
  let target: number | null = null;
  let queued = false;
  let resume = false;
  let forceRetried = false;
  let delay: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let resumeWait: ReturnType<typeof setTimeout> | undefined;
  let frameSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let frameCallbackHandle: number | undefined;
  let onResumeReady: (() => void) | undefined;

  function clearFrameSettle() {
    clearTimeout(frameSettleTimer);
    frameSettleTimer = undefined;
    if (frameCallbackHandle !== undefined) {
      const rvfcVideo = video as VideoWithFrameCallback;
      try {
        rvfcVideo.cancelVideoFrameCallback?.(frameCallbackHandle);
      } catch {
        // ignore cancel errors on detached elements
      }
      frameCallbackHandle = undefined;
    }
  }

  function clearResumeWait() {
    clearTimeout(resumeWait);
    resumeWait = undefined;
    clearFrameSettle();
    if (onResumeReady) {
      video.removeEventListener("canplay", onResumeReady);
      video.removeEventListener("canplaythrough", onResumeReady);
      video.removeEventListener("play", clearResumeWait);
      video.removeEventListener("ended", clearResumeWait);
      onResumeReady = undefined;
    }
  }

  function reset() {
    clearTimeout(delay);
    clearTimeout(watchdog);
    clearResumeWait();
    delay = watchdog = undefined;
    target = null;
    queued = resume = forceRetried = false;
  }

  function startPlaybackNow() {
    clearResumeWait();
    if (!video.paused || video.ended || video.error || video.seeking) return;
    void video.play().catch(() => {});
  }

  function scheduleSyncedResume() {
    if (!video.paused || video.ended || video.error || video.seeking) return;
    const rvfcVideo = video as VideoWithFrameCallback;
    // On iOS WKWebView (Safari 15.4+), separate-audio HLS seeked can report readyState >= 3
    // from audio buffers before the post-seek video keyframe is composited. Waiting for one
    // decoded video frame (bounded by a 160ms settle timer) keeps AVPlayer's A/V clock aligned.
    if (holdPlayback && typeof rvfcVideo.requestVideoFrameCallback === "function") {
      clearFrameSettle();
      const complete = () => {
        clearFrameSettle();
        startPlaybackNow();
      };
      try {
        frameCallbackHandle = rvfcVideo.requestVideoFrameCallback(complete);
      } catch {
        frameCallbackHandle = undefined;
      }
      frameSettleTimer = setTimeout(complete, 160);
      return;
    }
    startPlaybackNow();
  }

  function resumeWhenReady() {
    if (!video.paused || video.ended || video.error || video.seeking) return;
    if (video.readyState >= 3) {
      scheduleSyncedResume();
      return;
    }
    const start = () => {
      clearTimeout(resumeWait);
      resumeWait = undefined;
      if (onResumeReady) {
        video.removeEventListener("canplay", onResumeReady);
        video.removeEventListener("canplaythrough", onResumeReady);
        onResumeReady = undefined;
      }
      scheduleSyncedResume();
    };
    const onReady = () => {
      if (video.readyState >= 3) start();
    };
    const onSafetyTimeout = () => {
      resumeWait = undefined;
      if (!video.paused || video.ended || video.error) {
        clearResumeWait();
        return;
      }
      // Only force-resume when we have frame data and are no longer seeking;
      // otherwise re-check every 1s (while still listening for canplay/canplaythrough)
      // so audio never runs ahead and slow seeks never stall permanently at readyState === 2.
      if (video.readyState >= 2 && !video.seeking) {
        start();
      } else {
        resumeWait = setTimeout(onSafetyTimeout, 1_000);
      }
    };
    onResumeReady = onReady;
    video.addEventListener("canplay", onReady);
    video.addEventListener("canplaythrough", onReady);
    video.addEventListener("play", clearResumeWait);
    video.addEventListener("ended", clearResumeWait);
    // Extended safety timeout so GOP decode can finish before any forced resume.
    resumeWait = setTimeout(onSafetyTimeout, 3_500);
  }

  function finish(allowPlay = true) {
    const shouldPlay = allowPlay && resume && video.paused && !video.ended && !video.error;
    reset();
    // Call play before sampling paused when ready. If WebKit still needs future
    // data after seeked, wait briefly for canplay/readyState >= 3 so audio does
    // not race ahead of GOP video decoding.
    if (shouldPlay) resumeWhenReady();
    onSettled(video.currentTime);
  }

  function flush() {
    if (target === null || delay !== undefined || video.seeking) return;
    if (!queued || Math.abs(video.currentTime - target) < 0.001) {
      finish();
      return;
    }
    queued = false;
    try {
      // Keep WebKit's audio and video on hold through the final seeked event.
      if (holdPlayback && !video.paused) {
        resume = true;
        video.pause();
      }
      video.currentTime = target;
      if (target !== null && !video.seeking) finish();
    } catch {
      // An unseekable resource must not leave the controls stuck in a seek.
      finish();
    }
  }

  function seek(seconds: number, relative = false) {
    if (!Number.isFinite(seconds) || !video.readyState || video.error) return;
    clearResumeWait();
    const base = relative ? target ?? video.currentTime : 0;
    const max = Number.isFinite(video.duration) ? video.duration : Infinity;
    target = Math.max(0, Math.min(base + seconds, max));
    queued = true;
    forceRetried = false;
    clearTimeout(delay);
    clearTimeout(watchdog);
    // Recover if a decoder or resource transition drops the seeked event.
    // Never force play() while the element is still mid-seek, but retry a
    // queued user scrub target once instead of silently discarding it.
    watchdog = setTimeout(() => {
      watchdog = undefined;
      if (video.seeking) {
        if (queued && target !== null && !forceRetried) {
          forceRetried = true;
          queued = false;
          const retryTarget = target;
          try {
            if (holdPlayback && !video.paused) {
              resume = true;
              video.pause();
            }
            video.currentTime = retryTarget;
            if (!video.seeking) {
              finish();
              return;
            }
          } catch {
            finish(false);
            return;
          }
          watchdog = setTimeout(() => {
            watchdog = undefined;
            if (video.seeking) finish(false);
            else flush();
          }, 4_000);
          return;
        }
        finish(false);
      } else {
        flush();
      }
    }, 4_000);
    delay = undefined;
    if (relative) {
      delay = setTimeout(() => {
        delay = undefined;
        flush();
      }, holdPlayback ? 200 : 120);
    } else {
      flush();
    }
  }

  video.addEventListener("seeked", flush);
  video.addEventListener("error", reset);
  video.addEventListener("emptied", reset);
  return {
    seek,
    get pending() { return target !== null; },
    get holding() {
      return resume || onResumeReady !== undefined || frameSettleTimer !== undefined;
    },
    cancelResume() {
      resume = false;
      clearResumeWait();
    },
    dispose() {
      reset();
      video.removeEventListener("seeked", flush);
      video.removeEventListener("error", reset);
      video.removeEventListener("emptied", reset);
    },
  };
}
