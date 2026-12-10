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
  }
}
