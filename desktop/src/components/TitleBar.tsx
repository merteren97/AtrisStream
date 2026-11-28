import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Clapperboard, Copy, Minus, Square, X } from "lucide-react";

const isTauriEnv = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function TitleBar() {
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== "undefined" && document.fullscreenElement != null
  );

  useEffect(() => {
    const syncFullscreen = async () => {
      const domFs = document.fullscreenElement != null;
      if (!isTauriEnv()) {
        setIsFullscreen(domFs);
        return;
      }
      try {
        const win = getCurrentWindow();
        const [winFs, max] = await Promise.all([
          win.isFullscreen(),
          win.isMaximized(),
        ]);
        setIsFullscreen(domFs || winFs);
        setIsMaximized(max);
      } catch {
        setIsFullscreen(domFs);
      }
    };

    void syncFullscreen();

    document.addEventListener("fullscreenchange", syncFullscreen);
    window.addEventListener("resize", syncFullscreen);

    let unlistenResize: (() => void) | undefined;
    if (isTauriEnv()) {
      getCurrentWindow()
        .onResized(() => {
          void syncFullscreen();
        })
        .then((fn) => {
          unlistenResize = fn;
        })
        .catch(() => {});
    }

    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      window.removeEventListener("resize", syncFullscreen);
      unlistenResize?.();
    };
  }, []);

  if (isFullscreen) return null;

  const handleMinimize = () => {
    if (!isTauriEnv()) return;
    void getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = async () => {
    if (!isTauriEnv()) return;
    try {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      setIsMaximized(await win.isMaximized());
    } catch {
      // ignore outside Tauri
    }
  };

  const handleClose = () => {
    if (!isTauriEnv()) return;
    void getCurrentWindow().close().catch(() => {});
  };

  return (
    <div className="z-[60] flex h-9 w-full shrink-0 select-none items-center justify-between border-b border-[#283347] bg-[#0E131C] pl-3">
      {/* Left branding */}
      <div
        data-tauri-drag-region
        onDoubleClick={() => void handleToggleMaximize()}
        className="flex items-center gap-2 pr-3"
      >
        <div className="flex h-5 w-5 items-center justify-center rounded-md bg-gradient-to-br from-[#38BDF8] to-[#818CF8] text-[#0B0E14]">
          <Clapperboard className="h-3.5 w-3.5" />
        </div>
        <span className="text-xs font-bold tracking-tight text-[#F8FAFC]">
          AtrisStream
        </span>
        <span className="rounded-md border border-[#283347] bg-[#141923] px-1.5 py-0.5 text-[10px] font-medium text-[#94A3B8]">
          v0.1.2
        </span>
      </div>

      {/* Middle draggable spacer */}
      <div
        data-tauri-drag-region
        onDoubleClick={() => void handleToggleMaximize()}
        className="h-full flex-1"
      />

      {/* Right window controls */}
      <div className="flex h-full shrink-0 items-center">
        <button
          type="button"
          onClick={handleMinimize}
          aria-label="Minimize"
          className="flex h-full w-11 items-center justify-center text-[#94A3B8] transition-colors hover:bg-[#1C2331] hover:text-[#F8FAFC]"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          aria-label={isMaximized ? "Restore" : "Maximize"}
          className="flex h-full w-11 items-center justify-center text-[#94A3B8] transition-colors hover:bg-[#1C2331] hover:text-[#F8FAFC]"
        >
          {isMaximized ? (
            <Copy className="h-3 w-3" />
          ) : (
            <Square className="h-3 w-3" />
          )}
        </button>
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close"
          className="flex h-full w-11 items-center justify-center text-[#94A3B8] transition-colors hover:bg-rose-500/20 hover:text-rose-400"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
