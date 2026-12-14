import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Search } from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { isMobileOS, useIsMobileLayout } from "../lib/platform";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/appStore";

export function TopBar() {
  const { t } = usePreferences();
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

        {/* Cross-Device Sync Status Pill */}
        <button
          type="button"
          onClick={openSyncTab}
          title={t.resources.tabTvSync}
          className={`relative flex min-h-[38px] items-center gap-1.5 rounded-[10px] border px-2.5 py-1.5 text-xs font-medium transition-colors sm:gap-2 sm:px-3 ${
            pairedDevices.length > 0
              ? "border-[var(--accent-ice)]/[0.32] bg-[var(--accent-ice)]/[0.11] text-[#E0F2FE] hover:bg-[var(--accent-ice)]/[0.18]"
              : "border-white/[0.08] bg-[#111318] text-[#8B95A7] hover:border-white/[0.16] hover:bg-[#171A21] hover:text-[#F8FAFC]"
          }`}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${
              pairedDevices.length > 0 ? "text-[var(--accent-ice)]" : ""
            }`}
          />
          {pairedDevices.length > 0 && (
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)] sm:hidden" />
          )}
          <span className="hidden sm:inline">
            {pairedDevices.length > 0
              ? `${t.topbar.tvSynced} (${pairedDevices.length})`
              : t.topbar.tvNotPaired}
          </span>
        </button>
      </div>
    </header>
  );
}
