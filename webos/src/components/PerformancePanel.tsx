import { useState } from "react";
import { timings } from "../lib/performance";
import { clearCatalog } from "../lib/catalogCache";

export function PerformancePanel({ tr }: { tr: boolean }) {
  const [stats, setStats] = useState(() => ({ ...timings }));
  const rows = [
    [tr ? "Yerel veriler hazır" : "Local data ready", stats.ready],
    [tr ? "Ana sayfa" : "Home", stats.home],
    [tr ? "Kategori" : "Browse", stats.browse],
    [tr ? "Arama" : "Search", stats.search],
    [tr ? "Yayın bağlantıları" : "Stream links", stats.streams],
    [tr ? "Oynatma başlangıcı" : "Playback start", stats.play],
    [tr ? "Odak işlemi" : "Focus handling", stats.focus],
    [tr ? "Sonraki kareye kadar" : "Until next frame", stats.frames],
  ];
  return <section className="tv-panel">
    <h2 className="tv-section-title">{tr ? "Performans" : "Performance"}</h2>
    <p className="tv-subtitle">{tr ? "Bu oturumdaki son ölçümler" : "Latest measurements this session"}
      {" · "}{stats.calls} RPC · {stats.hits} {tr ? "önbellek isabeti" : "cache hits"}</p>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12, margin: "16px 0" }}>
      {rows.map(([name, value]) => <span key={name}>{name} · <strong>{value ? value + " ms" : "—"}</strong></span>)}
    </div>
    <button className="tv-btn" data-tv-focusable="true" onClick={() => setStats({ ...timings })}>
      {tr ? "Ölçümleri yenile" : "Refresh measurements"}
    </button>{" "}
    <button className="tv-btn" data-tv-focusable="true" onClick={() => { clearCatalog(); setStats({ ...timings }); }}>
      {tr ? "Katalog önbelleğini temizle" : "Clear catalog cache"}
    </button>
  </section>;
}
