import { useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { usePreferences } from "../hooks/usePreferences";
import { getAndroidUpdateBridge, useUpdaterStore } from "../hooks/useUpdater";
import { isAndroidRuntime, isIOSRuntime, isMobileOS } from "../lib/platform";
import { api } from "../lib/tauri";

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function UpdateModal() {
  const { t } = usePreferences();
  const [sourceCopied, setSourceCopied] = useState(false);
  const mobileOS = isMobileOS();
  const androidRuntime = isAndroidRuntime();
  const iosRuntime = isIOSRuntime();
  const {
    modalOpen,
    status,
    updateInfo,
    progress,
    installOutcome,
    error,
    closeModal,
    installUpdate,
    retryAndroidInstall,
    openAndroidUnknownSources,
    dismissVersion,
  } = useUpdaterStore();

  if (!modalOpen || !updateInfo) return null;

  const hasNativeAndroidUpdater =
    androidRuntime && Boolean(getAndroidUpdateBridge()?.downloadAndInstallApk) && Boolean(updateInfo.mobileAsset);

  const isBusy =
    (!mobileOS || hasNativeAndroidUpdater) &&
    (status === "downloading" ||
      status === "verifying" ||
      status === "installing");

  const asset = mobileOS ? updateInfo.mobileAsset : updateInfo.desktopAsset;
  const sideStoreSourceUrl =
    updateInfo.altstoreSourceUrl ||
    "https://github.com/merteren97/AtrisStream/releases/latest/download/altstore-source.json";
  const iosIpaDownloadUrl =
    updateInfo.iosUnsignedIpa?.url ||
    updateInfo.mobileAsset?.url ||
    updateInfo.releaseUrl;
  const mobileDownloadUrl = iosRuntime
    ? iosIpaDownloadUrl
    : updateInfo.mobileAsset?.url || updateInfo.releaseUrl;
  const isShaVerified =
    Boolean(asset?.sha256) &&
    ((status === "installed" && Boolean(installOutcome?.sha256Verified)) ||
      progress?.stage === "installing" ||
      progress?.stage === "done");
  const percent = Math.round(progress?.percent ?? 0);
  const stageLabel =
    progress?.stage === "verifying"
      ? t.updates.stages.verifying
      : progress?.stage === "installing"
        ? t.updates.stages.installing
        : progress?.stage === "done"
          ? t.updates.stages.done
          : t.updates.stages.downloading;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-white/[0.10] bg-[#111318]/95 shadow-2xl backdrop-blur-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0B0C10]/80 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.12] text-[var(--accent-ice)]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                {t.updates.availableTitle}
              </h2>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[#8B95A7]">
                <span>v{updateInfo.currentVersion}</span>
                <ArrowRight className="h-3 w-3 text-[var(--accent-ice)]" />
                <span className="rounded bg-[var(--accent-ice)]/[0.14] px-1.5 py-0.5 font-semibold text-[var(--accent-ice)]">
                  v{updateInfo.latestVersion}
                </span>
              </div>
            </div>
          </div>

          {!isBusy && (
            <button
              onClick={closeModal}
              className="rounded-[9px] p-1.5 text-[#8B95A7] transition-colors hover:bg-[#171A21] hover:text-[#F8FAFC]"
              aria-label={t.common.close}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="space-y-4 px-6 py-5">
          {/* Metadata badges */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {asset && (
              <span className="rounded-lg border border-white/[0.08] bg-[#0B0C10] px-2.5 py-1 text-[#CBD5E1]">
                {t.updates.fileSize}: {formatBytes(asset.size)}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-2.5 py-1 font-medium text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              {isShaVerified
                ? t.updates.sha256Verified
                : asset?.sha256
                  ? t.updates.sha256Protected
                  : t.updates.sha256Pending}
            </span>
          </div>

          {/* Release Notes */}
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#8B95A7]">
              {t.updates.releaseNotes}
            </p>
            <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border border-white/[0.08] bg-[#0B0C10] p-3.5 text-xs leading-relaxed text-[#CBD5E1]">
              {updateInfo.releaseNotes.trim() || t.updates.noReleaseNotes}
            </div>
          </div>

          {/* Progress Bar */}
          {isBusy && progress && (
            <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#0B0C10] p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 font-medium text-[var(--accent-ice)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {stageLabel}
                </span>
                <span className="tabular-nums text-[#8B95A7]">
                  {formatBytes(progress.downloadedBytes)}
                  {progress.totalBytes
                    ? ` / ${formatBytes(progress.totalBytes)} (${percent}%)`
                    : ""}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#1F242E]">
                <div
                  className="h-full rounded-full bg-[var(--accent-ice)] transition-all duration-150"
                  style={{ width: `${Math.max(4, Math.min(100, percent))}%` }}
                />
              </div>
            </div>
          )}

          {/* Installed Banner */}
          {status === "installed" && installOutcome && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-400/[0.28] bg-emerald-400/[0.12] p-3 text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>
                {installOutcome.installerLaunched
                  ? t.updates.installerLaunched
                  : installOutcome.message}
              </span>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {!mobileOS && !asset && (
            <p className="text-xs text-amber-300">
              {t.updates.noDesktopAsset}
            </p>
          )}

          {mobileOS && androidRuntime && (
            <div className="space-y-3">
              <div className="rounded-xl border border-emerald-400/[0.28] bg-emerald-400/[0.12] p-3 text-xs text-emerald-200">
                {t.updates.mobileAndroidNote}
              </div>
              {status === "permission_required" && (
                <div className="space-y-2.5 rounded-xl border border-amber-400/35 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                  <p>{t.updates.mobileAndroidPermissionNeeded}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={openAndroidUnknownSources}
                      className="btn-obsidian-primary inline-flex min-h-[38px] items-center gap-1.5 px-3 py-1.5 text-xs"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>{t.updates.mobileAndroidAllowUnknownBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={retryAndroidInstall}
                      className="btn-obsidian-ice inline-flex min-h-[38px] items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{t.updates.mobileAndroidRetryInstallBtn}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {mobileOS && iosRuntime && (
            <div className="space-y-3 rounded-xl border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.10] p-3.5 text-xs text-slate-200">
              <p>{t.updates.mobileIosSourceNote}</p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void api.openExternalUrl(
                      `livecontainer://install?url=${encodeURIComponent(iosIpaDownloadUrl)}`
                    )
                  }
                  className="btn-obsidian-primary inline-flex min-h-[40px] items-center gap-1.5 px-3.5 py-2 text-xs"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t.updates.mobileIosLiveContainerBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void api.openExternalUrl(
                      `livecontainer://source?url=${encodeURIComponent(sideStoreSourceUrl)}`
                    )
                  }
                  className="btn-obsidian-ice inline-flex min-h-[40px] items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                >
                  <ExternalLink className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
                  <span>{t.updates.mobileIosLiveContainerSourceBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void api.openExternalUrl(
                      `sidestore://source?url=${encodeURIComponent(sideStoreSourceUrl)}`
                    )
                  }
                  className="btn-obsidian-glass inline-flex min-h-[40px] items-center gap-1.5 px-3.5 py-2 text-xs font-medium"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>{t.updates.mobileIosSideStoreBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(sideStoreSourceUrl);
                    setSourceCopied(true);
                    window.setTimeout(() => setSourceCopied(false), 2000);
                  }}
                  title={
                    sourceCopied
                      ? t.updates.mobileIosSourceCopied
                      : t.updates.mobileIosCopySourceBtn
                  }
                  aria-label={
                    sourceCopied
                      ? t.updates.mobileIosSourceCopied
                      : t.updates.mobileIosCopySourceBtn
                  }
                  className="btn-obsidian-glass inline-flex h-[40px] w-[40px] shrink-0 items-center justify-center"
                >
                  {sourceCopied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-[#CBD5E1]">
                {t.updates.mobileIosLiveContainerHint}
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0B0C10]/70 px-6 py-4">
          <button
            onClick={dismissVersion}
            disabled={isBusy}
            className="rounded-[10px] px-3 py-2 text-xs font-medium text-[#8B95A7] transition-colors hover:bg-[#171A21] hover:text-[#F8FAFC] disabled:opacity-40"
          >
            {t.updates.skipVersion}
          </button>

          <div className="flex items-center gap-2">
            <button
              onClick={closeModal}
              disabled={isBusy}
              className="btn-obsidian-glass px-4 py-2 text-xs font-semibold disabled:opacity-40"
            >
              {t.updates.later}
            </button>
            {mobileOS && !hasNativeAndroidUpdater ? (
              <button
                onClick={() => void api.openExternalUrl(mobileDownloadUrl)}
                className="btn-obsidian-primary inline-flex min-h-[40px] items-center gap-2 px-4 py-2 text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                <span>
                  {iosRuntime
                    ? t.updates.mobileIosDownloadIpaBtn
                    : t.updates.mobileAndroidDownloadBtn}
                </span>
              </button>
            ) : (
              <button
                onClick={() =>
                  status === "permission_required"
                    ? retryAndroidInstall()
                    : void installUpdate()
                }
                disabled={isBusy || !asset || status === "installed"}
                className="btn-obsidian-primary inline-flex min-h-[40px] items-center gap-2 px-4 py-2 text-xs"
              >
                {isBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>
                  {isBusy
                    ? t.updates.installing
                    : status === "permission_required"
                      ? t.updates.mobileAndroidRetryInstallBtn
                      : t.updates.installBtn}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
