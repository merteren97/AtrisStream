export const TV_KEYS = {
  BACK: 461,
  PLAY: 415,
  PAUSE: 19,
  STOP: 413,
  FAST_FORWARD: 417,
  REWIND: 412,
  PLAY_PAUSE: 10252,
};

export type Direction = "up" | "down" | "left" | "right";

function isVisibleFocusable(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function clearTvFocus(): void {
  const prev = document.querySelectorAll("[data-tv-focusable='true'].tv-focused");
  prev.forEach((n) => n.classList.remove("tv-focused"));
}

export function setTvFocus(el: HTMLElement | null): void {
  if (!el) return;
  clearTvFocus();
  el.classList.add("tv-focused");
  el.focus({ preventScroll: true });
  el.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });
}

export function ensureInitialTvFocus(scopeSelector = "#root"): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.dataset.tvFocusable === "true") {
    return;
  }
  const scope = document.querySelector(scopeSelector) || document;
  const preferred =
    scope.querySelector<HTMLElement>("[data-tv-autofocus='true']") ||
    scope.querySelector<HTMLElement>("[data-tv-focusable='true']");
  if (preferred && isVisibleFocusable(preferred)) {
    setTvFocus(preferred);
  }
}

export function moveSpatialFocus(direction: Direction, scopeSelector = "#root"): boolean {
  const scope = document.querySelector(scopeSelector) || document;
  const all = Array.from(scope.querySelectorAll("[data-tv-focusable='true']")).filter(
    isVisibleFocusable
  );
  if (all.length === 0) return false;

  const current =
    document.activeElement instanceof HTMLElement &&
    document.activeElement.dataset.tvFocusable === "true" &&
    all.indexOf(document.activeElement) >= 0
      ? document.activeElement
      : all[0];

  const curRect = current.getBoundingClientRect();
  const cx = curRect.left + curRect.width / 2;
  const cy = curRect.top + curRect.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < all.length; i += 1) {
    const cand = all[i];
    if (cand === current) continue;
    const r = cand.getBoundingClientRect();
    const tx = r.left + r.width / 2;
    const ty = r.top + r.height / 2;
    const dx = tx - cx;
    const dy = ty - cy;

    let primary = 0;
    let cross = 0;
    if (direction === "left") {
      if (dx >= -4) continue;
      primary = -dx;
      cross = Math.abs(dy);
    } else if (direction === "right") {
      if (dx <= 4) continue;
      primary = dx;
      cross = Math.abs(dy);
    } else if (direction === "up") {
      if (dy >= -4) continue;
      primary = -dy;
      cross = Math.abs(dx);
    } else {
      if (dy <= 4) continue;
      primary = dy;
      cross = Math.abs(dx);
    }

    const score = primary + cross * 2.2;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  if (best) {
    setTvFocus(best);
    return true;
  }
  return false;
}
