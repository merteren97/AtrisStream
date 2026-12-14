import { measureFocus, now } from "./performance";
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
  const start = now();
  const active = document.activeElement;
  // A horizontal rail already encodes the order in the DOM.
  if (active instanceof HTMLElement && scope.contains(active) && active.parentElement?.classList.contains("tv-row")
      && (direction === "left" || direction === "right")) {
    const next = direction === "right" ? active.nextElementSibling : active.previousElementSibling;
    if (next && isVisibleFocusable(next) && next.dataset.tvFocusable === "true") {
      setTvFocus(next);
      measureFocus(start);
      return true;
    }
  }

  // For adjacent catalog rails only inspect the destination row. Other
  // layouts (grids, drawers, mixed controls) retain geometric navigation.
  if (active instanceof HTMLElement && scope.contains(active) && active.classList.contains("tv-card")
      && active.parentElement?.classList.contains("tv-row") && (direction === "up" || direction === "down")) {
    const section = active.closest(".tv-section");
    const neighbor = direction === "up" ? section?.previousElementSibling : section?.nextElementSibling;
    const row = neighbor?.querySelector<HTMLElement>(":scope > .tv-row");
    if (row && scope.contains(row)) {
      const current = active.getBoundingClientRect();
      let distance = Infinity;
      let nearest: HTMLElement | null = null;
      for (const tile of Array.from(row.querySelectorAll<HTMLElement>(".tv-card:not(:disabled)"))) {
        if (tile.dataset.tvFocusable !== "true" || tile.getAttribute("aria-disabled") === "true") continue;
        const rect = tile.getBoundingClientRect();
        const dx = Math.abs(rect.left + rect.width / 2 - current.left - current.width / 2);
        if (rect.width && rect.height && dx < distance) {
          nearest = tile;
          distance = dx;
        }
      }
      if (nearest) {
        setTvFocus(nearest);
        measureFocus(start);
        return true;
      }
    }
  }

  const bounds = new Map<HTMLElement, DOMRect>();
  scope.querySelectorAll<HTMLElement>("[data-tv-focusable='true']").forEach(el => {
    if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") return;
    const rect = el.getBoundingClientRect();
    if (rect.width && rect.height) bounds.set(el, rect);
  });
  const all = Array.from(bounds.keys());
  if (!all.length) return false;
  const current = active instanceof HTMLElement && bounds.has(active) ? active : all[0];
  const curRect = bounds.get(current)!;
  const cx = curRect.left + curRect.width / 2;
  const cy = curRect.top + curRect.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < all.length; i += 1) {
    const cand = all[i];
    if (cand === current) continue;
    const r = bounds.get(cand)!;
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
    measureFocus(start);
    return true;
  }
  return false;
}
