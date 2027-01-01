import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "./tauri";
import type { CloudSyncStatus } from "../types/models";

const DEFAULT_DEBOUNCE_MS = 2500;
const DEFAULT_FOREGROUND_MIN_INTERVAL_MS = 20_000;

let queryClientRef: QueryClient | null = null;
let debounceTimer: number | null = null;
let inFlight = false;
let pendingResync = false;
let lastSyncAt = 0;

const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function setInFlight(next: boolean) {
  if (inFlight !== next) {
    inFlight = next;
    notifyListeners();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): boolean {
  return inFlight;
}

export function useCloudAutoSyncing(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

export function initCloudAutoSync(queryClient: QueryClient): void {
  queryClientRef = queryClient;
}

async function isCloudSignedIn(): Promise<boolean> {
  const qc = queryClientRef;
  if (qc) {
    const cached = qc.getQueryData<CloudSyncStatus>(["cloudSyncStatus"]);
    if (cached && typeof cached.signedIn === "boolean") {
      return cached.signedIn;
    }
  }
  try {
    const status = await api.cloudSyncStatus();
    if (qc) {
      qc.setQueryData(["cloudSyncStatus"], status);
    }
    return Boolean(status.signedIn);
  } catch {
    return false;
  }
}

async function runSyncOnce(_reason: string): Promise<boolean> {
  if (inFlight) {
    pendingResync = true;
    return false;
  }

  const signedIn = await isCloudSignedIn();
  if (!signedIn) {
    return false;
  }

  setInFlight(true);
  let ran = false;
  try {
    do {
      pendingResync = false;
      const stillSignedIn = await isCloudSignedIn();
      if (!stillSignedIn) {
        break;
      }

      const res = await api.cloudSyncNow();
      ran = true;
      lastSyncAt = Date.now();

      const qc = queryClientRef;
      if (qc) {
        qc.setQueryData(["cloudSyncStatus"], res.status);
        if (res.pulledCount > 0) {
          qc.invalidateQueries({ queryKey: ["sources"] });
          qc.invalidateQueries({ queryKey: ["sourceRepositories"] });
          qc.invalidateQueries({ queryKey: ["watchlist"] });
          qc.invalidateQueries({ queryKey: ["continueWatching"] });
          qc.invalidateQueries({ queryKey: ["allProgress"] });
          qc.invalidateQueries({ queryKey: ["latestProgress"] });
          qc.invalidateQueries({ queryKey: ["preferences"] });
        }
      }
    } while (pendingResync);
  } catch {
    // Non-blocking best-effort background sync; swallow errors silently.
  } finally {
    pendingResync = false;
    setInFlight(false);
  }

  return ran;
}

export function scheduleCloudSync(
  reason: string,
  delayMs: number = DEFAULT_DEBOUNCE_MS,
): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void runSyncOnce(reason);
  }, delayMs);
}

export function flushCloudSyncNow(reason: string): Promise<boolean> {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  return runSyncOnce(reason);
}

export function syncCloudOnForeground(
  minIntervalMs: number = DEFAULT_FOREGROUND_MIN_INTERVAL_MS,
): void {
  if (Date.now() - lastSyncAt < minIntervalMs) {
    return;
  }
  void runSyncOnce("foreground");
}
