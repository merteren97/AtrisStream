import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  HardDriveDownload,
  Layers,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Monitor,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  UserPlus,
  X,
  XCircle,
} from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { useSourceUpdates } from "../hooks/useSourceUpdates";
import { getDevicePlatformInfo } from "../lib/devicePlatform";
import { isIOSRuntime } from "../lib/platform";
import { scheduleCloudSync } from "../lib/cloudAutoSync";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";
import type {
  DiscoveredDevice,
  MediaType,
  RepoCatalogSource,
  SourceHealthResult,
  SourceRepositoryView,
  SyncSummary,
} from "../types/models";

type ResourceCategoryFilter = "ALL" | MediaType;

interface RepoFilterState {
  search: string;
  mediaType: ResourceCategoryFilter;
  language: string;
}

const OFFICIAL_REPO_URL =
  "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json";

// Module-level serialization for iOS on-demand LocalSyncServer start/stop transitions
// so rapid tab switches or React StrictMode mount/unmount/remount cannot stop a newly
// started server or invoke stopSyncServer() twice.
let iosSyncServerOpChain: Promise<void> = Promise.resolve();
let iosSyncServerDesired = false;
let iosSyncServerStarted = false;

function enqueueIosSyncServerTransition(
  wantRunning: boolean,
  onStarted?: (info: Awaited<ReturnType<typeof api.startSyncServer>>) => void,
  onStopped?: () => void
): Promise<void> {
  iosSyncServerDesired = wantRunning;
  const run = async () => {
    if (iosSyncServerDesired) {
      if (iosSyncServerStarted) return;
      try {
        const info = await api.startSyncServer();
        if (!iosSyncServerDesired) {
          await api.stopSyncServer().catch(() => {});
          iosSyncServerStarted = false;
          onStopped?.();
          return;
        }
        iosSyncServerStarted = true;
        onStarted?.(info);
      } catch {
        iosSyncServerStarted = false;
      }
    } else if (iosSyncServerStarted) {
      try {
        await api.stopSyncServer();
      } catch {
        // Ignore stop errors during teardown.
      } finally {
        iosSyncServerStarted = false;
        onStopped?.();
      }
    }
  };
  iosSyncServerOpChain = iosSyncServerOpChain.then(run, run);
  return iosSyncServerOpChain;
}

async function startIosSyncServerSerialized(): Promise<
  Awaited<ReturnType<typeof api.startSyncServer>>
> {
  iosSyncServerDesired = true;
  let result: Awaited<ReturnType<typeof api.startSyncServer>> | undefined;
  let error: unknown;
  const run = async () => {
    try {
      const info = await api.startSyncServer();
      if (!iosSyncServerDesired) {
        await api.stopSyncServer().catch(() => {});
        iosSyncServerStarted = false;
        result = info;
        return;
      }
      iosSyncServerStarted = true;
      result = info;
    } catch (e) {
      iosSyncServerStarted = false;
      error = e;
    }
  };
  iosSyncServerOpChain = iosSyncServerOpChain.then(run, run);
  await iosSyncServerOpChain;
  if (error !== undefined) throw error;
  return result!;
}

function formatTimestamp(ts?: number | null): string {
  if (!ts) return "";
  const ms = ts > 1_000_000_000_000 ? ts : ts * 1000;
  return new Date(ms).toLocaleString();
}

function StatusPlaybackBadges({
  status,
  playbackMode,
  t,
}: {
  status?: string | null;
  playbackMode?: string | null;
  t: ReturnType<typeof usePreferences>["t"];
}) {
  const normStatus = status?.toLowerCase();
  const normMode = playbackMode?.toLowerCase();

  if (normStatus === "preview" && normMode === "browser") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
        {t.resources.previewBrowserBadge}
      </span>
    );
  }

  return (
    <>
      {normStatus && (
        <span
          className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${
            normStatus === "stable"
              ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
              : normStatus === "beta"
                ? "border border-[#818CF8]/30 bg-[#818CF8]/15 text-[#818CF8]"
                : "border border-amber-500/30 bg-amber-500/15 text-amber-300"
          }`}
        >
          {normStatus === "stable"
            ? t.resources.statusStable
            : normStatus === "beta"
              ? t.resources.statusBeta
              : normStatus === "preview"
                ? t.resources.statusPreview
                : status}
        </span>
      )}
      {normMode === "browser" && (
        <span className="inline-flex items-center rounded-md border border-[var(--accent-ice)]/30 bg-[var(--accent-ice)]/15 px-2 py-0.5 text-[11px] font-medium text-[var(--accent-ice)]">
          {t.resources.playbackBrowser}
        </span>
      )}
    </>
  );
}

export function ResourcesPage() {
  const { prefs, t } = usePreferences();
  const queryClient = useQueryClient();

  const activeTab = useAppStore((s) => s.resourcesTab);
  const setActiveTab = useAppStore((s) => s.setResourcesTab);
  const [categoryFilter, setCategoryFilter] =
    useState<ResourceCategoryFilter>("ALL");

  // Direct URL drawer & installed source health
  const [directUrlOpen, setDirectUrlOpen] = useState(false);
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [healthMap, setHealthMap] = useState<Record<string, SourceHealthResult>>(
    {}
  );
  const [testingId, setTestingId] = useState<string | null>(null);

  // Repositories state
  const [repoUrlInput, setRepoUrlInput] = useState("");
  const [repoFormError, setRepoFormError] = useState<string | null>(null);
  const [repoFilters, setRepoFilters] = useState<
    Record<string, RepoFilterState>
  >({});
  const [refreshingRepoUrl, setRefreshingRepoUrl] = useState<string | null>(
    null
  );
  const [updatingAllRepoUrl, setUpdatingAllRepoUrl] = useState<string | null>(
    null
  );
  const [installingAllRepoUrl, setInstallingAllRepoUrl] = useState<
    string | null
  >(null);
  const [confirmRemoveRepoUrl, setConfirmRemoveRepoUrl] = useState<
    string | null
  >(null);
  const [removingRepoUrl, setRemovingRepoUrl] = useState<string | null>(null);
  const [repoActionErrors, setRepoActionErrors] = useState<
    Record<string, string>
  >({});
  const [busySourceKeys, setBusySourceKeys] = useState<
    Record<string, "install" | "update" | "remove">
  >({});
  const [sourceActionErrors, setSourceActionErrors] = useState<
    Record<string, string>
  >({});

  // TV & Cross-Device Sync State
  const [discovered, setDiscovered] = useState<DiscoveredDevice[]>([]);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("8787");
  const [pin, setPin] = useState("");
  const [tvStatus, setTvStatus] = useState<{
    kind: "info" | "success" | "error";
    message: string;
  } | null>(null);
  const [syncSummary, setSyncSummary] = useState<SyncSummary | null>(null);
  const [syncingDeviceId, setSyncingDeviceId] = useState<string | null>(null);
  const [deviceOutcomes, setDeviceOutcomes] = useState<
    Record<string, { ok: boolean; summary?: SyncSummary | null; error?: string | null }>
  >({});
  const [sendUrl, setSendUrl] = useState("");
  const [pinCopied, setPinCopied] = useState(false);
  const [backupInput, setBackupInput] = useState("");
  const [backupStatus, setBackupStatus] = useState<string | null>(null);

  // Sync Mode Toggles (Cloud Sync vs Local LAN Sync)
  const [cloudSyncEnabled, setCloudSyncEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("atris_cloud_sync_enabled") === "1";
    } catch {
      return false;
    }
  });
  const [lanSyncEnabled, setLanSyncEnabled] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem("atris_lan_sync_enabled");
      if (saved === "0") return false;
      if (saved === "1") return true;
      return window.localStorage.getItem("atris_cloud_sync_enabled") !== "1";
    } catch {
      return true;
    }
  });
  const persistSyncToggles = (nextCloud: boolean, nextLan: boolean) => {
    setCloudSyncEnabled(nextCloud);
    setLanSyncEnabled(nextLan);
    try {
      window.localStorage.setItem("atris_cloud_sync_enabled", nextCloud ? "1" : "0");
      window.localStorage.setItem("atris_lan_sync_enabled", nextLan ? "1" : "0");
    } catch {
      // Ignore storage errors
    }
  };
  const handleToggleCloudSync = () => {
    if (cloudSyncEnabled) {
      persistSyncToggles(false, true);
    } else {
      persistSyncToggles(true, false);
    }
  };
  const handleToggleLanSync = () => {
    persistSyncToggles(cloudSyncEnabled, !lanSyncEnabled);
  };

  // Cloud Sync Auth Modal State
  const [cloudAuthModalOpen, setCloudAuthModalOpen] = useState(false);
  const [cloudAuthMode, setCloudAuthMode] = useState<"signin" | "signup">(
    "signin"
  );
  const [cloudEmail, setCloudEmail] = useState("");
  const [cloudPassword, setCloudPassword] = useState("");
  const [cloudConfirmPassword, setCloudConfirmPassword] = useState("");
  const [showCloudPassword, setShowCloudPassword] = useState(false);
  const [cloudAuthError, setCloudAuthError] = useState<string | null>(null);
  const [cloudEmailConfirmRequired, setCloudEmailConfirmRequired] =
    useState(false);

  const openCloudAuthModal = (mode: "signin" | "signup") => {
    setCloudAuthMode(mode);
    setCloudAuthError(null);
    setCloudEmailConfirmRequired(false);
    setCloudPassword("");
    setCloudConfirmPassword("");
    setShowCloudPassword(false);
    setCloudAuthModalOpen(true);
  };

  useEffect(() => {
    if (!cloudAuthModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !cloudAuthMutation.isPending) {
        setCloudAuthModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cloudAuthModalOpen]);
  const [cloudSyncFeedback, setCloudSyncFeedback] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);
  const [cloudDeviceCode, setCloudDeviceCode] = useState("");
  const [cloudLinkFeedback, setCloudLinkFeedback] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);

  const { data: sources = [], isLoading: loadingSources } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const {
    repositories,
    totalUpdates: totalRepoUpdates,
    updateTargetById,
  } = useSourceUpdates();

  const hasAutoSelectedReposRef = useRef(false);
  useEffect(() => {
    if (hasAutoSelectedReposRef.current || loadingSources) return;
    if (sources.length === 0 && repositories.length > 0) {
      hasAutoSelectedReposRef.current = true;
      setActiveTab("repos");
    }
  }, [loadingSources, sources.length, repositories.length, setActiveTab]);

  const { data: pairedDevices = [] } = useQuery({
    queryKey: ["pairedDevices"],
    queryFn: api.getPairedDevices,
  });

  const { data: cloudStatus } = useQuery({
    queryKey: ["cloudSyncStatus"],
    queryFn: api.cloudSyncStatus,
    enabled: activeTab === "sync",
  });

  // If user already has an active Cloud session, keep Cloud Sync enabled.
  useEffect(() => {
    if (cloudStatus?.signedIn && !cloudSyncEnabled) {
      persistSyncToggles(true, false);
    }
  }, [cloudStatus?.signedIn]);

  const iosRuntime = isIOSRuntime();
  const [startingIosSyncServer, setStartingIosSyncServer] = useState(false);
  const { data: syncServerInfo } = useQuery({
    queryKey: ["syncServerInfo"],
    queryFn: api.getSyncServerInfo,
    enabled: activeTab === "sync" && lanSyncEnabled && !iosRuntime,
  });

  const startSyncServerMutation = useMutation({
    mutationFn: () =>
      iosRuntime ? startIosSyncServerSerialized() : api.startSyncServer(),
    onSuccess: (info) => {
      queryClient.setQueryData(["syncServerInfo"], info);
    },
  });

  // On iOS, run LocalSyncServer + mDNS strictly on-demand while the Sync tab is visible
  // AND Local LAN Sync is enabled to avoid background thermal/battery overhead.
  useEffect(() => {
    if (!iosRuntime || activeTab !== "sync" || !lanSyncEnabled) {
      setStartingIosSyncServer(false);
      return;
    }
    let cancelled = false;
    setStartingIosSyncServer(true);
    void enqueueIosSyncServerTransition(
      true,
      (info) => {
        queryClient.setQueryData(["syncServerInfo"], info);
      },
      () => {
        queryClient.setQueryData(["syncServerInfo"], (prev: unknown) =>
          prev && typeof prev === "object" ? { ...prev, running: false } : prev
        );
      }
    ).finally(() => {
      if (!cancelled) setStartingIosSyncServer(false);
    });
    return () => {
      cancelled = true;
      setStartingIosSyncServer(false);
      void enqueueIosSyncServerTransition(false, undefined, () => {
        queryClient.setQueryData(["syncServerInfo"], (prev: unknown) =>
          prev && typeof prev === "object" ? { ...prev, running: false } : prev
        );
      });
    };
  }, [iosRuntime, activeTab, lanSyncEnabled, queryClient]);

  const repoNameByUrl = useMemo(() => {
    const map = new Map<string, string>();
    for (const view of repositories) {
      map.set(view.repository.url, view.repository.name);
    }
    return map;
  }, [repositories]);

  const [updatingAllAcrossRepos, setUpdatingAllAcrossRepos] = useState(false);

  const isOfficialRepoAdded = useMemo(
    () =>
      repositories.some(
        (view) => view.repository.url.trim() === OFFICIAL_REPO_URL
      ),
    [repositories]
  );

  const invalidateSourceQueries = () => {
    queryClient.invalidateQueries({ queryKey: ["sources"] });
    queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
    queryClient.invalidateQueries({ queryKey: ["home"] });
    queryClient.invalidateQueries({ queryKey: ["search"] });
    queryClient.invalidateQueries({ queryKey: ["sourceSwitchCandidates"] });
  };

  // Direct source mutations
  const addSourceMutation = useMutation({
    mutationFn: (url: string) => api.addSourceFromUrl(url),
    onSuccess: () => {
      setSourceUrl("");
      setSourceError(null);
      invalidateSourceQueries();
      scheduleCloudSync("sources", 2500);
    },
    onError: (err: unknown) => {
      setSourceError(String(err));
    },
  });

  const toggleSourceMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.setSourceEnabled(id, enabled),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["home"] });
      scheduleCloudSync("sources", 2500);
    },
  });

  const removeSourceMutation = useMutation({
    mutationFn: (id: string) => api.removeSource(id),
    onSuccess: () => {
      invalidateSourceQueries();
      scheduleCloudSync("sources", 2500);
    },
  });

  const handleTestSource = async (id: string) => {
    setTestingId(id);
    try {
      const res = await api.testSource(id);
      setHealthMap((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setHealthMap((prev) => ({
        ...prev,
        [id]: { ok: false, latencyMs: 0, itemCount: 0, error: String(err) },
      }));
    } finally {
      setTestingId(null);
    }
  };

  // Repository mutations & handlers
  const addRepoMutation = useMutation({
    mutationFn: (url: string) => api.addSourceRepository(url),
    onSuccess: (_, submittedUrl) => {
      if (submittedUrl.trim() === repoUrlInput.trim()) {
        setRepoUrlInput("");
      }
      setRepoFormError(null);
      queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
      scheduleCloudSync("sources", 2500);
    },
    onError: (err: unknown) => {
      setRepoFormError(String(err));
    },
  });

  const refreshAllReposMutation = useMutation({
    mutationFn: api.refreshAllSourceRepositories,
    onSuccess: () => {
      setRepoFormError(null);
      queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
      scheduleCloudSync("sources", 2500);
    },
    onError: (err: unknown) => {
      setRepoFormError(String(err));
    },
  });

  const handleRefreshRepo = async (repoUrl: string) => {
    setRefreshingRepoUrl(repoUrl);
    setRepoActionErrors((prev) => {
      const next = { ...prev };
      delete next[repoUrl];
      return next;
    });
    try {
      await api.refreshSourceRepository(repoUrl);
      queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
    } catch (err) {
      setRepoActionErrors((prev) => ({ ...prev, [repoUrl]: String(err) }));
    } finally {
      setRefreshingRepoUrl(null);
    }
  };

  const handleUpdateAllFromRepo = async (repoUrl: string) => {
    setUpdatingAllRepoUrl(repoUrl);
    setRepoActionErrors((prev) => {
      const next = { ...prev };
      delete next[repoUrl];
      return next;
    });
    try {
      await api.updateAllSourcesFromRepo(repoUrl);
      invalidateSourceQueries();
    } catch (err) {
      setRepoActionErrors((prev) => ({ ...prev, [repoUrl]: String(err) }));
    } finally {
      setUpdatingAllRepoUrl(null);
    }
  };

  const handleInstallAllFromRepo = async (
    repoUrl: string,
    catalogSources: RepoCatalogSource[]
  ) => {
    const uninstalled = catalogSources.filter(
      (item) => item.installState === "notInstalled"
    );
    if (uninstalled.length === 0) return;

    setInstallingAllRepoUrl(repoUrl);
    setRepoActionErrors((prev) => {
      const next = { ...prev };
      delete next[repoUrl];
      return next;
    });

    try {
      for (const item of uninstalled) {
        const key = `${repoUrl}::${item.id}`;
        setBusySourceKeys((prev) => ({ ...prev, [key]: "install" }));
        try {
          await api.installSourceFromRepo(repoUrl, item.id);
        } finally {
          setBusySourceKeys((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
      invalidateSourceQueries();
      scheduleCloudSync("sources", 2500);
    } catch (err) {
      setRepoActionErrors((prev) => ({ ...prev, [repoUrl]: String(err) }));
      invalidateSourceQueries();
    } finally {
      setInstallingAllRepoUrl(null);
    }
  };

  const handleRemoveRepo = async (
    repoUrl: string,
    removeInstalledSources: boolean
  ) => {
    setRemovingRepoUrl(repoUrl);
    setRepoActionErrors((prev) => {
      const next = { ...prev };
      delete next[repoUrl];
      return next;
    });
    try {
      await api.removeSourceRepository(repoUrl, removeInstalledSources);
      setConfirmRemoveRepoUrl(null);
      invalidateSourceQueries();
      scheduleCloudSync("sources", 2500);
    } catch (err) {
      setRepoActionErrors((prev) => ({ ...prev, [repoUrl]: String(err) }));
    } finally {
      setRemovingRepoUrl(null);
    }
  };

  const handleCatalogSourceAction = async (
    repoUrl: string,
    item: RepoCatalogSource,
    action: "install" | "update" | "remove"
  ) => {
    const key = `${repoUrl}::${item.id}`;
    setBusySourceKeys((prev) => ({ ...prev, [key]: action }));
    setSourceActionErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      if (action === "install") {
        await api.installSourceFromRepo(repoUrl, item.id);
      } else if (action === "update") {
        await api.updateSourceFromRepo(repoUrl, item.id);
      } else {
        await api.removeSource(item.id);
      }
      invalidateSourceQueries();
      scheduleCloudSync("sources", 2500);
    } catch (err) {
      setSourceActionErrors((prev) => ({ ...prev, [key]: String(err) }));
    } finally {
      setBusySourceKeys((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const getRepoFilter = (repoUrl: string): RepoFilterState =>
    repoFilters[repoUrl] ?? { search: "", mediaType: "ALL", language: "ALL" };

  const updateRepoFilter = (
    repoUrl: string,
    patch: Partial<RepoFilterState>
  ) => {
    setRepoFilters((prev) => ({
      ...prev,
      [repoUrl]: { ...getRepoFilter(repoUrl), ...patch },
    }));
  };

  // TV Sync mutations
  const discoverMutation = useMutation({
    mutationFn: api.discoverTvDevices,
    onSuccess: (devices) => {
      setDiscovered(devices);
      if (devices.length > 0 && !host) {
        setHost(devices[0].host);
        setPort(String(devices[0].port));
      }
      setTvStatus({
        kind: devices.length > 0 ? "success" : "info",
        message:
          devices.length > 0
            ? `${devices.length} cihaz bulundu`
            : "Ağda cihaz bulunamadı",
      });
    },
    onError: (err) => setTvStatus({ kind: "error", message: String(err) }),
  });

  const pairMutation = useMutation({
    mutationFn: () =>
      api.pairTvDevice(host.trim(), Number(port) || 8787, pin.trim()),
    onSuccess: (dev) => {
      setPin("");
      setTvStatus({ kind: "success", message: `${dev.name} eşleştirildi!` });
      queryClient.invalidateQueries({ queryKey: ["pairedDevices"] });
    },
    onError: (err) => setTvStatus({ kind: "error", message: String(err) }),
  });

  const syncMutation = useMutation({
    mutationFn: (deviceId: string) => api.syncWithTv(deviceId),
    onMutate: (deviceId) => {
      setSyncingDeviceId(deviceId);
    },
    onSuccess: (summary, deviceId) => {
      setSyncSummary(summary);
      setTvStatus(null);
      setDeviceOutcomes((prev) => ({
        ...prev,
        [deviceId]: { ok: true, summary },
      }));
      queryClient.invalidateQueries({ queryKey: ["pairedDevices"] });
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
    },
    onError: (err, deviceId) => {
      setDeviceOutcomes((prev) => ({
        ...prev,
        [deviceId]: { ok: false, error: String(err) },
      }));
    },
    onSettled: () => {
      setSyncingDeviceId(null);
    },
  });

  const syncAllMutation = useMutation({
    mutationFn: api.syncAllPairedDevices,
    onSuccess: (outcomes) => {
      setDeviceOutcomes((prev) => {
        const next = { ...prev };
        for (const o of outcomes) {
          next[o.deviceId] = {
            ok: o.ok,
            summary: o.summary,
            error: o.error,
          };
        }
        return next;
      });
      const okOutcomes = outcomes.filter((o) => o.ok && o.summary);
      if (okOutcomes.length > 0) {
        const total = okOutcomes.reduce<SyncSummary>(
          (acc, o) => ({
            pushedSources: acc.pushedSources + (o.summary?.pushedSources ?? 0),
            pulledSources: acc.pulledSources + (o.summary?.pulledSources ?? 0),
            mergedProgress: acc.mergedProgress + (o.summary?.mergedProgress ?? 0),
            mergedWatchlist: acc.mergedWatchlist + (o.summary?.mergedWatchlist ?? 0),
          }),
          { pushedSources: 0, pulledSources: 0, mergedProgress: 0, mergedWatchlist: 0 }
        );
        setSyncSummary(total);
        queryClient.invalidateQueries({ queryKey: ["pairedDevices"] });
        queryClient.invalidateQueries({ queryKey: ["sources"] });
        queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
        queryClient.invalidateQueries({ queryKey: ["watchlist"] });
        queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
      }
      setTvStatus(null);
    },
    onError: (err) => setTvStatus({ kind: "error", message: String(err) }),
  });

  const regeneratePinMutation = useMutation({
    mutationFn: api.regenerateSyncPin,
    onSuccess: (info) => {
      queryClient.setQueryData(["syncServerInfo"], info);
    },
    onError: (err) => setTvStatus({ kind: "error", message: String(err) }),
  });

  const importBackupMutation = useMutation({
    mutationFn: (json: string) => api.importBackupJson(json),
    onSuccess: (summary) => {
      setSyncSummary(summary);
      setBackupInput("");
      setBackupStatus(t.resources.backupImported);
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
      queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
    },
    onError: (err) => setBackupStatus(String(err)),
  });

  // Cloud Sync (Optional - Option 2) mutations
  const cloudAuthMutation = useMutation({
    mutationFn: () =>
      cloudAuthMode === "signup"
        ? api.cloudSignUp(cloudEmail.trim(), cloudPassword)
        : api.cloudSignIn(cloudEmail.trim(), cloudPassword),
    onSuccess: (result) => {
      queryClient.setQueryData(["cloudSyncStatus"], result.status);
      setCloudAuthError(null);
      setCloudSyncFeedback(null);
      setCloudLinkFeedback(null);
      setCloudEmailConfirmRequired(result.emailConfirmationRequired);
      if (result.status.signedIn) {
        setCloudPassword("");
        setCloudConfirmPassword("");
        setCloudAuthModalOpen(false);
        persistSyncToggles(true, false);
      } else if (result.emailConfirmationRequired) {
        setCloudPassword("");
        setCloudConfirmPassword("");
      }
    },
    onError: (err: unknown) => {
      setCloudEmailConfirmRequired(false);
      setCloudAuthError(String(err));
    },
  });

  const cloudSignOutMutation = useMutation({
    mutationFn: api.cloudSignOut,
    onSuccess: (status) => {
      queryClient.setQueryData(["cloudSyncStatus"], status);
      setCloudSyncFeedback(null);
      setCloudLinkFeedback(null);
      setCloudAuthError(null);
      setCloudEmailConfirmRequired(false);
      setCloudDeviceCode("");
    },
    onError: (err: unknown) => {
      setCloudSyncFeedback({ kind: "error", message: String(err) });
    },
  });

  const cloudSyncNowMutation = useMutation({
    mutationFn: api.cloudSyncNow,
    onSuccess: (res) => {
      queryClient.setQueryData(["cloudSyncStatus"], res.status);
      setCloudSyncFeedback({
        kind: "success",
        message: `${t.resources.cloudSyncDone} · ↑ ${res.pushedCount} ${t.resources.cloudPushedLabel}, ↓ ${res.pulledCount} ${t.resources.cloudPulledLabel}`,
      });
      queryClient.invalidateQueries({ queryKey: ["sources"] });
      queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
      queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
      queryClient.invalidateQueries({ queryKey: ["watchlist"] });
      queryClient.invalidateQueries({ queryKey: ["allProgress"] });
    },
    onError: (err: unknown) => {
      setCloudSyncFeedback({ kind: "error", message: String(err) });
    },
  });

  const cloudApproveDeviceMutation = useMutation({
    mutationFn: (code: string) => api.cloudApproveDeviceCode(code),
    onSuccess: () => {
      setCloudDeviceCode("");
      setCloudLinkFeedback({
        kind: "success",
        message: t.resources.cloudLinkTvSuccess,
      });
    },
    onError: (err: unknown) => {
      setCloudLinkFeedback({ kind: "error", message: String(err) });
    },
  });

  const handleCopyBackupJson = async () => {
    try {
      const json = await api.exportBackupJson();
      await navigator.clipboard.writeText(json);
      setBackupStatus(t.resources.backupCopied);
    } catch (err) {
      setBackupStatus(String(err));
    }
  };

  const handleDownloadBackupJson = async () => {
    try {
      const json = await api.exportBackupJson();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `atrisstream-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setBackupStatus(String(err));
    }
  };

  const removeDeviceMutation = useMutation({
    mutationFn: (id: string) => api.removePairedDevice(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["pairedDevices"] });
    },
  });

  const sendUrlMutation = useMutation({
    mutationFn: () =>
      api.sendSourceUrlToTv(
        host.trim() || pairedDevices[0]?.host || "",
        Number(port) || pairedDevices[0]?.port || 8787,
        sendUrl.trim()
      ),
    onSuccess: (msg) => {
      setSendUrl("");
      setTvStatus({
        kind: "success",
        message: msg || "URL hedef cihaza gönderildi!",
      });
    },
    onError: (err) => setTvStatus({ kind: "error", message: String(err) }),
  });

  const devicePlatformLabels = useMemo(
    () => ({
      tv: t.resources.deviceTypeTv,
      mobile: t.resources.deviceTypeMobile,
      desktop: t.resources.deviceTypeDesktop,
    }),
    [t.resources.deviceTypeTv, t.resources.deviceTypeMobile, t.resources.deviceTypeDesktop]
  );

  const sendUrlTargetLabel = useMemo(() => {
    const trimmedHost = host.trim();
    if (trimmedHost) {
      const matched =
        pairedDevices.find((d) => d.host === trimmedHost) ||
        discovered.find((d) => d.host === trimmedHost);
      const targetPort = Number(port) || matched?.port || 8787;
      return matched ? `${matched.name} (${trimmedHost}:${targetPort})` : `${trimmedHost}:${targetPort}`;
    }
    if (pairedDevices[0]) {
      return `${pairedDevices[0].name} (${pairedDevices[0].host}:${pairedDevices[0].port})`;
    }
    return null;
  }, [host, port, pairedDevices, discovered]);

  const handleUpdateAllAcrossRepos = async () => {
    const reposWithUpdates = repositories.filter((r) => (r.updateCount || 0) > 0);
    if (reposWithUpdates.length === 0) return;
    setUpdatingAllAcrossRepos(true);
    try {
      for (const view of reposWithUpdates) {
        await api.updateAllSourcesFromRepo(view.repository.url);
      }
      invalidateSourceQueries();
    } catch (err) {
      setRepoFormError(String(err));
    } finally {
      setUpdatingAllAcrossRepos(false);
    }
  };

  const filteredInstalledSources = useMemo(() => {
    const filtered = sources.filter(
      (src) =>
        categoryFilter === "ALL" || src.supportedTypes.includes(categoryFilter)
    );
    return filtered.slice().sort((a, b) => {
      const aUpd = updateTargetById.has(a.id) ? 1 : 0;
      const bUpd = updateTargetById.has(b.id) ? 1 : 0;
      return bUpd - aUpd;
    });
  }, [sources, categoryFilter, updateTargetById]);

  return (
    <div className="space-y-6 pb-12">
      {/* Header & Top Segmented Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC]">
          {t.resources.title}
        </h1>

        <div className="grid w-full grid-cols-3 items-center gap-1 rounded-xl border border-white/[0.08] bg-white/[0.04] p-1 sm:inline-flex sm:w-auto">
          <button
            type="button"
            onClick={() => setActiveTab("installed")}
            className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-[9px] px-2 py-2 text-[11px] font-semibold transition-all sm:px-4 sm:text-xs ${
              activeTab === "installed"
                ? "bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                : "text-[#8B95A7] hover:text-[#F8FAFC]"
            }`}
          >
            <Layers className={`h-3.5 w-3.5 shrink-0 ${activeTab === "installed" ? "text-[var(--accent-ice)]" : ""}`} />
            <span className="truncate">{t.resources.tabInstalled}</span>
            <span
              className={`hidden rounded-md px-1.5 py-0.5 text-[10px] font-bold sm:inline ${
                activeTab === "installed"
                  ? "bg-white/[0.08] text-[#F8FAFC]"
                  : "bg-[#171A21] text-[#8B95A7]"
              }`}
            >
              {sources.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("repos")}
            className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-[9px] px-2 py-2 text-[11px] font-semibold transition-all sm:px-4 sm:text-xs ${
              activeTab === "repos"
                ? "bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                : "text-[#8B95A7] hover:text-[#F8FAFC]"
            }`}
          >
            <FolderGit2 className={`h-3.5 w-3.5 shrink-0 ${activeTab === "repos" ? "text-[var(--accent-ice)]" : ""}`} />
            <span className="truncate">{t.resources.tabRepositories}</span>
            {totalRepoUpdates > 0 && (
              <span
                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                  activeTab === "repos"
                    ? "bg-amber-400/20 text-amber-300"
                    : "bg-amber-500/20 text-amber-300"
                }`}
              >
                {totalRepoUpdates}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("sync")}
            className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-[9px] px-2 py-2 text-[11px] font-semibold transition-all sm:px-4 sm:text-xs ${
              activeTab === "sync"
                ? "bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                : "text-[#8B95A7] hover:text-[#F8FAFC]"
            }`}
          >
            <Smartphone className={`h-3.5 w-3.5 shrink-0 ${activeTab === "sync" ? "text-[var(--accent-ice)]" : ""}`} />
            <span className="truncate">{t.resources.tabTvSync}</span>
          </button>
        </div>
      </div>

      {totalRepoUpdates > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/35 bg-amber-500/[0.09] px-4 py-3 shadow-[0_0_24px_rgba(245,158,11,0.08)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-400/20 text-amber-300">
              <ArrowUpCircle className="h-4 w-4" />
            </span>
            <div>
              <div className="text-sm font-semibold text-[#F8FAFC]">
                {t.resources.sourceUpdatesBannerTitle} ({totalRepoUpdates})
              </div>
              <div className="text-xs text-amber-200/80">
                {totalRepoUpdates} {t.resources.sourceUpdatesBannerDesc}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleUpdateAllAcrossRepos}
            disabled={updatingAllAcrossRepos}
            className="inline-flex items-center gap-1.5 rounded-[10px] bg-amber-400 px-3.5 py-2 text-xs font-bold text-[#08090C] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {updatingAllAcrossRepos ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ArrowUpCircle className="h-3.5 w-3.5" />
            )}
            <span>
              {updatingAllAcrossRepos
                ? t.resources.updatingAll
                : t.resources.updateAllSourcesNow}
            </span>
          </button>
        </div>
      )}

      {/* TAB 1: INSTALLED SOURCES */}
      {activeTab === "installed" && (
        <div className="space-y-5">
          {/* Category Filter + Collapsible Direct URL Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "ALL", label: t.resources.filterAll },
                  { id: "MOVIE", label: t.resources.filterMovies },
                  { id: "TV", label: t.resources.filterSeries },
                  { id: "ANIME", label: t.resources.filterAnime },
                ] as { id: ResourceCategoryFilter; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`px-3.5 py-1.5 text-xs font-semibold ${
                    categoryFilter === tab.id
                      ? "btn-obsidian-ice"
                      : "btn-obsidian-chip"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setDirectUrlOpen((prev) => !prev)}
              className="btn-obsidian-glass inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium"
            >
              <Plus className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
              <span>{t.resources.directUrlToggle}</span>
              {directUrlOpen ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {/* Collapsible Direct Source URL Drawer */}
          {directUrlOpen && (
            <section className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                {t.resources.addSourceTitle}
              </h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (sourceUrl.trim()) {
                    addSourceMutation.mutate(sourceUrl.trim());
                  }
                }}
                className="flex flex-col gap-3 sm:flex-row"
              >
                <input
                  type="url"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder={t.resources.addSourcePlaceholder}
                  className="min-w-0 flex-1 rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-4 py-2.5 text-sm text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
                />
                <button
                  type="submit"
                  disabled={addSourceMutation.isPending || !sourceUrl.trim()}
                  className="btn-obsidian-primary flex shrink-0 items-center justify-center gap-2 px-5 py-2.5 text-sm"
                >
                  {addSourceMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4" />
                  )}
                  <span>
                    {addSourceMutation.isPending
                      ? t.resources.adding
                      : t.resources.addSourceBtn}
                  </span>
                </button>
              </form>
              {sourceError && (
                <p className="text-xs text-rose-400">{sourceError}</p>
              )}
            </section>
          )}

          {/* Installed Sources List */}
          {filteredInstalledSources.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#111318] p-8 text-center text-sm text-[#8B95A7]">
              {t.resources.noInstalledSources}
            </div>
          ) : (
            <div className="grid gap-3">
              {filteredInstalledSources.map((src) => {
                const health = healthMap[src.id];
                const isPrimary =
                  src.id === prefs.primaryMovieSourceId ||
                  src.id === prefs.primaryTvSourceId ||
                  src.id === prefs.primaryAnimeSourceId;
                const repoName = src.repoUrl
                  ? repoNameByUrl.get(src.repoUrl) || t.resources.repoOrigin
                  : null;
                const updateTarget = updateTargetById.get(src.id);
                const hasRepoUpdate = Boolean(updateTarget);
                const updateBusyKey = updateTarget
                  ? `${updateTarget.repoUrl}::${updateTarget.catalogItem.id}`
                  : "";
                const isUpdatingSource =
                  Boolean(updateBusyKey) && busySourceKeys[updateBusyKey] === "update";

                return (
                  <div
                    key={src.id}
                    className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-4 transition-colors ${
                      hasRepoUpdate
                        ? "border-amber-400/35 bg-amber-500/[0.04]"
                        : "border-white/[0.08] bg-[#111318]"
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#F8FAFC]">
                          {src.name}
                        </span>
                        <span className="rounded-md border border-white/[0.08] bg-[#171A21] px-2 py-0.5 text-[11px] font-medium text-[#8B95A7]">
                          v{src.version}
                        </span>
                        <span className="rounded-md bg-[#818CF8]/15 px-2 py-0.5 text-[11px] font-medium text-[#818CF8]">
                          {src.driverType}
                        </span>
                        {src.isBuiltIn && (
                          <span className="rounded-md border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.12] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-ice)]">
                            {t.resources.builtIn}
                          </span>
                        )}
                        {isPrimary && (
                          <span className="rounded-md border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                            {t.resources.primaryBadge}
                          </span>
                        )}
                        {repoName && (
                          <span
                            title={src.repoUrl ?? undefined}
                            className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#171A21] px-2 py-0.5 text-[11px] font-medium text-[#8B95A7]"
                          >
                            <FolderGit2 className="h-3 w-3 text-[var(--accent-ice)]" />
                            {repoName}
                          </span>
                        )}
                        <StatusPlaybackBadges
                          status={src.status}
                          playbackMode={src.playbackMode}
                          t={t}
                        />
                        {updateTarget && (
                          <button
                            type="button"
                            disabled={isUpdatingSource}
                            onClick={() =>
                              handleCatalogSourceAction(
                                updateTarget.repoUrl,
                                updateTarget.catalogItem,
                                "update"
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-amber-400 px-2.5 py-0.5 text-[11px] font-bold text-[#08090C] transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {isUpdatingSource ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <ArrowUpCircle className="h-3 w-3" />
                            )}
                            <span>
                              {isUpdatingSource
                                ? t.resources.updatingBtn
                                : `${t.resources.updateBtn} → v${updateTarget.catalogItem.version}`}
                            </span>
                          </button>
                        )}
                        {src.supportedTypes.map((st) => (
                          <span
                            key={st}
                            className="rounded-md border border-white/[0.08] bg-[#0B0C10] px-1.5 py-0.5 text-[10px] font-semibold text-[#8B95A7]"
                          >
                            {st}
                          </span>
                        ))}
                      </div>

                      <p className="truncate text-xs text-[#8B95A7]">
                        {src.baseUrl}
                      </p>

                      {health && (
                        <div className="flex items-center gap-2 pt-0.5 text-xs">
                          {health.ok ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              OK · {health.latencyMs}ms · {health.itemCount} öğe
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-rose-400">
                              <XCircle className="h-3.5 w-3.5" />
                              {health.error || "Failed"}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleTestSource(src.id)}
                        disabled={testingId === src.id}
                        className="btn-obsidian-glass flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                      >
                        {testingId === src.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Activity className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                        )}
                        <span>
                          {testingId === src.id
                            ? t.resources.testing
                            : t.resources.testHealth}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          toggleSourceMutation.mutate({
                            id: src.id,
                            enabled: !src.enabled,
                          })
                        }
                        className={`px-3 py-1.5 text-xs font-semibold ${
                          src.enabled
                            ? "btn-obsidian-saved"
                            : "btn-obsidian-chip"
                        }`}
                      >
                        {src.enabled ? t.resources.enabled : t.resources.disabled}
                      </button>

                      {!src.isBuiltIn && (
                        <button
                          type="button"
                          onClick={() => removeSourceMutation.mutate(src.id)}
                          className="rounded-[10px] border border-white/[0.08] bg-[#171A21] p-1.5 text-rose-400 transition-colors hover:border-rose-500/40 hover:bg-rose-500/15"
                          title={t.resources.remove}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SOURCE REPOSITORIES */}
      {activeTab === "repos" && (
        <div className="space-y-6">
          {/* Add Repository Card */}
          <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                {t.resources.addRepoTitle}
              </h2>
              {repositories.length > 0 && (
                <button
                  type="button"
                  onClick={() => refreshAllReposMutation.mutate()}
                  disabled={refreshAllReposMutation.isPending}
                  className="btn-obsidian-glass inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-[var(--accent-ice)] ${
                      refreshAllReposMutation.isPending ? "animate-spin" : ""
                    }`}
                  />
                  <span>
                    {refreshAllReposMutation.isPending
                      ? t.resources.refreshingAllRepos
                      : t.resources.refreshAllRepos}
                  </span>
                </button>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (repoUrlInput.trim()) {
                  addRepoMutation.mutate(repoUrlInput.trim());
                }
              }}
              className="flex flex-col gap-3 sm:flex-row"
            >
              <input
                type="url"
                value={repoUrlInput}
                onChange={(e) => setRepoUrlInput(e.target.value)}
                placeholder={t.resources.addRepoPlaceholder}
                className="min-w-0 flex-1 rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-4 py-2.5 text-sm text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
              />
              <button
                type="submit"
                disabled={addRepoMutation.isPending || !repoUrlInput.trim()}
                className="btn-obsidian-primary flex shrink-0 items-center justify-center gap-2 px-5 py-2.5 text-sm"
              >
                {addRepoMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                <span>
                  {addRepoMutation.isPending
                    ? t.resources.addingRepo
                    : t.resources.addRepoBtn}
                </span>
              </button>
            </form>

            {/* 1-Click Official Community Repo Preset */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isOfficialRepoAdded || addRepoMutation.isPending}
                onClick={() => addRepoMutation.mutate(OFFICIAL_REPO_URL)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold ${
                  isOfficialRepoAdded
                    ? "btn-obsidian-saved cursor-default"
                    : "btn-obsidian-ice"
                }`}
              >
                {isOfficialRepoAdded ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                )}
                <span>
                  {isOfficialRepoAdded
                    ? t.resources.officialRepoAdded
                    : t.resources.officialRepoPresetBtn}
                </span>
              </button>
            </div>

            {repoFormError && (
              <p className="text-xs text-rose-400">{repoFormError}</p>
            )}
          </section>

          {/* Subscribed Repositories List */}
          {repositories.length === 0 ? (
            <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#111318] p-10 text-center">
              <FolderGit2 className="mx-auto h-8 w-8 text-[var(--accent-ice)]/70" />
              <h3 className="text-base font-semibold text-[#F8FAFC]">
                {t.resources.noReposTitle}
              </h3>
              <p className="mx-auto max-w-md text-xs text-[#8B95A7]">
                {t.resources.noReposHint}
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {repositories.map((view: SourceRepositoryView) => {
                const { repository: repo, sources: catalog, updateCount } = view;
                const filter = getRepoFilter(repo.url);
                const availableLanguages = Array.from(
                  new Set(catalog.flatMap((s) => s.languages))
                ).sort();

                const filteredCatalog = catalog.filter((item) => {
                  const q = filter.search.trim().toLowerCase();
                  if (
                    q &&
                    !item.name.toLowerCase().includes(q) &&
                    !item.id.toLowerCase().includes(q)
                  ) {
                    return false;
                  }
                  if (
                    filter.mediaType !== "ALL" &&
                    !item.supportedTypes.includes(filter.mediaType)
                  ) {
                    return false;
                  }
                  if (
                    filter.language !== "ALL" &&
                    !item.languages.includes(filter.language)
                  ) {
                    return false;
                  }
                  return true;
                });

                const isRefreshing = refreshingRepoUrl === repo.url;
                const isUpdatingAll = updatingAllRepoUrl === repo.url;
                const isInstallingAll = installingAllRepoUrl === repo.url;
                const uninstalledCount = catalog.filter(
                  (item) => item.installState === "notInstalled"
                ).length;
                const isConfirmingRemove = confirmRemoveRepoUrl === repo.url;
                const isRemoving = removingRepoUrl === repo.url;
                const repoError = repoActionErrors[repo.url];
                const hasValidHomepage = Boolean(
                  repo.homepage && repo.homepage.trim().startsWith("https://")
                );

                return (
                  <section
                    key={repo.url}
                    className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5"
                  >
                    {/* Repo Header */}
                    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.08] pb-4">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-lg font-bold text-[#F8FAFC]">
                            {repo.name}
                          </h3>
                          {repo.version && (
                            <span className="rounded-md border border-white/[0.08] bg-[#171A21] px-2 py-0.5 text-[11px] font-medium text-[#8B95A7]">
                              v{repo.version}
                            </span>
                          )}
                          {hasValidHomepage && (
                            <button
                              type="button"
                              onClick={() =>
                                api.openExternalUrl(repo.homepage!.trim())
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#171A21] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-ice)] hover:border-[var(--accent-ice)]/50"
                            >
                              <span>{t.resources.openHomepage}</span>
                              <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                        </div>

                        {repo.description && (
                          <p className="text-xs text-[#8B95A7]">
                            {repo.description}
                          </p>
                        )}

                        <p className="truncate text-[11px] text-[#8B95A7]/80">
                          {t.resources.lastSyncedRepo}{" "}
                          {formatTimestamp(repo.lastSyncedAt) || t.resources.never}
                        </p>
                      </div>

                      {/* Repo Actions */}
                      <div className="flex flex-wrap items-center gap-2">
                        {uninstalledCount > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              handleInstallAllFromRepo(repo.url, catalog)
                            }
                            disabled={isInstallingAll || isUpdatingAll || isRemoving}
                            className="btn-obsidian-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                          >
                            {isInstallingAll ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {isInstallingAll
                                ? t.resources.installingAll
                                : `${t.resources.installAllBtn} (${uninstalledCount})`}
                            </span>
                          </button>
                        )}

                        {updateCount > 0 && (
                          <button
                            type="button"
                            onClick={() => handleUpdateAllFromRepo(repo.url)}
                            disabled={isUpdatingAll}
                            className="inline-flex items-center gap-1.5 rounded-[10px] bg-amber-400 px-3.5 py-2 text-xs font-semibold text-[#08090C] transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {isUpdatingAll ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ArrowUpCircle className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {isUpdatingAll
                                ? t.resources.updatingAll
                                : `${t.resources.updateAllBtn} (${updateCount})`}
                            </span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handleRefreshRepo(repo.url)}
                          disabled={isRefreshing}
                          className="btn-obsidian-glass inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 text-[var(--accent-ice)] ${
                              isRefreshing ? "animate-spin" : ""
                            }`}
                          />
                          <span>
                            {isRefreshing
                              ? t.resources.refreshingRepo
                              : t.resources.refreshRepo}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setConfirmRemoveRepoUrl(
                              isConfirmingRemove ? null : repo.url
                            )
                          }
                          disabled={isRemoving}
                          className="inline-flex items-center gap-1.5 rounded-[10px] border border-white/[0.08] bg-[#171A21] px-3 py-2 text-xs font-medium text-rose-400 transition-colors hover:border-rose-500/40 hover:bg-rose-500/15 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{t.resources.removeRepo}</span>
                        </button>
                      </div>
                    </div>

                    {/* Inline Remove Repo Confirmation */}
                    {isConfirmingRemove && (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5">
                        <span className="text-xs font-medium text-rose-200">
                          {t.resources.removeRepoConfirmTitle}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isRemoving}
                            onClick={() => handleRemoveRepo(repo.url, false)}
                            className="btn-obsidian-glass px-3 py-1.5 text-xs font-semibold"
                          >
                            {t.resources.removeRepoKeepSources}
                          </button>
                          <button
                            type="button"
                            disabled={isRemoving}
                            onClick={() => handleRemoveRepo(repo.url, true)}
                            className="rounded-[9px] bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-600 disabled:opacity-50"
                          >
                            {t.resources.removeRepoWithSources}
                          </button>
                          <button
                            type="button"
                            disabled={isRemoving}
                            onClick={() => setConfirmRemoveRepoUrl(null)}
                            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#8B95A7] hover:text-[#F8FAFC]"
                          >
                            {t.resources.cancel}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Repo Sync / Action Error Banner */}
                    {(repo.lastError || repoError) && (
                      <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                        <span className="min-w-0 break-words">
                          {repoError || repo.lastError}
                        </span>
                      </div>
                    )}

                    {/* Catalog Filter Bar */}
                    {catalog.length > 0 && (
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="relative min-w-[200px] flex-1">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8B95A7]" />
                          <input
                            type="text"
                            value={filter.search}
                            onChange={(e) =>
                              updateRepoFilter(repo.url, {
                                search: e.target.value,
                              })
                            }
                            placeholder={t.resources.catalogSearchPlaceholder}
                            className="w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] py-2 pl-9 pr-3 text-xs text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              { id: "ALL", label: t.resources.filterAll },
                              { id: "MOVIE", label: t.resources.filterMovies },
                              { id: "TV", label: t.resources.filterSeries },
                              { id: "ANIME", label: t.resources.filterAnime },
                            ] as { id: ResourceCategoryFilter; label: string }[]
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() =>
                                updateRepoFilter(repo.url, {
                                  mediaType: tab.id,
                                })
                              }
                              className={`px-3 py-1 text-[11px] font-semibold ${
                                filter.mediaType === tab.id
                                  ? "btn-obsidian-ice"
                                  : "btn-obsidian-chip"
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>

                        {availableLanguages.length > 0 && (
                          <select
                            value={filter.language}
                            onChange={(e) =>
                              updateRepoFilter(repo.url, {
                                language: e.target.value,
                              })
                            }
                            className="rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3 py-1.5 text-xs text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60"
                          >
                            <option value="ALL">
                              {t.resources.allLanguages}
                            </option>
                            {availableLanguages.map((lang) => (
                              <option key={lang} value={lang}>
                                {lang.toUpperCase()}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}

                    {/* Catalog Grid */}
                    {filteredCatalog.length === 0 ? (
                      <p className="py-4 text-center text-xs text-[#8B95A7]">
                        {t.resources.noMatchingCatalogSources}
                      </p>
                    ) : (
                      <div className="grid gap-3 md:grid-cols-2">
                        {filteredCatalog.map((item) => {
                          const key = `${repo.url}::${item.id}`;
                          const busyAction = busySourceKeys[key];
                          const itemError = sourceActionErrors[key];

                          return (
                            <div
                              key={item.id}
                              className="flex flex-col justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#171A21] p-4"
                            >
                              <div className="min-w-0 space-y-2">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-semibold text-[#F8FAFC]">
                                        {item.name}
                                      </span>
                                      {item.sha256 && (
                                        <span
                                          title={`${t.resources.sha256Verified}: ${item.sha256}`}
                                          className="inline-flex items-center text-emerald-400"
                                        >
                                          <ShieldCheck className="h-3.5 w-3.5" />
                                        </span>
                                      )}
                                    </div>
                                    <p className="truncate text-[11px] text-[#8B95A7]">
                                      {item.id} ·{" "}
                                      {item.installState === "updateAvailable" &&
                                      item.installedVersion
                                        ? `v${item.installedVersion} → v${item.version}`
                                        : `v${item.version}`}
                                    </p>
                                  </div>

                                  <StatusPlaybackBadges
                                    status={item.status}
                                    playbackMode={item.playbackMode}
                                    t={t}
                                  />
                                </div>

                                {item.description && (
                                  <p className="line-clamp-2 text-xs text-[#8B95A7]">
                                    {item.description}
                                  </p>
                                )}

                                <div className="flex flex-wrap items-center gap-1.5">
                                  {item.supportedTypes.map((st) => (
                                    <span
                                      key={st}
                                      className="rounded-md border border-white/[0.08] bg-[#0B0C10] px-1.5 py-0.5 text-[10px] font-semibold text-[#8B95A7]"
                                    >
                                      {st}
                                    </span>
                                  ))}
                                  {item.languages.map((lang) => (
                                    <span
                                      key={lang}
                                      className="rounded-md border border-white/[0.08] bg-[#111318] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-ice)]"
                                    >
                                      {lang.toUpperCase()}
                                    </span>
                                  ))}
                                </div>
                              </div>

                              <div className="space-y-2 border-t border-white/[0.07] pt-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  {item.installState === "notInstalled" && (
                                    <button
                                      type="button"
                                      disabled={Boolean(busyAction)}
                                      onClick={() =>
                                        handleCatalogSourceAction(
                                          repo.url,
                                          item,
                                          "install"
                                        )
                                      }
                                      className="btn-obsidian-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs"
                                    >
                                      {busyAction === "install" ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Download className="h-3.5 w-3.5" />
                                      )}
                                      <span>
                                        {busyAction === "install"
                                          ? t.resources.installingBtn
                                          : t.resources.installBtn}
                                      </span>
                                    </button>
                                  )}

                                  {item.installState === "updateAvailable" && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={Boolean(busyAction)}
                                        onClick={() =>
                                          handleCatalogSourceAction(
                                            repo.url,
                                            item,
                                            "update"
                                          )
                                        }
                                        className="inline-flex items-center gap-1.5 rounded-[10px] bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-[#08090C] transition-opacity hover:opacity-90 disabled:opacity-50"
                                      >
                                        {busyAction === "update" ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <ArrowUpCircle className="h-3.5 w-3.5" />
                                        )}
                                        <span>
                                          {busyAction === "update"
                                            ? t.resources.updatingBtn
                                            : t.resources.updateBtn}
                                        </span>
                                      </button>

                                      <button
                                        type="button"
                                        disabled={Boolean(busyAction)}
                                        onClick={() =>
                                          handleCatalogSourceAction(
                                            repo.url,
                                            item,
                                            "remove"
                                          )
                                        }
                                        className="inline-flex items-center gap-1 rounded-[10px] border border-white/[0.08] bg-[#111318] px-3 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/15 disabled:opacity-50"
                                      >
                                        {busyAction === "remove" ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <Trash2 className="h-3.5 w-3.5" />
                                        )}
                                        <span>
                                          {busyAction === "remove"
                                            ? t.resources.uninstallingBtn
                                            : t.resources.uninstallBtn}
                                        </span>
                                      </button>
                                    </>
                                  )}

                                  {item.installState === "installed" && (
                                    <>
                                      <span className="inline-flex items-center gap-1.5 rounded-[9px] border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-3 py-1.5 text-xs font-semibold text-emerald-300">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        <span>{t.resources.installedBadge}</span>
                                      </span>

                                      <button
                                        type="button"
                                        disabled={Boolean(busyAction)}
                                        onClick={() =>
                                          handleCatalogSourceAction(
                                            repo.url,
                                            item,
                                            "remove"
                                          )
                                        }
                                        className="inline-flex items-center gap-1 rounded-[10px] border border-white/[0.08] bg-[#111318] px-3 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/15 disabled:opacity-50"
                                      >
                                        {busyAction === "remove" ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <Trash2 className="h-3.5 w-3.5" />
                                        )}
                                        <span>
                                          {busyAction === "remove"
                                            ? t.resources.uninstallingBtn
                                            : t.resources.uninstallBtn}
                                        </span>
                                      </button>
                                    </>
                                  )}
                                </div>

                                {itemError && (
                                  <p className="text-[11px] text-rose-400">
                                    {itemError}
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CROSS-DEVICE SYNC & BACKUP */}
      {activeTab === "sync" && (
        <div className="space-y-5">
          {/* Local Network Sync (Toggleable — auto-deactivated when Cloud Sync is active, can be re-enabled anytime) */}
          <section
            className={`rounded-2xl border transition-colors ${
              lanSyncEnabled
                ? "border-white/[0.10] bg-[#111318] p-5 sm:p-6 space-y-5"
                : "border-white/[0.06] bg-[#111318]/75 p-4 sm:p-5"
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                    lanSyncEnabled
                      ? "border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.12] text-[var(--accent-ice)]"
                      : "border-white/[0.08] bg-white/[0.04] text-[#64748B]"
                  }`}
                >
                  <Smartphone className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-[#F8FAFC] sm:text-lg">
                      {t.resources.lanSyncTitle}
                    </h2>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        lanSyncEnabled
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                          : "border-white/[0.08] bg-[#0B0C10] text-[#64748B]"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          lanSyncEnabled ? "bg-emerald-400" : "bg-[#475569]"
                        }`}
                      />
                      {lanSyncEnabled
                        ? t.resources.syncStateActive
                        : t.resources.syncStateInactive}
                    </span>
                  </div>
                  <p className="mt-0.5 max-w-2xl text-xs text-[#8B95A7]">
                    {!lanSyncEnabled && cloudSyncEnabled
                      ? t.resources.cloudSyncActiveLanHint
                      : t.resources.lanSyncDesc}
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={lanSyncEnabled}
                aria-label={t.resources.lanSyncTitle}
                onClick={handleToggleLanSync}
                className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  lanSyncEnabled
                    ? "border-[var(--accent-ice)]/50 bg-[var(--accent-ice)]/80"
                    : "border-white/[0.12] bg-[#0B0C10]"
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                    lanSyncEnabled ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            {lanSyncEnabled && (
              <div className="space-y-5 border-t border-white/[0.08] pt-5">
                {/* This Device (Pairing Info) */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-[#F8FAFC]">
                        {t.resources.thisDeviceTitle}
                      </h3>
                      <p className="text-xs text-[#8B95A7]">
                        {t.resources.thisDeviceDesc}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        void regeneratePinMutation.mutate();
                      }}
                      disabled={regeneratePinMutation.isPending}
                      className="btn-obsidian-glass flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                    >
                      <RefreshCw
                  className={`h-3.5 w-3.5 text-[var(--accent-ice)] ${
                    regeneratePinMutation.isPending ? "animate-spin" : ""
                  }`}
                />
                <span>{t.resources.regeneratePin}</span>
              </button>
            </div>

            {syncServerInfo?.running ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-white/[0.08] bg-[#0B0C10] p-4">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-[#8B95A7]">
                    {t.resources.lanAddressLabel} · {syncServerInfo.deviceName}
                  </p>
                  <p className="mt-1 font-mono text-base font-semibold tabular-nums text-[#F8FAFC]">
                    {syncServerInfo.host}:{syncServerInfo.port}
                  </p>
                  {syncServerInfo.hosts.length > 1 && (
                    <p className="mt-1 truncate text-[11px] text-[#8B95A7]">
                      {syncServerInfo.hosts.join(", ")}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.09] p-4">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--accent-ice)]">
                      {t.resources.pairingPinLabel}
                    </p>
                    <p className="mt-1 font-mono text-2xl font-bold tracking-[0.25em] tabular-nums text-[#F8FAFC]">
                      {syncServerInfo.pin}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(syncServerInfo.pin);
                      setPinCopied(true);
                      window.setTimeout(() => setPinCopied(false), 2000);
                    }}
                    className="btn-obsidian-primary flex min-h-[40px] items-center gap-1.5 px-3.5 py-2 text-xs"
                  >
                    {pinCopied ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {pinCopied ? t.resources.copied : t.resources.copyPin}
                    </span>
                  </button>
                </div>
              </div>
            ) : startingIosSyncServer || startSyncServerMutation.isPending ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#0B0C10] p-3.5 text-xs text-[#8B95A7]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-ice)]" />
                <span>{t.resources.syncServerStarting}</span>
              </div>
            ) : (
              <div className="flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                <span>{t.resources.syncServerOffline}</span>
                <button
                  type="button"
                  disabled={startSyncServerMutation.isPending}
                  onClick={() => void startSyncServerMutation.mutate()}
                  className="rounded-lg border border-amber-400/40 px-2.5 py-1 font-semibold hover:bg-amber-400/10 disabled:opacity-60"
                >
                  {t.common.retry}
                </button>
              </div>
            )}
                </div>

                {/* Pair & Sync Devices */}
                <div className="space-y-5 border-t border-white/[0.08] pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--accent-ice)]/[0.24] bg-[var(--accent-ice)]/[0.10] text-[var(--accent-ice)]">
                        <Tv className="h-4 w-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-[#F8FAFC]">
                          {t.resources.tvSyncTitle}
                        </h3>
                        <p className="text-xs text-[#8B95A7]">
                          {t.resources.tabTvSyncSubtitle}
                        </p>
                      </div>
                    </div>

              <button
                type="button"
                onClick={() => discoverMutation.mutate()}
                disabled={discoverMutation.isPending}
                className="btn-obsidian-ice flex items-center gap-2 px-4 py-2 text-xs font-semibold"
              >
                {discoverMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-ice)]" />
                ) : (
                  <Radio className="h-4 w-4 text-[var(--accent-ice)]" />
                )}
                <span>
                  {discoverMutation.isPending
                    ? t.resources.discovering
                    : t.resources.discoverBtn}
                </span>
              </button>
            </div>

          {/* Discovered Devices */}
          {discovered.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {discovered.map((dev) => {
                const platformInfo = getDevicePlatformInfo(
                  dev.platform,
                  dev.name,
                  devicePlatformLabels
                );
                const DeviceIcon =
                  platformInfo.kind === "tv"
                    ? Tv
                    : platformInfo.kind === "mobile"
                      ? Smartphone
                      : Monitor;
                return (
                  <button
                    key={`${dev.host}:${dev.port}`}
                    type="button"
                    onClick={() => {
                      setHost(dev.host);
                      setPort(String(dev.port));
                    }}
                    className="btn-obsidian-glass flex items-center gap-2 px-3 py-2 text-xs"
                  >
                    <DeviceIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-ice)]" />
                    <span className="font-medium text-[#F8FAFC]">{dev.name}</span>
                    <span className="rounded-md border border-white/[0.11] bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-[#CBD5E1]">
                      {platformInfo.badge}
                    </span>
                    <span className="text-[#8B95A7]">
                      ({dev.host}:{dev.port})
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Manual Pair Form */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-[#8B95A7]">
              {t.resources.manualPairTitle}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder={t.resources.hostPlaceholder}
                className="min-h-[44px] w-full min-w-0 rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2 text-sm text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
              />
              <input
                type="text"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder={t.resources.portPlaceholder}
                className="min-h-[44px] w-full min-w-0 rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2 text-sm text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
              />
              <input
                type="text"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder={t.resources.pinPlaceholder}
                className="min-h-[44px] w-full min-w-0 rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2 text-sm tracking-widest text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
              />
              <button
                type="button"
                onClick={() => pairMutation.mutate()}
                disabled={
                  pairMutation.isPending || !host.trim() || !pin.trim()
                }
                className="btn-obsidian-primary flex min-h-[44px] items-center justify-center gap-2 px-4 py-2 text-sm"
              >
                <ShieldCheck className="h-4 w-4" />
                <span>
                  {pairMutation.isPending
                    ? t.resources.pairing
                    : t.resources.pairBtn}
                </span>
              </button>
            </div>
          </div>

          {/* Paired Devices */}
          <div className="space-y-2.5 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#F8FAFC]">
                {t.resources.pairedDevices}
              </h3>
              {pairedDevices.length > 0 && (
                <button
                  type="button"
                  onClick={() => syncAllMutation.mutate()}
                  disabled={syncAllMutation.isPending}
                  className="btn-obsidian-ice inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-[var(--accent-ice)] ${
                      syncAllMutation.isPending ? "animate-spin" : ""
                    }`}
                  />
                  <span>
                    {syncAllMutation.isPending
                      ? t.resources.syncing
                      : t.resources.syncAllNow}
                  </span>
                </button>
              )}
            </div>
            {pairedDevices.length === 0 ? (
              <p className="text-xs text-[#8B95A7]">
                {t.resources.noPairedDevices}
              </p>
            ) : (
              <div className="space-y-2">
                {pairedDevices.map((dev) => {
                  const platformInfo = getDevicePlatformInfo(
                    dev.platform,
                    dev.name,
                    devicePlatformLabels
                  );
                  const DeviceIcon =
                    platformInfo.kind === "tv"
                      ? Tv
                      : platformInfo.kind === "mobile"
                        ? Smartphone
                        : Monitor;
                  const outcome = deviceOutcomes[dev.id];
                  const isThisSyncing =
                    syncAllMutation.isPending ||
                    (syncMutation.isPending && syncingDeviceId === dev.id);
                  return (
                    <div
                      key={dev.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#171A21] p-3.5"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.09] bg-[#111318] text-[var(--accent-ice)]">
                          <DeviceIcon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-[#F8FAFC]">
                              {dev.name}
                            </p>
                            <span className="inline-flex items-center rounded-md border border-white/[0.11] bg-white/[0.055] px-2 py-0.5 text-[10px] font-semibold text-[#CBD5E1]">
                              {platformInfo.badge}
                            </span>
                          </div>
                          <p className="text-xs text-[#8B95A7]">
                            {dev.host}:{dev.port} · {t.resources.lastSynced}{" "}
                            {dev.lastSyncedAt
                              ? formatTimestamp(dev.lastSyncedAt)
                              : t.resources.never}
                          </p>
                          {outcome && (
                            <div className="pt-0.5">
                              {outcome.ok ? (
                                <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                                  <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                                  <span>
                                    {t.resources.syncResult}
                                    {outcome.summary
                                      ? ` · ↑${outcome.summary.pushedSources} ↓${outcome.summary.pulledSources} · ⏱${outcome.summary.mergedProgress} · ★${outcome.summary.mergedWatchlist}`
                                      : ""}
                                  </span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/12 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
                                  <XCircle className="h-3 w-3 shrink-0 text-rose-400" />
                                  <span className="break-all">
                                    {outcome.error || t.common.error}
                                  </span>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => syncMutation.mutate(dev.id)}
                          disabled={syncMutation.isPending || syncAllMutation.isPending}
                          className="btn-obsidian-primary flex items-center gap-1.5 px-3.5 py-2 text-xs"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${
                              isThisSyncing ? "animate-spin" : ""
                            }`}
                          />
                          <span>
                            {isThisSyncing
                              ? t.resources.syncing
                              : t.resources.syncNow}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => removeDeviceMutation.mutate(dev.id)}
                          className="rounded-[10px] border border-white/[0.08] bg-[#111318] p-2 text-rose-400 hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Send Source URL to TV / Device */}
          <div className="space-y-2 border-t border-white/[0.08] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium text-[#8B95A7]">
                {t.resources.sendUrlTitle}
              </p>
              {sendUrlTargetLabel && (
                <span className="rounded-md border border-white/[0.08] bg-[#0B0C10] px-2 py-0.5 text-[11px] font-medium text-[#CBD5E1]">
                  {sendUrlTargetLabel}
                </span>
              )}
            </div>
            <div className="flex gap-2">
              <input
                type="url"
                value={sendUrl}
                onChange={(e) => setSendUrl(e.target.value)}
                placeholder="https://..."
                className="min-w-0 flex-1 rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2 text-sm text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
              />
              <button
                type="button"
                onClick={() => sendUrlMutation.mutate()}
                disabled={
                  sendUrlMutation.isPending ||
                  !sendUrl.trim() ||
                  (!host.trim() && pairedDevices.length === 0)
                }
                className="btn-obsidian-glass flex shrink-0 items-center gap-1.5 px-4 py-2 text-xs font-semibold"
              >
                <Send className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                <span>{t.resources.sendUrlBtn}</span>
              </button>
            </div>
          </div>

          {/* Status / SyncSummary Feedback */}
          {tvStatus && (
            <div
              className={`flex items-start gap-2 rounded-xl border p-3 text-xs font-medium ${
                tvStatus.kind === "error"
                  ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                  : tvStatus.kind === "success"
                    ? "border-emerald-400/[0.28] bg-emerald-400/[0.12] text-emerald-300"
                    : "border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.10] text-[#E0F2FE]"
              }`}
            >
              {tvStatus.kind === "error" ? (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              ) : tvStatus.kind === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <Radio className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-ice)]" />
              )}
              <span>{tvStatus.message}</span>
            </div>
          )}
          {syncSummary && (
            <div className="rounded-xl border border-emerald-400/[0.28] bg-emerald-400/[0.12] p-3 text-xs text-emerald-300">
              <span className="font-semibold">{t.resources.syncResult}:</span>{" "}
              ↑ {syncSummary.pushedSources} kaynak, ↓ {syncSummary.pulledSources}{" "}
              kaynak, ⏱ {syncSummary.mergedProgress} ilerleme, ★{" "}
              {syncSummary.mergedWatchlist} izleme listesi
            </div>
          )}
                </div>
              </div>
            )}
          </section>

          {/* Cloud Sync (Toggleable Mode Card — Sign In / Create Account only appears when enabled) */}
          <section
            className={`rounded-2xl border transition-colors ${
              cloudSyncEnabled
                ? "border-sky-400/25 bg-[#111318] p-5 sm:p-6 space-y-5"
                : "border-white/[0.06] bg-[#111318]/75 p-4 sm:p-5"
            }`}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                    cloudSyncEnabled
                      ? "border-sky-400/35 bg-sky-400/15 text-sky-400"
                      : "border-white/[0.08] bg-white/[0.04] text-[#64748B]"
                  }`}
                >
                  <Cloud className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-[#F8FAFC] sm:text-lg">
                      {t.resources.cloudSyncTitle}
                    </h2>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        cloudStatus?.signedIn
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                          : cloudSyncEnabled
                            ? "border-sky-400/30 bg-sky-400/10 text-sky-300"
                            : "border-white/[0.08] bg-[#0B0C10] text-[#64748B]"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          cloudStatus?.signedIn
                            ? "bg-emerald-400"
                            : cloudSyncEnabled
                              ? "bg-sky-400"
                              : "bg-[#475569]"
                        }`}
                      />
                      {cloudStatus?.signedIn
                        ? t.resources.cloudSignedInBadge
                        : cloudSyncEnabled
                          ? t.resources.syncStateActive
                          : t.resources.syncStateInactive}
                    </span>
                  </div>
                  <p className="mt-0.5 max-w-2xl text-xs text-[#8B95A7]">
                    {cloudSyncEnabled
                      ? t.resources.cloudSyncDesc
                      : t.resources.cloudSyncDisabledHint}
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={cloudSyncEnabled}
                aria-label={t.resources.cloudSyncTitle}
                onClick={handleToggleCloudSync}
                className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  cloudSyncEnabled
                    ? "border-sky-400/50 bg-sky-500/80"
                    : "border-white/[0.12] bg-[#0B0C10]"
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                    cloudSyncEnabled ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            {cloudSyncEnabled && (
              <div className="border-t border-white/[0.08] pt-5">
            {!cloudStatus?.signedIn ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/[0.08] bg-[#171A21] p-4">
                  <button
                    type="button"
                    onClick={() => openCloudAuthModal("signin")}
                    className="btn-obsidian-primary flex min-h-[42px] items-center justify-center gap-2 px-5 py-2 text-xs font-semibold sm:text-sm"
                  >
                    <Cloud className="h-4 w-4" />
                    <span>{t.resources.cloudSignInBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCloudAuthModal("signup")}
                    className="btn-obsidian-ice flex min-h-[42px] items-center justify-center gap-2 px-5 py-2 text-xs font-semibold sm:text-sm"
                  >
                    <UserPlus className="h-4 w-4 text-[var(--accent-ice)]" />
                    <span>{t.resources.cloudSignUpBtn}</span>
                  </button>
                </div>

                {cloudEmailConfirmRequired && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs font-medium text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <span>{t.resources.cloudEmailConfirmBanner}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#171A21] p-4">
                  <div className="min-w-0 space-y-1">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-[#8B95A7]">
                      {t.resources.cloudAccountLabel}
                    </p>
                    <p className="truncate text-sm font-semibold text-[#F8FAFC]">
                      {cloudStatus.email || cloudStatus.userId}
                    </p>
                    <p className="text-xs text-[#8B95A7]">
                      {t.resources.lastSynced}{" "}
                      {cloudStatus.lastSyncedAt
                        ? formatTimestamp(cloudStatus.lastSyncedAt)
                        : t.resources.never}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => cloudSyncNowMutation.mutate()}
                      disabled={
                        cloudSyncNowMutation.isPending ||
                        cloudSignOutMutation.isPending
                      }
                      className="btn-obsidian-primary flex min-h-[40px] items-center gap-1.5 px-4 py-2 text-xs"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          cloudSyncNowMutation.isPending ? "animate-spin" : ""
                        }`}
                      />
                      <span>
                        {cloudSyncNowMutation.isPending
                          ? t.resources.cloudSyncing
                          : t.resources.cloudSyncNowBtn}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => cloudSignOutMutation.mutate()}
                      disabled={cloudSignOutMutation.isPending}
                      className="btn-obsidian-glass flex min-h-[40px] items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/15"
                    >
                      {cloudSignOutMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LogOut className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {cloudSignOutMutation.isPending
                          ? t.resources.cloudSigningOut
                          : t.resources.cloudSignOutBtn}
                      </span>
                    </button>
                  </div>
                </div>

                {(cloudSyncFeedback || cloudStatus.lastError) && (
                  <div
                    className={`flex items-start gap-2 rounded-xl border p-3 text-xs font-medium ${
                      cloudSyncFeedback?.kind === "success"
                        ? "border-emerald-400/[0.28] bg-emerald-400/[0.12] text-emerald-300"
                        : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                    }`}
                  >
                    {cloudSyncFeedback?.kind === "success" ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    )}
                    <span className="break-all">
                      {cloudSyncFeedback?.message || cloudStatus.lastError}
                    </span>
                  </div>
                )}

                <div className="space-y-2.5 border-t border-white/[0.08] pt-4">
                  <div className="flex items-center gap-2">
                    <Tv className="h-4 w-4 text-[var(--accent-ice)]" />
                    <p className="text-sm font-semibold text-[#F8FAFC]">
                      {t.resources.cloudLinkTvTitle}
                    </p>
                  </div>
                  <p className="text-xs text-[#8B95A7]">
                    {t.resources.cloudLinkTvDesc}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      maxLength={6}
                      value={cloudDeviceCode}
                      onChange={(e) =>
                        setCloudDeviceCode(
                          e.target.value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase()
                        )
                      }
                      placeholder={t.resources.cloudLinkTvPlaceholder}
                      className="min-h-[44px] w-full flex-1 rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2 font-mono text-sm tracking-[0.2em] text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60 sm:max-w-[220px]"
                    />
                    <button
                      type="button"
                      disabled={
                        cloudApproveDeviceMutation.isPending ||
                        cloudDeviceCode.trim().length !== 6
                      }
                      onClick={() =>
                        cloudApproveDeviceMutation.mutate(
                          cloudDeviceCode.trim()
                        )
                      }
                      className="btn-obsidian-ice flex min-h-[44px] items-center justify-center gap-2 px-4 py-2 text-xs font-semibold"
                    >
                      {cloudApproveDeviceMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-ice)]" />
                      ) : (
                        <Check className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                      )}
                      <span>
                        {cloudApproveDeviceMutation.isPending
                          ? t.resources.cloudLinkTvApproving
                          : t.resources.cloudLinkTvApproveBtn}
                      </span>
                    </button>
                  </div>

                  {cloudLinkFeedback && (
                    <div
                      className={`flex items-start gap-2 rounded-xl border p-3 text-xs font-medium ${
                        cloudLinkFeedback.kind === "success"
                          ? "border-emerald-400/[0.28] bg-emerald-400/[0.12] text-emerald-300"
                          : "border-rose-500/30 bg-rose-500/10 text-rose-300"
                      }`}
                    >
                      {cloudLinkFeedback.kind === "success" ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                      )}
                      <span className="break-all">
                        {cloudLinkFeedback.message}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
              </div>
            )}
          </section>

          {/* JSON Backup / Restore */}
          <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5 sm:p-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#818CF8]/30 bg-[#818CF8]/15 text-[#818CF8]">
                <HardDriveDownload className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#F8FAFC] sm:text-lg">
                  {t.resources.backupTitle}
                </h2>
                <p className="text-xs text-[#8B95A7]">
                  {t.resources.backupDesc}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => void handleCopyBackupJson()}
                className="btn-obsidian-glass flex min-h-[40px] items-center gap-2 px-4 py-2 text-xs font-semibold"
              >
                <Copy className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                <span>{t.resources.copyBackupJson}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadBackupJson()}
                className="btn-obsidian-glass flex min-h-[40px] items-center gap-2 px-4 py-2 text-xs font-semibold"
              >
                <Download className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                <span>{t.resources.downloadBackupJson}</span>
              </button>
            </div>

            <div className="space-y-2.5 border-t border-white/[0.08] pt-4">
              <textarea
                rows={3}
                value={backupInput}
                onChange={(e) => setBackupInput(e.target.value)}
                placeholder={t.resources.importBackupPlaceholder}
                className="w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] p-3 font-mono text-xs text-[#F8FAFC] placeholder-[#8B95A7] outline-none focus:border-[var(--accent-ice)]/60"
              />
              <button
                type="button"
                disabled={importBackupMutation.isPending || !backupInput.trim()}
                onClick={() => importBackupMutation.mutate(backupInput.trim())}
                className="btn-obsidian-primary flex min-h-[40px] items-center gap-2 px-4 py-2 text-xs"
              >
                {importBackupMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>
                  {importBackupMutation.isPending
                    ? t.resources.importingBackup
                    : t.resources.importBackupBtn}
                </span>
              </button>
              {backupStatus && (
                <p className="text-xs font-medium text-[var(--accent-ice)]">
                  {backupStatus}
                </p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Cloud Sync Auth Modal (Popup Window) */}
      {cloudAuthModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cloud-auth-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget && !cloudAuthMutation.isPending) {
              setCloudAuthModalOpen(false);
            }
          }}
        >
          <div className="relative w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-white/[0.12] bg-[#111318] p-6 shadow-[0_24px_64px_rgba(0,0,0,0.65)]">
            <button
              type="button"
              onClick={() => {
                if (!cloudAuthMutation.isPending) setCloudAuthModalOpen(false);
              }}
              aria-label={t.common.close}
              className="absolute right-4 top-4 rounded-lg p-1.5 text-[#8B95A7] transition-colors hover:bg-white/[0.08] hover:text-[#F8FAFC]"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="flex items-start gap-3 pr-8">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-sky-400/30 bg-sky-400/10 text-sky-400">
                <Cloud className="h-5 w-5" />
              </div>
              <div>
                <h3
                  id="cloud-auth-modal-title"
                  className="text-base font-semibold text-[#F8FAFC] sm:text-lg"
                >
                  {t.resources.cloudAuthModalTitle}
                </h3>
                <p className="mt-0.5 text-xs text-[#8B95A7]">
                  {t.resources.cloudAuthModalSubtitle}
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-1 rounded-xl border border-white/[0.08] bg-[#0B0C10] p-1">
              <button
                type="button"
                onClick={() => {
                  setCloudAuthMode("signin");
                  setCloudAuthError(null);
                  setCloudConfirmPassword("");
                }}
                className={`rounded-lg py-2 text-xs font-semibold transition-all ${
                  cloudAuthMode === "signin"
                    ? "bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                    : "text-[#8B95A7] hover:text-[#F8FAFC]"
                }`}
              >
                {t.resources.cloudModeSignIn}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCloudAuthMode("signup");
                  setCloudAuthError(null);
                  setCloudEmailConfirmRequired(false);
                }}
                className={`rounded-lg py-2 text-xs font-semibold transition-all ${
                  cloudAuthMode === "signup"
                    ? "bg-[#1F242E] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                    : "text-[#8B95A7] hover:text-[#F8FAFC]"
                }`}
              >
                {t.resources.cloudModeSignUp}
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (cloudAuthMutation.isPending) return;
                if (!cloudEmail.trim()) return;
                if (cloudPassword.length < 6) {
                  setCloudAuthError(t.resources.cloudPasswordTooShort);
                  return;
                }
                if (
                  cloudAuthMode === "signup" &&
                  cloudPassword !== cloudConfirmPassword
                ) {
                  setCloudAuthError(t.resources.cloudPasswordMismatch);
                  return;
                }
                setCloudAuthError(null);
                cloudAuthMutation.mutate();
              }}
              className="mt-5 space-y-4"
            >
              <div className="space-y-1.5">
                <label
                  htmlFor="cloud-auth-email"
                  className="block text-xs font-medium text-[#CBD5E1]"
                >
                  {t.resources.cloudEmailLabel}
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="cloud-auth-email"
                    type="email"
                    autoComplete="email"
                    autoFocus
                    value={cloudEmail}
                    onChange={(e) => setCloudEmail(e.target.value)}
                    placeholder={t.resources.cloudEmailPlaceholder}
                    className="min-h-[44px] w-full rounded-[10px] border border-white/[0.10] bg-[#0B0C10] pl-10 pr-3.5 py-2 text-sm text-[#F8FAFC] placeholder-[#64748B] outline-none focus:border-[var(--accent-ice)]/60"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="cloud-auth-password"
                  className="block text-xs font-medium text-[#CBD5E1]"
                >
                  {t.resources.cloudPasswordLabel}
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                  <input
                    id="cloud-auth-password"
                    type={showCloudPassword ? "text" : "password"}
                    autoComplete={
                      cloudAuthMode === "signup"
                        ? "new-password"
                        : "current-password"
                    }
                    value={cloudPassword}
                    onChange={(e) => setCloudPassword(e.target.value)}
                    placeholder={t.resources.cloudPasswordPlaceholder}
                    className="min-h-[44px] w-full rounded-[10px] border border-white/[0.10] bg-[#0B0C10] pl-10 pr-10 py-2 text-sm text-[#F8FAFC] placeholder-[#64748B] outline-none focus:border-[var(--accent-ice)]/60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCloudPassword((v) => !v)}
                    aria-label={
                      showCloudPassword
                        ? t.resources.cloudHidePassword
                        : t.resources.cloudShowPassword
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-[#8B95A7] hover:text-[#F8FAFC]"
                  >
                    {showCloudPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              {cloudAuthMode === "signup" && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="cloud-auth-password-confirm"
                    className="block text-xs font-medium text-[#CBD5E1]"
                  >
                    {t.resources.cloudConfirmPasswordLabel}
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <input
                      id="cloud-auth-password-confirm"
                      type={showCloudPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={cloudConfirmPassword}
                      onChange={(e) => setCloudConfirmPassword(e.target.value)}
                      placeholder={t.resources.cloudConfirmPasswordPlaceholder}
                      className={`min-h-[44px] w-full rounded-[10px] border bg-[#0B0C10] pl-10 pr-3.5 py-2 text-sm text-[#F8FAFC] placeholder-[#64748B] outline-none ${
                        cloudConfirmPassword.length > 0 &&
                        cloudConfirmPassword !== cloudPassword
                          ? "border-rose-500/60 focus:border-rose-400"
                          : "border-white/[0.10] focus:border-[var(--accent-ice)]/60"
                      }`}
                    />
                  </div>
                  {cloudConfirmPassword.length > 0 &&
                    cloudConfirmPassword !== cloudPassword && (
                      <p className="text-[11px] font-medium text-rose-400">
                        {t.resources.cloudPasswordMismatch}
                      </p>
                    )}
                </div>
              )}

              {cloudEmailConfirmRequired && (
                <div className="space-y-2.5 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3.5 text-xs font-medium text-amber-200">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <span>{t.resources.cloudEmailConfirmBanner}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCloudAuthMode("signin");
                      setCloudEmailConfirmRequired(false);
                      setCloudAuthError(null);
                    }}
                    className="rounded-lg border border-amber-300/30 bg-amber-400/15 px-3 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-400/25"
                  >
                    {t.resources.cloudSwitchToSignIn}
                  </button>
                </div>
              )}

              {cloudAuthError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs font-medium text-rose-300">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <span className="break-all">{cloudAuthError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={
                  cloudAuthMutation.isPending ||
                  !cloudEmail.trim() ||
                  cloudPassword.length < 6 ||
                  (cloudAuthMode === "signup" &&
                    cloudPassword !== cloudConfirmPassword)
                }
                className="btn-obsidian-primary flex min-h-[46px] w-full items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold"
              >
                {cloudAuthMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : cloudAuthMode === "signup" ? (
                  <UserPlus className="h-4 w-4" />
                ) : (
                  <Cloud className="h-4 w-4" />
                )}
                <span>
                  {cloudAuthMutation.isPending
                    ? cloudAuthMode === "signup"
                      ? t.resources.cloudSigningUp
                      : t.resources.cloudSigningIn
                    : cloudAuthMode === "signup"
                      ? t.resources.cloudSignUpBtn
                      : t.resources.cloudSignInBtn}
                </span>
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
