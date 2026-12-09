import { useEffect, useRef } from "react";
import { create } from "zustand";
import { isMobileOS } from "../lib/platform";
import { api } from "../lib/tauri";
import type {
  UpdateCheckResult,
  UpdateInstallOutcome,
  UpdateProgressEvent,
} from "../types/models";

const AUTO_CHECK_KEY = "atris_auto_check_updates";
const DISMISSED_VERSION_KEY = "atris_dismissed_update_version";

function readAutoCheckPref(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_CHECK_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

function readDismissedVersion(): string | null {
  try {
    return localStorage.getItem(DISMISSED_VERSION_KEY);
  } catch {
    return null;
  }
}

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "up_to_date"
  | "downloading"
  | "verifying"
  | "installing"
  | "installed"
  | "error";

export interface TvPushState {
  state: "idle" | "pushing" | "success" | "error";
  message?: string;
}

interface UpdaterStore {
  status: UpdaterStatus;
  updateInfo: UpdateCheckResult | null;
  progress: UpdateProgressEvent | null;
  installOutcome: UpdateInstallOutcome | null;
  error: string | null;
  modalOpen: boolean;
  autoCheckUpdates: boolean;
  dismissedVersion: string | null;
  lastCheckedAt: number | null;
  tvPushStatus: Record<string, TvPushState>;

  setAutoCheckUpdates: (enabled: boolean) => void;
  setProgress: (event: UpdateProgressEvent) => void;
  checkForUpdates: (manual?: boolean) => Promise<UpdateCheckResult | null>;
  installUpdate: () => Promise<void>;
  pushToTv: (deviceId: string) => Promise<void>;
  openModal: () => void;
  closeModal: () => void;
  dismissVersion: () => void;
}

export const useUpdaterStore = create<UpdaterStore>((set, get) => ({
  status: "idle",
  updateInfo: null,
  progress: null,
  installOutcome: null,
  error: null,
  modalOpen: false,
  autoCheckUpdates: readAutoCheckPref(),
  dismissedVersion: readDismissedVersion(),
  lastCheckedAt: null,
  tvPushStatus: {},

  setAutoCheckUpdates: (enabled) => {
    try {
      localStorage.setItem(AUTO_CHECK_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ autoCheckUpdates: enabled });
  },

  setProgress: (event) => {
    if (event.target === "tv" || event.stage === "pushing_tv") {
      return;
    }
    const nextStatus: UpdaterStatus =
      event.stage === "downloading"
        ? "downloading"
        : event.stage === "verifying"
          ? "verifying"
          : event.stage === "installing"
            ? "installing"
            : event.stage === "error"
              ? "error"
              : get().status;
    set({
      progress: event,
      status: nextStatus,
      ...(event.stage === "error"
        ? { error: event.message || get().error || "Update failed." }
        : {}),
    });
  },

  checkForUpdates: async (manual = false) => {
    const current = get().status;
    if (
      current === "checking" ||
      current === "downloading" ||
      current === "verifying" ||
      current === "installing"
    ) {
      return get().updateInfo;
    }

    set({ status: "checking", error: null });
    try {
      const result = await api.checkForUpdates();
      const dismissed = get().dismissedVersion;
      const shouldOpen =
        result.updateAvailable &&
        (manual || dismissed !== result.latestVersion);

      set({
        status: result.updateAvailable ? "available" : "up_to_date",
        updateInfo: result,
        lastCheckedAt: Date.now(),
        modalOpen: shouldOpen ? true : get().modalOpen,
      });
      return result;
    } catch (err) {
      set({
        status: manual ? "error" : get().status === "checking" ? "idle" : get().status,
        error: manual ? String(err) : null,
      });
      return null;
    }
  },

  installUpdate: async () => {
    const current = get().status;
    if (
      current === "downloading" ||
      current === "verifying" ||
      current === "installing" ||
      current === "installed"
    ) {
      return;
    }

    const info = get().updateInfo;
    if (!info?.desktopAsset) {
      set({
        status: "error",
        error: "No desktop installer asset available for this platform.",
      });
      return;
    }

    set({
      status: "downloading",
      error: null,
      progress: {
        stage: "downloading",
        downloadedBytes: 0,
        totalBytes: info.desktopAsset.size || null,
        percent: 0,
        message: `Downloading ${info.desktopAsset.fileName}...`,
      },
    });

    try {
      const outcome = await api.downloadAndInstallUpdate(
        info.desktopAsset,
        info.latestVersion
      );
      set({
        status: "installed",
        installOutcome: outcome,
      });
    } catch (err) {
      set({
        status: "error",
        error: String(err),
      });
    }
  },

  pushToTv: async (deviceId) => {
    const info = get().updateInfo;
    if (!info?.androidTvAsset) {
      set((s) => ({
        tvPushStatus: {
          ...s.tvPushStatus,
          [deviceId]: {
            state: "error",
            message: "No Android TV APK asset available in latest release.",
          },
        },
      }));
      return;
    }

    set((s) => ({
      tvPushStatus: {
        ...s.tvPushStatus,
        [deviceId]: { state: "pushing" },
      },
    }));

    try {
      const msg = await api.pushUpdateToTv(
        deviceId,
        info.androidTvAsset,
        info.latestVersion
      );
      set((s) => ({
        tvPushStatus: {
          ...s.tvPushStatus,
          [deviceId]: { state: "success", message: msg },
        },
      }));
    } catch (err) {
      set((s) => ({
        tvPushStatus: {
          ...s.tvPushStatus,
          [deviceId]: { state: "error", message: String(err) },
        },
      }));
    }
  },

  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),

  dismissVersion: () => {
    const version = get().updateInfo?.latestVersion ?? null;
    if (version) {
      try {
        localStorage.setItem(DISMISSED_VERSION_KEY, version);
      } catch {
        // ignore storage errors
      }
    }
    set({ dismissedVersion: version, modalOpen: false });
  },
}));

export function useAutoUpdateCheck() {
  const autoCheckUpdates = useUpdaterStore((s) => s.autoCheckUpdates);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const setProgress = useUpdaterStore((s) => s.setProgress);
  const checkedRef = useRef(false);

  useEffect(() => {
    if (isMobileOS()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    api
      .onUpdateProgress((evt) => {
        setProgress(evt);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        unlisten = fn;
      })
      .catch(() => {
        // ignore when running outside tauri
      });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [setProgress]);

  useEffect(() => {
    if (!autoCheckUpdates || checkedRef.current) return;
    checkedRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForUpdates(false);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [autoCheckUpdates, checkForUpdates]);
}
