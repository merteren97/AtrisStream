import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, Loader2, RefreshCw, Search } from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { isMobileOS, useIsMobileLayout } from "../lib/platform";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";

export function TopBar() {
  const { t } = usePreferences();
  const queryClient = useQueryClient();
  const mobileOS = isMobileOS();
  const isMobileLayout = useIsMobileLayout();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const activeSourceId = useAppStore((s) => s.activeSourceId);
  const setActiveSourceId = useAppStore((s) => s.setActiveSourceId);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const navigate = useAppStore((s) => s.navigate);
  const openSyncTab = useAppStore((s) => s.openSyncTab);

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const { data: pairedDevices = [] } = useQuery({
    queryKey: ["pairedDevices"],
    queryFn: api.getPairedDevices,
  });

  const { data: cloudStatus } = useQuery({
    queryKey: ["cloudSyncStatus"],
    queryFn: api.cloudSyncStatus,
  });

  const quickCloudSyncMutation = useMutation({
    mutationFn: api.cloudSyncNow,
    onSuccess: (res) => {
      queryClient.setQueryData(["cloudSyncStatus"], res.status);
      if (res.pulledCount > 0) {
        queryClient.invalidateQueries({ queryKey: ["sources"] });
        queryClient.invalidateQueries({ queryKey: ["watchlist"] });
        queryClient.invalidateQueries({ queryKey: ["continueWatching"] });
        queryClient.invalidateQueries({ queryKey: ["allProgress"] });
        queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
      }
    },
  });

  const cloudActive = Boolean(cloudStatus?.signedIn);
  const enabledSources = sources.filter((s) => s.enabled);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useAppStore.getState().playerSession) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
        navigate("search");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  return (
    <header
      className={`flex h-14 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#08090C]/88 px-3 backdrop-blur-xl md:h-16 md:gap-4 md:px-6 ${
        mobileOS ? "" : ""
      }`}
    >
      {/* Quick Search */}
      <div className="relative flex min-w-0 max-w-md flex-1 items-center">
        <Search className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#8B95A7]" />
        <input
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            if (e.target.value.trim().length > 0) {
              navigate("search");
            }
          }}
          onFocus={() => navigate("search")}
          placeholder={
            isMobileLayout
              ? t.topbar.quickSearchPlaceholderMobile
              : t.topbar.quickSearchPlaceholder
          }
          className="w-full min-w-0 rounded-[10px] border border-white/[0.08] bg-[#111318] py-2 pl-9 pr-3 text-sm text-[#F8FAFC] placeholder-[#8B95A7] outline-none transition-colors focus:border-[var(--accent-ice)]/60 md:pl-10 md:pr-4"
        />
      </div>

      {/* Right controls */}
      <div className="flex shrink-0 items-center gap-2 md:gap-3">
        {/* Source Selector */}
        <select
          value={activeSourceId ?? ""}
          onChange={(e) => setActiveSourceId(e.target.value || null)}
          className="max-w-[115px] truncate rounded-[10px] border border-white/[0.08] bg-[#111318] px-3 py-2 text-xs font-medium text-[#F8FAFC] outline-none transition-colors hover:border-white/[0.16] focus:border-[var(--accent-ice)]/60 sm:max-w-[170px]"
        >
          <option value="">{t.topbar.allSources}</option>
          {enabledSources.map((src) => (
            <option key={src.id} value={src.id}>
              {src.name}
            </option>
          ))}
        </select>

        {/* Minimalist Cross-Device Sync Icon Button (Cloud-aware) */}
        {cloudActive ? (
          <button
            type="button"
            onClick={() => {
              if (!quickCloudSyncMutation.isPending) {
                quickCloudSyncMutation.mutate();
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              openSyncTab();
            }}
            disabled={quickCloudSyncMutation.isPending}
            title={`${t.resources.cloudSyncTitle} · ${cloudStatus?.email || ""}`}
            aria-label={t.resources.cloudSyncTitle}
            className="relative flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border border-sky-400/30 bg-sky-400/10 text-sky-300 transition-colors hover:border-sky-400/50 hover:bg-sky-400/18 disabled:opacity-60"
          >
            {quickCloudSyncMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin text-sky-300" />
            ) : (
              <Cloud className="h-4 w-4" />
            )}
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]" />
          </button>
        ) : (
          <button
            type="button"
            onClick={openSyncTab}
            title={
              pairedDevices.length > 0
                ? `${t.topbar.tvSynced} (${pairedDevices.length})`
                : t.resources.tabTvSync
            }
            aria-label={t.resources.tabTvSync}
            className={`relative flex h-[38px] w-[38px] items-center justify-center rounded-[10px] border transition-colors ${
              pairedDevices.length > 0
                ? "border-[var(--accent-ice)]/[0.32] bg-[var(--accent-ice)]/[0.11] text-[var(--accent-ice)] hover:bg-[var(--accent-ice)]/[0.18]"
                : "border-white/[0.08] bg-[#111318] text-[#8B95A7] hover:border-white/[0.16] hover:bg-[#171A21] hover:text-[#F8FAFC]"
            }`}
          >
            <RefreshCw className="h-4 w-4" />
            {pairedDevices.length > 0 && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]" />
            )}
          </button>
        )}
      </div>
    </header>
  );
}
