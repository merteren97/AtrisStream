import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowUpCircle, Copy, Minus, Square, X } from "lucide-react";
import { AtrisStreamLogo } from "./AtrisStreamLogo";
import { usePreferences } from "../hooks/usePreferences";

const isTauriEnv = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface TitleBarProps {
  hasUpdate?: boolean;
  updateVersion?: string;
  onOpenUpdateModal?: () => void;
}

export function TitleBar({
  hasUpdate = false,
  updateVersion,
  onOpenUpdateModal,
}: TitleBarProps) {
  const { prefs } = usePreferences();
  const [appVersion, setAppVersion] = useState<string>(
    () =>
      (import.meta as unknown as { env?: { VITE_APP_VERSION?: string } }).env
        ?.VITE_APP_VERSION ?? "0.2.3"
  );
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== "undefined" && document.fullscreenElement != null
  );

  useEffect(() => {
    if (!isTauriEnv()) return;

    getVersion()
      .then((ver) => {
        if (ver) setAppVersion(ver);
      })
      .catch(() => {});

    const syncWindowState = async () => {
      const domFs = document.fullscreenElement != null;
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

    void syncWindowState();

    document.addEventListener("fullscreenchange", syncWindowState);
    window.addEventListener("resize", syncWindowState);

    let disposed = false;
    let unlistenResize: (() => void) | undefined;
    getCurrentWindow()
      .onResized(() => {
        void syncWindowState();
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenResize = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      document.removeEventListener("fullscreenchange", syncWindowState);
      window.removeEventListener("resize", syncWindowState);
      unlistenResize?.();
    };
  }, []);

  useEffect(() => {
    if (isTauriEnv()) return;
    const syncDomFullscreen = () => {
      setIsFullscreen(document.fullscreenElement != null);
    };
    document.addEventListener("fullscreenchange", syncDomFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", syncDomFullscreen);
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
    <header className="z-[60] flex h-9 w-full shrink-0 select-none items-center border-b border-white/[0.08] bg-[#0B0C10] pl-3">
      {/* Full drag region covering branding and spacer */}
      <div
        data-tauri-drag-region
        onDoubleClick={() => void handleToggleMaximize()}
        className="flex h-full min-w-0 flex-1 items-center gap-2"
      >
        <AtrisStreamLogo
          themeId={prefs.accentTheme}
          showTile
          className="pointer-events-none h-5 w-5 shrink-0 rounded-md"
        />
        <span className="pointer-events-none truncate text-xs font-bold tracking-tight text-[#F8FAFC]">
          AtrisStream
        </span>
        <span className="pointer-events-none shrink-0 rounded-md border border-white/[0.08] bg-[#111318] px-1.5 py-0.5 text-[10px] font-medium text-[#8B95A7]">
          v{appVersion}
        </span>
        {hasUpdate && onOpenUpdateModal && (
          <button
            type="button"
            onClick={onOpenUpdateModal}
            title={
              updateVersion
                ? `Update available: v${updateVersion}`
                : "Update available"
            }
            aria-label={
              updateVersion
                ? `Update available: v${updateVersion}`
                : "Update available"
            }
            className="pointer-events-auto ml-1 flex shrink-0 items-center gap-1 rounded-[7px] border border-[var(--accent-ice)]/[0.36] bg-[var(--accent-ice)]/[0.13] px-1.5 py-0.5 text-[10px] font-semibold text-[#E0F2FE] transition-colors hover:bg-[var(--accent-ice)]/[0.22]"
          >
            <ArrowUpCircle className="h-3 w-3 text-[var(--accent-ice)]" />
            <span>{updateVersion ? `v${updateVersion}` : "Update"}</span>
          </button>
        )}
      </div>

      {/* Right window controls */}
      <div className="flex h-full shrink-0 items-center">
        <button
          type="button"
          onClick={handleMinimize}
          title="Minimize"
          aria-label="Minimize"
          className="flex h-full w-11 items-center justify-center text-[#8B95A7] transition-colors hover:bg-[#171A21] hover:text-[#F8FAFC]"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          title={isMaximized ? "Restore" : "Maximize"}
          aria-label={isMaximized ? "Restore" : "Maximize"}
          className="flex h-full w-11 items-center justify-center text-[#8B95A7] transition-colors hover:bg-[#171A21] hover:text-[#F8FAFC]"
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
          title="Close"
          aria-label="Close"
          className="flex h-full w-11 items-center justify-center text-[#8B95A7] transition-colors hover:bg-[#E81123] hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
