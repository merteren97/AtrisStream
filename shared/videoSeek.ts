// One controller per media resource. Times here are seconds, as in HTMLMediaElement.
export function createVideoSeek(
  video: HTMLVideoElement,
  onSettled: (seconds: number) => void,
  holdPlayback = false,
) {
  let target: number | null = null;
  let queued = false;
  let resume = false;
  let delay: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(delay);
    clearTimeout(watchdog);
    delay = watchdog = undefined;
    target = null;
    queued = resume = false;
  }

  function finish() {
    const shouldPlay = resume && video.paused && !video.ended && !video.error;
    reset();
    // Call play before sampling paused. If WebKit denies playback the UI
    // stays paused and the next user action can retry without losing position.
    if (shouldPlay) void video.play().catch(() => {});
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
    const base = relative ? target ?? video.currentTime : 0;
    const max = Number.isFinite(video.duration) ? video.duration : Infinity;
    target = Math.max(0, Math.min(base + seconds, max));
    queued = true;
    clearTimeout(delay);
    clearTimeout(watchdog);
    // Recover if a decoder or resource transition drops the seeked event.
    watchdog = setTimeout(() => {
      if (video.seeking) finish();
      else flush();
    }, 10_000);
    delay = undefined;
    if (relative) {
      delay = setTimeout(() => {
        delay = undefined;
        flush();
      }, holdPlayback ? 180 : 120);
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
    get holding() { return resume; },
    cancelResume() { resume = false; },
    dispose() {
      reset();
      video.removeEventListener("seeked", flush);
      video.removeEventListener("error", reset);
      video.removeEventListener("emptied", reset);
    },
  };
}
