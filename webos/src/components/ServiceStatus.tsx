import { diagnostic } from "../lib/diagnostic";
import { transport } from "../lib/lunaClient";
import { useTvStore } from "../store/tvStore";

export function ServiceStatus({ compact = false, hideRepository = false }: { compact?: boolean; hideRepository?: boolean }) {
  const tr = useTvStore(s => s.preferences.language === "tr");
  const connecting = useTvStore(s => s.connecting);
  const refreshing = useTvStore(s => s.refreshing);
  const backend = useTvStore(s => s.backend);
  const failure = useTvStore(s => s.failure);
  const repos = useTvStore(s => s.repositories);
  const retry = useTvStore(s => s.bootstrap);
  const remote = !hideRepository && repos.find(r => r.repository.lastError)?.repository.lastError;
  const last = repos.reduce((max, r) => Math.max(max, r.repository.lastSyncedAt || 0), 0);
  const label = connecting ? (tr ? "Bağlanıyor…" : "Connecting…")
    : failure ? (tr ? "Servise erişilemiyor" : "Service unavailable")
    : remote ? (tr ? "Servis hazır · Depo güncellenemedi" : "Service ready · Repository refresh failed")
    : (tr ? "Hazır" : "Ready");
  if (compact && !failure && !remote && !connecting) return null;
  return (
    <section className="tv-panel" style={{ display: "flex", alignItems: "center", gap: 20, marginBottom: 16 }}>
      <div role="status" style={{ flex: 1 }}>
        <strong>{transport()} · {label}</strong> {failure || (remote && diagnostic(remote))}
        {!compact && <p className="tv-subtitle">
          TV v{__APP_VERSION__} r2 · {tr ? "Servis" : "Service"} {backend || "—"} ·
          {tr ? " Son depo güncellemesi " : " Last repository sync "}{last ? new Date(last).toLocaleString() : "—"}
        </p>}
      </div>
      <button type="button" data-tv-focusable="true" className="tv-btn" disabled={connecting || refreshing}
        onClick={() => void retry()}>{refreshing ? (tr ? "Yenileniyor…" : "Refreshing…") : (tr ? "Yeniden dene" : "Retry")}</button>
    </section>
  );
}
