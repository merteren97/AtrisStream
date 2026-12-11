import { useEffect, useRef, useState } from "react";

interface UseMobileSwipeBackOptions {
  enabled: boolean;
  onBack: () => void;
}

export interface SwipeBackState {
  active: boolean;
  progress: number; // 0..1
  y: number;
}

const EDGE_THRESHOLD_PX = 30;
const TRIGGER_DISTANCE_PX = 72;

export function useMobileSwipeBack({
  enabled,
  onBack,
}: UseMobileSwipeBackOptions): SwipeBackState {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  const [state, setState] = useState<SwipeBackState>({
    active: false,
    progress: 0,
    y: 0,
  });

  useEffect(() => {
    if (!enabled) {
      setState({ active: false, progress: 0, y: 0 });
      return;
    }

    let tracking = false;
    let startX = 0;
    let startY = 0;
    let lastDx = 0;
    let lastDy = 0;
    let rafId = 0;

    const reset = () => {
      tracking = false;
      lastDx = 0;
      lastDy = 0;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setState((prev) => (prev.active ? { active: false, progress: 0, y: 0 } : prev));
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        reset();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [data-no-swipe-back]")) {
        return;
      }
      const touch = e.touches[0];
      if (touch.clientX > EDGE_THRESHOLD_PX) return;

      tracking = true;
      startX = touch.clientX;
      startY = touch.clientY;
      lastDx = 0;
      lastDy = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      lastDx = dx;
      lastDy = dy;

      // Cancel if vertical scroll dominates early
      if (Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx) * 0.9) {
        reset();
        return;
      }

      if (dx <= 10) return;

      const progress = Math.max(0, Math.min(1, dx / TRIGGER_DISTANCE_PX));
      const clampedY = Math.max(80, Math.min(window.innerHeight - 80, touch.clientY));
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          setState({ active: true, progress, y: clampedY });
        });
      }
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      const shouldTrigger =
        lastDx >= TRIGGER_DISTANCE_PX && Math.abs(lastDx) > Math.abs(lastDy) * 1.35;
      reset();
      if (shouldTrigger) {
        onBackRef.current();
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", reset, { passive: true });

    return () => {
      reset();
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", reset);
    };
  }, [enabled]);

  return state;
}
