import { invoke } from "@tauri-apps/api/core";
import { isIOSRuntime } from "./platform";

export type OrientationMode = "portrait" | "player_auto" | "landscape";

declare global {
  interface Window {
    __atrisOrientation?: {
      setMode: (mode: OrientationMode) => void;
    };
  }
}

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function setOrientationMode(mode: OrientationMode): Promise<void> {
  if (typeof window === "undefined") {
    return;
  }

  if (typeof window.__atrisOrientation?.setMode === "function") {
    try {
      window.__atrisOrientation.setMode(mode);
    } catch {
      // Ignore bridge errors on unsupported environments
    }
    return;
  }

  if (isIOSRuntime() && isTauriRuntime()) {
    try {
      await invoke("set_orientation_mode", { mode });
    } catch {
      // Ignore if native command is unavailable
    }
    return;
  }

  if (typeof screen !== "undefined" && screen.orientation) {
    const orientationApi = screen.orientation as ScreenOrientation & {
      lock?: (orientation: "portrait" | "landscape") => Promise<void>;
      unlock?: () => void;
    };
    try {
      if (mode === "landscape" || mode === "portrait") {
        if (typeof orientationApi.lock === "function") {
          await orientationApi.lock(mode);
        }
      } else if (typeof orientationApi.unlock === "function") {
        orientationApi.unlock();
      }
    } catch {
      // Ignore Screen Orientation API errors on unsupported browsers/WebViews
    }
  }
}
