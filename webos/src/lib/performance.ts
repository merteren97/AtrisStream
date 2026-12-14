// Only numeric measurements stay in memory. Never retain queries or media URLs.
export const timings = {
  ready: 0, calls: 0, hits: 0, focus: 0, frames: 0,
  home: 0, browse: 0, search: 0, streams: 0, play: 0,
};

export function now() {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}

export function measureFocus(started: number) {
  timings.focus = Math.round((now() - started) * 10) / 10;
  requestAnimationFrame(() => { timings.frames = Math.round(now() - started); });
}
