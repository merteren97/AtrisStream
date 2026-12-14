import { useSessionActivity } from "../lib/sessionActivity";
import { diagnostic } from "../lib/diagnostic";
import { ServiceStatus } from "../components/ServiceStatus";
import { TvField } from "../components/TvField";
import {
  ArrowUp,
  CheckCircle2,
  FolderGit2,
  Link2,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { translate } from "../lib/i18n";
import { tvApi } from "../lib/lunaClient";
import { useTvStore } from "../store/tvStore";
import { LocalSyncServerInfo, MediaType, PairedDevice } from "../types";

const OFFICIAL_REPO_URL =
  "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/repo.json";

type ResourceTab = "installed" | "repos" | "lan";
type CategoryFilter = "ALL" | MediaType;

export function ResourcesPage() {
  const sources = useTvStore((s) => s.sources);
  const repositories = useTvStore((s) => s.repositories);
  const updateBadgeCount = useTvStore((s) => s.updateBadgeCount);
  const prefs = useTvStore((s) => s.preferences);
  const refreshSourcesAndRepos = useTvStore((s) => s.refreshSourcesAndRepos);
  const t = (k: Parameters<typeof translate>[1]) => translate(prefs.language, k);

  const [activeTab, setActiveTab] = useState<ResourceTab>(() =>
    sources.length === 0 && repositories.length > 0 ? "repos" : "installed"
  );
  const [userPickedTab, setUserPickedTab] = useState(false);

  useEffect(() => {
    if (!userPickedTab && sources.length === 0 && repositories.length > 0 && activeTab !== "repos") {
      setActiveTab("repos");
    }
  }, [userPickedTab, sources.length, repositories.length, activeTab]);
  const [catFilter, setCatFilter] = useState<CategoryFilter>("ALL");
  const [addUrlInput, setAddUrlInput] = useState("");
  const [repoUrlInput, setRepoUrlInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tab: ResourceTab; text: string } | null>(null);
  const setStatusMsg = (text: string | null) => setNotice(text ? { tab: activeTab, text } : null);
  const statusMsg = notice?.tab === activeTab ? notice.text : null;

  // LAN Sync state
  const [serverInfo, setServerInfo] = useState<LocalSyncServerInfo | null>(null);
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("8787");
  const [pin, setPin] = useState("");

  const reloadSync = async () => {
    const [info, list] = await Promise.all([
      tvApi.getSyncServerInfo().catch(() => { setStatusMsg("LAN_UNAVAILABLE"); return null; }),
      tvApi.getPairedDevices().catch(() => []),
    ]);
    setServerInfo(info);
    setDevices(list);
  };

  useEffect(() => {
    if (activeTab === "lan") void reloadSync();
  }, [activeTab]);
  useSessionActivity(activeTab === "lan", () => {
    void tvApi.getSyncServerInfo().then(setServerInfo).catch(() => setServerInfo(null));
  });

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Action failed";
      const tr = prefs.language === "tr";
      if (message.startsWith("LAN_PIN")) setStatusMsg(tr ? "Eşleştirme PIN kodu hatalı." : "Incorrect pairing PIN.");
      else if (message.startsWith("REPO_RESET")) setStatusMsg(tr ? "Depo bağlantısı kesildi. Tekrar deneyin." : "Repository connection reset. Retry.");
      else setStatusMsg(message);
    } finally {
      setBusy(false);
    }
  };

  const isOfficialRepoAdded = repositories.some(
    (r) => r.repository.url.trim() === OFFICIAL_REPO_URL
  );

  const updateMap = useMemo(() => {
    const m = new Map<string, { repoUrl: string; version: string }>();
    for (let i = 0; i < repositories.length; i += 1) {
      const r = repositories[i];
      for (let j = 0; j < r.sources.length; j += 1) {
        if (r.sources[j].installState === "updateAvailable") {
          m.set(r.sources[j].id, {
            repoUrl: r.repository.url,
            version: r.sources[j].version,
          });
        }
      }
    }
    return m;
  }, [repositories]);

  const filteredSources = useMemo(() => {
    const base =
      catFilter === "ALL"
        ? sources
        : sources.filter((s) => s.supportedTypes.indexOf(catFilter) >= 0);
    return base.slice().sort((a, b) => (updateMap.has(b.id) ? 1 : 0) - (updateMap.has(a.id) ? 1 : 0));
  }, [sources, catFilter, updateMap]);

  const handleUpdateAllAcrossRepos = async () => {
    await runAction(async () => {
      for (let i = 0; i < repositories.length; i += 1) {
        if (repositories[i].updateCount > 0) {
          await tvApi.updateAllSourcesFromRepo(repositories[i].repository.url);
        }
      }
      await refreshSourcesAndRepos(false);
    });
  };

  return (
    <div>
      <div className="tv-header">
        <div>
          <h1 className="tv-title">{t("resources")}</h1>
          <p className="tv-subtitle">{t("resourcesSubtitle")}</p>
        </div>
        <button
          type="button"
          data-tv-focusable="true"
          className="tv-btn"
          disabled={busy}
          onClick={() =>
            void runAction(async () => {
              await refreshSourcesAndRepos(true);
            })
          }
        >
          <RefreshCw size={16} />
          <span>{t("refreshAll")}</span>
        </button>
      </div>
      <ServiceStatus compact hideRepository={activeTab === "lan"} />

      {/* Android TV 3-Tab Header */}
      <div style={{ display: "flex", gap: 10, marginBottom: 18, flexWrap: "wrap" }}>
        <button
          type="button"
          data-tv-focusable="true"
          className={`tv-btn${activeTab === "installed" ? " tv-btn-primary" : ""}`}
          onClick={() => {
            setUserPickedTab(true);
            setActiveTab("installed");
          }}
        >
          <span className="tabular-nums">
            {t("tabInstalled")} ({sources.length})
          </span>
        </button>
        <button
          type="button"
          data-tv-focusable="true"
          className={`tv-btn${activeTab === "repos" ? " tv-btn-primary" : ""}`}
          onClick={() => {
            setUserPickedTab(true);
            setActiveTab("repos");
          }}
        >
          <span className="tabular-nums">
            {t("tabRepos")}
            {updateBadgeCount > 0 ? ` (${updateBadgeCount})` : ""}
          </span>
        </button>
        <button
          type="button"
          data-tv-focusable="true"
          className={`tv-btn${activeTab === "lan" ? " tv-btn-primary" : ""}`}
          onClick={() => {
            setUserPickedTab(true);
            setActiveTab("lan");
          }}
        >
          <span>{t("tabLanSync")}</span>
        </button>
      </div>

      {updateBadgeCount > 0 && (
        <div className="tv-warning-banner">
          <div>
            <div className="tabular-nums" style={{ fontSize: 16, fontWeight: 700 }}>
              {updateBadgeCount} {t("updatesBannerTitle")}
            </div>
            <div style={{ fontSize: 13, color: "var(--tv-text-muted)", marginTop: 2 }}>
              {t("updatesBannerDesc")}
            </div>
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            className="tv-btn tv-btn-primary"
            disabled={busy}
            onClick={() => void handleUpdateAllAcrossRepos()}
          >
            <ArrowUp size={16} />
            <span className="tabular-nums">
              {busy ? t("updating") : `${t("updateAll")} (${updateBadgeCount})`}
            </span>
          </button>
        </div>
      )}

      {statusMsg && (
        <div className="tv-panel" style={{ marginBottom: 16, color: "var(--accent)" }}>
          {statusMsg}
        </div>
      )}

      {activeTab === "installed" && (
        <>
          <form
            className="tv-panel"
            style={{ marginBottom: 16 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!addUrlInput.trim()) return;
              void runAction(async () => {
                await tvApi.addSourceFromUrl(addUrlInput.trim());
                setAddUrlInput("");
                await refreshSourcesAndRepos(false);
              });
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
              {t("addSourceUrlLabel")}
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <TvField label={t("addSourceUrlLabel")} value={addUrlInput} change={setAddUrlInput} last />
              <button type="submit" data-tv-focusable="true" className="tv-btn tv-btn-primary">
                <Plus size={16} />
                <span>{t("add")}</span>
              </button>
            </div>
          </form>

          <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
            {(
              [
                ["ALL", t("filterAll")],
                ["MOVIE", t("filterMovies")],
                ["TV", t("filterSeries")],
                ["ANIME", t("filterAnime")],
              ] as Array<[CategoryFilter, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                data-tv-focusable="true"
                className={`tv-btn${catFilter === k ? " tv-btn-primary" : ""}`}
                onClick={() => setCatFilter(k)}
              >
                <span>{lbl}</span>
              </button>
            ))}
          </div>

          <div style={{ display: "grid", gap: 12 }}>
            {filteredSources.map((src) => {
              const upd = updateMap.get(src.id);
              const isPrimMovie = prefs.primaryMovieSourceId === src.id;
              const isPrimTv = prefs.primaryTvSourceId === src.id;
              const isPrimAnime = prefs.primaryAnimeSourceId === src.id;
              return (
                <div
                  key={src.id}
                  className="tv-panel"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 14,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 17, fontWeight: 700 }}>{src.name}</span>
                      <span className="tv-chip tabular-nums">v{src.version}</span>
                      {upd && (
                        <span className="tv-chip tv-chip-warning tabular-nums">
                          v{upd.version}
                        </span>
                      )}
                      {isPrimMovie && <span className="tv-chip tv-chip-accent">{t("primaryMovieBadge")}</span>}
                      {isPrimTv && <span className="tv-chip tv-chip-accent">{t("primaryTvBadge")}</span>}
                      {isPrimAnime && <span className="tv-chip tv-chip-accent">{t("primaryAnimeBadge")}</span>}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--tv-text-muted)", marginTop: 4 }}>
                      {src.driverType} · {src.supportedTypes.join(", ")}
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {upd && (
                      <button
                        type="button"
                        data-tv-focusable="true"
                        className="tv-btn tv-btn-primary"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await tvApi.installSourceFromRepo(upd.repoUrl, src.id);
                            await refreshSourcesAndRepos(false);
                          })
                        }
                      >
                        <ArrowUp size={15} />
                        <span>{t("update")}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-tv-focusable="true"
                      className={`tv-btn${src.enabled ? " tv-btn-primary" : ""}`}
                      onClick={() =>
                        void runAction(async () => {
                          await tvApi.setSourceEnabled(src.id, !src.enabled);
                          await refreshSourcesAndRepos(false);
                        })
                      }
                    >
                      <span>{src.enabled ? t("enable") : t("disable")}</span>
                    </button>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      className="tv-btn"
                      onClick={() =>
                        void runAction(async () => {
                          const res = await tvApi.testSource(src.id);
                          setStatusMsg(
                            res.ok
                              ? `${src.name}: OK (${res.itemCount} items, ${res.latencyMs}ms)`
                              : `${src.name}: ${res.error || "Failed"}`
                          );
                        })
                      }
                    >
                      <span>{t("test")}</span>
                    </button>
                    <button
                      type="button"
                      data-tv-focusable="true"
                      className="tv-btn tv-btn-danger"
                      onClick={() =>
                        void runAction(async () => {
                          await tvApi.removeSource(src.id);
                          await refreshSourcesAndRepos(false);
                        })
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {activeTab === "repos" && (
        <>
          <div className="tv-panel" style={{ marginBottom: 18 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
              <button
                type="button"
                data-tv-focusable="true"
                className={`tv-btn${!isOfficialRepoAdded ? " tv-btn-primary" : ""}`}
                disabled={isOfficialRepoAdded || busy}
                onClick={() =>
                  void runAction(async () => {
                    await tvApi.addSourceRepository(OFFICIAL_REPO_URL);
                    await refreshSourcesAndRepos(false);
                  })
                }
              >
                {isOfficialRepoAdded ? <CheckCircle2 size={18} /> : <FolderGit2 size={18} />}
                <span>
                  {isOfficialRepoAdded ? t("officialRepoAdded") : t("officialRepoAdd")}
                </span>
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!repoUrlInput.trim()) return;
                void runAction(async () => {
                  await tvApi.addSourceRepository(repoUrlInput.trim());
                  setRepoUrlInput("");
                  await refreshSourcesAndRepos(false);
                });
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                {t("addRepoUrlLabel")}
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <TvField label={t("addRepoUrlLabel")} value={repoUrlInput} change={setRepoUrlInput} last />
                <button type="submit" data-tv-focusable="true" className="tv-btn tv-btn-primary">
                  <Plus size={16} />
                  <span>{t("add")}</span>
                </button>
              </div>
            </form>
          </div>

          {repositories.length === 0 ? (
            <div className="tv-panel">
              <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 6 }}>{t("noReposTitle")}</div>
              <div style={{ fontSize: 14, color: "var(--tv-text-muted)" }}>{t("noReposHint")}</div>
            </div>
          ) : (
            repositories.map((view) => {
              const uninstalledSources = view.sources.filter(
                (s) => s.installState === "notInstalled"
              );
              return (
              <section key={view.repository.url} className="tv-section tv-panel">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    marginBottom: 14,
                  }}
                >
                  <div>
                    <h2 style={{ fontSize: 20, fontWeight: 700 }}>{view.repository.name}</h2>
                    <div style={{ fontSize: 13, color: "var(--tv-text-muted)" }}>
                      {view.repository.url.split(/[?#]/)[0]}
                      {view.repository.lastError && <strong> · {diagnostic(view.repository.lastError)}</strong>}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 10 }}>
                    {uninstalledSources.length > 0 && (
                      <button
                        type="button"
                        data-tv-focusable="true"
                        className="tv-btn tv-btn-primary"
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            for (let i = 0; i < uninstalledSources.length; i += 1) {
                              await tvApi.installSourceFromRepo(
                                view.repository.url,
                                uninstalledSources[i].id
                              );
                            }
                            await refreshSourcesAndRepos(false);
                          })
                        }
                      >
                        <span className="tabular-nums">
                          {t("installAll")} ({uninstalledSources.length})
                        </span>
                      </button>
                    )}
                    {view.updateCount > 0 && (
                      <button
                        type="button"
                        data-tv-focusable="true"
                        className="tv-btn tv-btn-primary"
                        onClick={() =>
                          void runAction(async () => {
                            await tvApi.updateAllSourcesFromRepo(view.repository.url);
                            await refreshSourcesAndRepos(false);
                          })
                        }
                      >
                        <span className="tabular-nums">
                          {t("updateAll")} ({view.updateCount})
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-tv-focusable="true"
                      className="tv-btn tv-btn-danger"
                      onClick={() =>
                        void runAction(async () => {
                          await tvApi.removeSourceRepository(view.repository.url, false);
                          await refreshSourcesAndRepos(false);
                        })
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))",
                    gap: 12,
                  }}
                >
                  {view.sources.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        padding: "12px 14px",
                        borderRadius: 12,
                        border: "1px solid var(--tv-border)",
                        backgroundColor: "var(--tv-bg-base)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 15, fontWeight: 600 }}>{item.name}</div>
                        <div className="tabular-nums" style={{ fontSize: 12, color: "var(--tv-text-muted)" }}>
                          v{item.version}
                          {item.installedVersion ? ` (v${item.installedVersion})` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-tv-focusable="true"
                        className={`tv-btn${
                          item.installState === "updateAvailable" ? " tv-btn-primary" : ""
                        }`}
                        disabled={busy}
                        onClick={() =>
                          void runAction(async () => {
                            await tvApi.installSourceFromRepo(view.repository.url, item.id);
                            await refreshSourcesAndRepos(false);
                          })
                        }
                      >
                        <span>
                          {item.installState === "updateAvailable"
                            ? t("update")
                            : item.installState === "installed"
                            ? t("installed")
                            : t("install")}
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
              </section>
              );
            })
          )}
        </>
      )}

      {activeTab === "lan" && (
        <section className="tv-panel">
          {serverInfo && (
            <div
              style={{
                padding: "14px 16px",
                borderRadius: 12,
                backgroundColor: "var(--tv-bg-base)",
                border: "1px solid var(--tv-border)",
                marginBottom: 18,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 13, color: "var(--tv-text-muted)" }}>{t("thisTvInfo")}</div>
                <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>
                  {serverInfo.host}:{serverInfo.port} · PIN: {serverInfo.pin}
                </div>
              </div>
              <button
                type="button"
                data-tv-focusable="true"
                className="tv-btn"
                onClick={() =>
                  void tvApi.regenerateSyncPin().then(setServerInfo).catch(() => {})
                }
              >
                <RefreshCw size={16} />
                <span>{t("regeneratePin")}</span>
              </button>
            </div>
          )}

          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 10 }}>
            {t("pairRemoteTitle")}
          </div>
          <p className="tv-subtitle" style={{ marginBottom: 12 }}>
            {prefs.language === "tr" ? "← → Alan seç  ·  OK Düzenle / Sonraki  ·  Geri Klavyeyi kapat" : "← → Select field  ·  OK Edit / Next  ·  Back Close keyboard"}
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr auto", gap: 10, marginBottom: 16 }}>
            <TvField label={t("ipAddress")} value={host} change={setHost} />
            <TvField label={t("port")} value={port} change={setPort} numeric />
            <TvField label={t("pinCode")} value={pin} change={setPin} numeric last />
            <button
              type="button"
              data-tv-focusable="true"
              className="tv-btn tv-btn-primary"
              onClick={() =>
                void runAction(async () => {
                  if (!host.trim() || !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535 || !/^\d{6}$/.test(pin.trim())) {
                    throw new Error(prefs.language === "tr" ? "IP, port ve PIN bilgilerini kontrol edin." : "Check IP, port and PIN.");
                  }
                  await tvApi.pairDevice(host.trim(), Number(port), pin.trim());
                  setHost("");
                  setPin("");
                  await reloadSync();
                  const outcomes = await tvApi.syncAllPairedDevices();
                  await refreshSourcesAndRepos(false);
                  setStatusMsg(
                    outcomes.map((o) => `${o.deviceName}: ${o.ok ? "OK" : o.error}`).join(" · ")
                  );
                })
              }
            >
              <Link2 size={16} />
              <span>{t("pairButton")}</span>
            </button>
          </div>

          {devices.length > 0 && (
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  data-tv-focusable="true"
                  className="tv-btn"
                  onClick={() =>
                    void runAction(async () => {
                      const outcomes = await tvApi.syncAllPairedDevices();
                      await refreshSourcesAndRepos(false);
                      setStatusMsg(
                        outcomes.map((o) => `${o.deviceName}: ${o.ok ? "OK" : o.error}`).join(" · ")
                      );
                    })
                  }
                >
                  <RefreshCw size={16} />
                  <span>{t("syncAllButton")}</span>
                </button>
              </div>
              {devices.map((d) => (
                <div
                  key={d.id}
                  style={{
                    padding: "12px 14px",
                    borderRadius: 10,
                    backgroundColor: "var(--tv-bg-base)",
                    border: "1px solid var(--tv-border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{d.name}</div>
                    <div className="tabular-nums" style={{ fontSize: 13, color: "var(--tv-text-muted)" }}>
                      {d.host}:{d.port}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-tv-focusable="true"
                    className="tv-btn tv-btn-danger"
                    onClick={() =>
                      void tvApi.removePairedDevice(d.id).then(reloadSync).catch(() => {})
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
