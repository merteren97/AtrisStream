import { PlaybackSettings } from "../features/player/PlaybackSettings";
import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  BellRing,
  CheckCircle2,
  Cpu,
  Download,
  Film,
  Flame,
  Globe,
  Info,
  Layers,
  Loader2,
  Monitor,
  Palette,
  RefreshCw,
  RotateCcw,
  Send,
  Smartphone,
  Sparkles,
  Subtitles,
  Tv,
  XCircle,
} from "lucide-react";
import { AtrisStreamLogo } from "../components/AtrisStreamLogo";
import { usePreferences } from "../hooks/usePreferences";
import { useUpdaterStore } from "../hooks/useUpdater";
import { resolveCategoryOrder } from "../lib/categories";
import { getDevicePlatformInfo } from "../lib/devicePlatform";
import { isMobileOS } from "../lib/platform";
import { SUBTITLE_LANGUAGE_OPTIONS } from "../lib/subtitleLanguages";
import { api } from "../lib/tauri";
import {
  ACCENT_THEMES,
  applyAccentThemeCss,
  applyNativeThemeIcon,
  resolveAccentTheme,
} from "../lib/themes";
import type {
  AppPreferences,
  CategoryType,
  DefaultCategory,
  MediaType,
  PlayerEngine,
} from "../types/models";

export function SettingsPage() {
  const { prefs, t, savePreferences } = usePreferences();
  const mobileOS = isMobileOS();
  const [savedToast, setSavedToast] = useState(false);
  const savedToastTimerRef = useRef<number | null>(null);
  const [appVersion, setAppVersion] = useState<string>("0.2.3");

  useEffect(() => {
    return () => {
      if (savedToastTimerRef.current !== null) {
        window.clearTimeout(savedToastTimerRef.current);
        savedToastTimerRef.current = null;
      }
    };
  }, []);

  const {
    status: updateStatus,
    updateInfo,
    error: updateError,
    autoCheckUpdates,
    tvPushStatus,
    setAutoCheckUpdates,
    checkForUpdates,
    installUpdate,
    pushToTv,
    openModal,
  } = useUpdaterStore();

  const isUpdateBusy =
    updateStatus === "downloading" ||
    updateStatus === "verifying" ||
    updateStatus === "installing";

  useEffect(() => {
    getVersion()
      .then((v) => setAppVersion(v))
      .catch(() => {
        // fallback when running outside Tauri
      });
  }, []);

  const { data: capabilities } = useQuery({
    queryKey: ["playerCapabilities"],
    queryFn: api.getPlayerCapabilities,
  });

  const { data: sources = [] } = useQuery({
    queryKey: ["sources"],
    queryFn: api.getSources,
  });

  const { data: pairedDevices = [] } = useQuery({
    queryKey: ["pairedDevices"],
    queryFn: api.getPairedDevices,
  });

  const enabledSources = sources.filter((s) => s.enabled);
  const sourcesForType = (type: MediaType) =>
    enabledSources.filter((s) => s.supportedTypes.includes(type));

  const movieSources = sourcesForType("MOVIE");
  const tvSources = sourcesForType("TV");
  const animeSources = sourcesForType("ANIME");
  const resolvedCategoryOrder = resolveCategoryOrder(sources, prefs.categoryOrder);

  const categoryLabels: Record<CategoryType, string> = {
    MOVIE: t.settings.primaryMovies,
    TV: t.settings.primarySeries,
    ANIME: t.settings.primaryAnime,
  };

  const moveCategory = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= resolvedCategoryOrder.length) return;
    const next = [...resolvedCategoryOrder];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    void updatePrefs({ categoryOrder: next });
  };

  const updatePrefs = async (patch: Partial<AppPreferences>) => {
    await savePreferences({ ...prefs, ...patch });
    if (savedToastTimerRef.current !== null) {
      window.clearTimeout(savedToastTimerRef.current);
    }
    setSavedToast(true);
    savedToastTimerRef.current = window.setTimeout(() => {
      savedToastTimerRef.current = null;
      setSavedToast(false);
    }, 2000);
  };

  const bgOpacity = Math.round(
    (((prefs.subtitleAppearance.backgroundColorArgb >>> 24) & 0xff) / 255) * 100
  );

  const textHex = `#${(prefs.subtitleAppearance.textColorArgb & 0xffffff)
    .toString(16)
    .padStart(6, "0")}`;

  const verticalOffsetPct = prefs.subtitleAppearance.verticalOffsetPct ?? 8;
  const edgeType = prefs.subtitleAppearance.edgeType ?? 1;

  const previewTextShadow =
    edgeType === 1
      ? "0 2px 6px rgba(0, 0, 0, 0.9), 0 1px 2px rgba(0, 0, 0, 0.95)"
      : edgeType === 2
        ? "-1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000, 0 0 4px rgba(0, 0, 0, 0.9)"
        : "none";

  const SUBTITLE_COLOR_SWATCHES = [
    { label: "White", hex: "#ffffff", argb: 0xffffffff },
    { label: "Yellow", hex: "#facc15", argb: 0xfffacc15 },
    { label: "Cyan", hex: "#38bdf8", argb: 0xff38bdf8 },
    { label: "Green", hex: "#4ade80", argb: 0xff4ade80 },
    { label: "Rose", hex: "#fb7185", argb: 0xfffb7185 },
  ];

  return (
    <div className="max-w-3xl space-y-6 pb-12">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC]">
          {t.settings.title}
        </h1>
        {savedToast && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {t.settings.saved}
          </span>
        )}
      </div>

      {/* App Theme & Dynamic Icon */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Palette
              className="h-5 w-5"
              style={{ color: "var(--accent-ice)" }}
            />
            <div>
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                {prefs.language === "en"
                  ? "App Theme & Icon"
                  : "Uygulama Teması & İkonu"}
              </h2>
              <p className="text-xs text-[#8B95A7]">
                {prefs.language === "en"
                  ? "Updates accent colors, in-app logo, and native app icon where supported."
                  : "Vurgu renklerini, uygulama içi logoyu ve desteklenen platformlarda uygulama ikonunu değiştirir."}
              </p>
            </div>
          </div>
          <span className="btn-obsidian-ice px-2.5 py-1 text-[11px] font-semibold">
            {resolveAccentTheme(prefs.accentTheme).nameTr}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {ACCENT_THEMES.map((theme) => {
            const active =
              resolveAccentTheme(prefs.accentTheme).id === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                data-theme-option={theme.id}
                onClick={() => {
                  applyAccentThemeCss(theme.id);
                  void applyNativeThemeIcon(theme.id);
                  updatePrefs({ accentTheme: theme.id });
                }}
                className={`group relative flex flex-col gap-3 rounded-xl border p-3.5 text-left transition-all active:scale-[0.98] ${
                  active
                    ? "bg-[#171B26]"
                    : "border-white/[0.08] bg-[#0D1017] hover:border-white/[0.18] hover:bg-[#141822]"
                }`}
                style={
                  active
                    ? {
                        borderColor: theme.accentPrimary,
                        boxShadow: `0 0 0 1px ${theme.accentPrimary}55, 0 12px 28px -12px ${theme.accentPrimary}66`,
                      }
                    : undefined
                }
              >
                <div className="flex items-center justify-between gap-2">
                  <AtrisStreamLogo
                    themeId={theme.id}
                    showTile
                    className="h-12 w-12 shrink-0 rounded-2xl shadow-lg transition-transform group-hover:scale-105"
                  />
                  {active && (
                    <span
                      className="flex h-6 w-6 items-center justify-center rounded-full text-[#08090C]"
                      style={{ backgroundColor: theme.accentPrimary }}
                    >
                      <CheckCircle2 className="h-4 w-4" />
                    </span>
                  )}
                </div>

                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#F8FAFC]">
                    {prefs.language === "en" ? theme.nameEn : theme.nameTr}
                  </p>
                  <p className="mt-0.5 line-clamp-1 text-[11px] text-[#8B95A7]">
                    {prefs.language === "en" ? theme.descEn : theme.descTr}
                  </p>
                </div>

                <div
                  className="h-1.5 w-full rounded-full"
                  style={{
                    background: `linear-gradient(90deg, ${theme.frontGrad[0]} 0%, ${theme.frontGrad[1]} 50%, ${theme.frontGrad[2]} 100%)`,
                  }}
                />
              </button>
            );
          })}
        </div>
      </section>

      {/* Video Player Engine */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-4 sm:p-5">
        {!mobileOS && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Tv className="h-5 w-5 text-[var(--accent-ice)]" />
                <h2 className="text-base font-semibold text-[#F8FAFC]">
                  {t.settings.playerEngine}
                </h2>
              </div>

              {capabilities && (
                <span
                  className={`rounded-[8px] px-3 py-1 text-xs font-semibold ${
                    capabilities.libmpvAvailable
                      ? "border border-emerald-400/[0.28] bg-emerald-400/[0.12] text-emerald-300"
                      : "border border-amber-500/30 bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {capabilities.libmpvAvailable
                    ? `${t.settings.libmpvReady}${capabilities.libmpvVersion ? ` (${capabilities.libmpvVersion})` : ""}`
                    : t.settings.libmpvMissing}
                </span>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {(["libmpv", "webview"] as PlayerEngine[]).map((engine) => {
                const active = prefs.playerEngine === engine;
                return (
                  <button
                    key={engine}
                    onClick={() => updatePrefs({ playerEngine: engine })}
                    className={`min-h-[44px] rounded-xl border p-4 text-left transition-all ${
                      active
                        ? "border-[var(--accent-ice)]/[0.36] bg-[var(--accent-ice)]/[0.11] shadow-[inset_0_1px_0_rgba(186,230,253,0.16)]"
                        : "border-white/[0.08] bg-[#171A21] hover:border-white/[0.16]"
                    }`}
                  >
                    <p className="text-sm font-semibold text-[#F8FAFC]">
                      {engine === "libmpv"
                        ? t.settings.engineLibmpv
                        : t.settings.engineWebview}
                    </p>
                  </button>
                );
              })}
            </div>

            {capabilities && !capabilities.libmpvAvailable && (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{capabilities.installHint || t.settings.libmpvSetupHint}</span>
              </div>
            )}

            {/* Hardware Decoding */}
            <div className="flex items-center justify-between gap-4 border-t border-white/[0.08] pt-4">
              <div className="flex items-center gap-3">
                <Cpu className="h-5 w-5 text-[#818CF8]" />
                <div>
                  <p className="text-sm font-medium text-[#F8FAFC]">
                    {t.settings.hardwareDecoding}
                  </p>
                  <p className="text-xs text-[#8B95A7]">
                    {t.settings.hardwareDecodingDesc}
                  </p>
                </div>
              </div>
              <button
                onClick={() =>
                  updatePrefs({ hardwareDecoding: !prefs.hardwareDecoding })
                }
                className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                  prefs.hardwareDecoding ? "bg-[var(--accent-ice)]" : "bg-[#1F242E] ring-1 ring-white/[0.10]"
                }`}
              >
                <span
                  className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                    prefs.hardwareDecoding ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          </>
        )}

        {/* Preferred Quality */}
        <div
          className={`flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between ${
            !mobileOS ? "border-t border-white/[0.08] pt-4" : ""
          }`}
        >
          <span className="text-sm font-medium text-[#F8FAFC]">
            {t.settings.preferredQuality}
          </span>
          <select
            value={prefs.preferredQuality}
            onChange={(e) => updatePrefs({ preferredQuality: e.target.value })}
            className="min-h-[44px] w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3 py-1.5 text-sm text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60 sm:w-auto"
          >
            <option value="Auto">Auto</option>
            <option value="1080p">1080p</option>
            <option value="720p">720p</option>
            <option value="480p">480p</option>
          </select>
        </div>
        <PlaybackSettings prefs={prefs} onChange={updatePrefs} />
      </section>

      {/* Subtitles */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
        <div className="flex items-center gap-2">
          <Subtitles className="h-5 w-5 text-[var(--accent-ice)]" />
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            {t.settings.subtitleSettings}
          </h2>
        </div>

        {/* Default Subtitle Language */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-sm font-medium text-[#F8FAFC]">
            {t.settings.defaultSubtitleLang}
          </span>
          <select
            value={prefs.preferredSubtitleLang}
            onChange={(e) =>
              updatePrefs({ preferredSubtitleLang: e.target.value })
            }
            className="min-h-[40px] w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3 py-1.5 text-sm text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60 sm:w-auto sm:min-w-[200px]"
          >
            <option value="off">{t.settings.subtitleOff}</option>
            {SUBTITLE_LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {prefs.language === "tr" ? opt.labelTr : opt.labelEn} ({opt.code})
              </option>
            ))}
          </select>
        </div>

        {/* Remember Last Selected Language */}
        <div className="flex items-center justify-between gap-4 border-t border-white/[0.08] pt-4">
          <div>
            <p className="text-sm font-medium text-[#F8FAFC]">
              {t.settings.rememberLastSubtitleLang}
            </p>
            <p className="text-xs text-[#8B95A7]">
              {t.settings.rememberLastSubtitleLangDesc}
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              updatePrefs({
                rememberLastSubtitleLang: !prefs.rememberLastSubtitleLang,
              })
            }
            className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
              prefs.rememberLastSubtitleLang
                ? "bg-[var(--accent-ice)]"
                : "bg-[#1F242E] ring-1 ring-white/[0.10]"
            }`}
          >
            <span
              className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                prefs.rememberLastSubtitleLang ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Vertical Offset (Height) */}
        <div className="flex items-center justify-between gap-4 border-t border-white/[0.08] pt-4">
          <div className="flex items-center gap-2">
            <span className="text-sm text-[#F8FAFC]">
              {t.settings.subtitleVerticalOffset}
            </span>
            <span className="rounded-md bg-[var(--accent-ice)]/15 px-2 py-0.5 text-xs font-semibold text-[var(--accent-ice)]">
              {verticalOffsetPct}%
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={35}
            step={1}
            value={verticalOffsetPct}
            onChange={(e) =>
              updatePrefs({
                subtitleAppearance: {
                  ...prefs.subtitleAppearance,
                  verticalOffsetPct: Number(e.target.value),
                },
              })
            }
            className="w-44 accent-[var(--accent-ice)]"
          />
        </div>

        {/* Font Size */}
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm text-[#F8FAFC]">
            {t.settings.fontSize}: {prefs.subtitleAppearance.fontSizeSp}sp
          </span>
          <input
            type="range"
            min={14}
            max={36}
            value={prefs.subtitleAppearance.fontSizeSp}
            onChange={(e) =>
              updatePrefs({
                subtitleAppearance: {
                  ...prefs.subtitleAppearance,
                  fontSizeSp: Number(e.target.value),
                },
              })
            }
            className="w-44 accent-[var(--accent-ice)]"
          />
        </div>

        {/* Text Color */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-[#F8FAFC]">{t.settings.textColor}</span>
          <div className="flex items-center gap-2">
            {SUBTITLE_COLOR_SWATCHES.map((swatch) => {
              const isSelected = textHex.toLowerCase() === swatch.hex;
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  title={swatch.label}
                  onClick={() =>
                    updatePrefs({
                      subtitleAppearance: {
                        ...prefs.subtitleAppearance,
                        textColorArgb: swatch.argb,
                      },
                    })
                  }
                  className={`h-6 w-6 rounded-full border transition-transform ${
                    isSelected
                      ? "scale-110 border-[var(--accent-ice)] ring-2 ring-[var(--accent-ice)]/40"
                      : "border-white/20 hover:scale-105"
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                />
              );
            })}
            <input
              type="color"
              value={textHex}
              onChange={(e) => {
                const rgb = parseInt(e.target.value.slice(1), 16);
                updatePrefs({
                  subtitleAppearance: {
                    ...prefs.subtitleAppearance,
                    textColorArgb: (0xff000000 | rgb) >>> 0,
                  },
                });
              }}
              className="ml-1 h-7 w-10 cursor-pointer rounded border border-white/[0.12] bg-transparent"
            />
          </div>
        </div>

        {/* Background Opacity */}
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm text-[#F8FAFC]">
            {t.settings.bgOpacity}: {bgOpacity}%
          </span>
          <input
            type="range"
            min={0}
            max={100}
            value={bgOpacity}
            onChange={(e) => {
              const alpha = Math.round((Number(e.target.value) / 100) * 255);
              updatePrefs({
                subtitleAppearance: {
                  ...prefs.subtitleAppearance,
                  backgroundColorArgb: (alpha << 24) >>> 0,
                },
              });
            }}
            className="w-44 accent-[var(--accent-ice)]"
          />
        </div>

        {/* Edge Style */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-sm text-[#F8FAFC]">
            {t.settings.subtitleEdgeStyle}
          </span>
          <div className="inline-flex rounded-[10px] border border-white/[0.08] bg-[#0B0C10] p-1">
            {[
              { value: 0, label: t.settings.edgeNone },
              { value: 1, label: t.settings.edgeDropShadow },
              { value: 2, label: t.settings.edgeOutline },
            ].map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() =>
                  updatePrefs({
                    subtitleAppearance: {
                      ...prefs.subtitleAppearance,
                      edgeType: option.value,
                    },
                  })
                }
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  edgeType === option.value
                    ? "bg-[var(--accent-ice)] text-[#0B0C10]"
                    : "text-[#8B95A7] hover:text-[#F8FAFC]"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {/* Live 16:9 Preview */}
        <div className="border-t border-white/[0.08] pt-4">
          <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/[0.08] bg-gradient-to-b from-[#0F172A] via-[#0B0C10] to-[#050608]">
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_35%,rgba(56,189,248,0.12),transparent_65%)]" />
            <div
              className="pointer-events-none absolute inset-x-4 flex justify-center transition-all duration-150"
              style={{ bottom: `${verticalOffsetPct}%` }}
            >
              <span
                className="rounded px-2.5 py-1 text-center font-medium leading-snug"
                style={{
                  fontSize: `${Math.round(prefs.subtitleAppearance.fontSizeSp * 0.85)}px`,
                  color: textHex,
                  backgroundColor: `rgba(0, 0, 0, ${bgOpacity / 100})`,
                  textShadow: previewTextShadow,
                }}
              >
                {prefs.language === "tr"
                  ? "Örnek altyazı önizlemesi — AtrisStream"
                  : "Sample subtitle preview — AtrisStream"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Primary Sources */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-[var(--accent-ice)]" />
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              {t.settings.primarySources}
            </h2>
          </div>
          <p className="text-xs text-[#8B95A7]">{t.settings.primarySourcesDesc}</p>
        </div>

        <div className="space-y-3 border-t border-white/[0.08] pt-4">
          {/* Movies */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="text-sm font-medium text-[#F8FAFC]">
              {t.settings.primaryMovies}
            </span>
            <select
              value={prefs.primaryMovieSourceId ?? movieSources[0]?.id ?? ""}
              disabled={movieSources.length === 0}
              onChange={(e) =>
                updatePrefs({ primaryMovieSourceId: e.target.value || null })
              }
              className="min-h-[44px] w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3 py-1.5 text-sm text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60 disabled:opacity-50 sm:w-auto sm:min-w-[200px]"
            >
              {movieSources.length === 0 ? (
                <option value="">{t.settings.noSourcesForType}</option>
              ) : (
                movieSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Series */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="text-sm font-medium text-[#F8FAFC]">
              {t.settings.primarySeries}
            </span>
            <select
              value={prefs.primaryTvSourceId ?? tvSources[0]?.id ?? ""}
              disabled={tvSources.length === 0}
              onChange={(e) =>
                updatePrefs({ primaryTvSourceId: e.target.value || null })
              }
              className="min-h-[44px] w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3 py-1.5 text-sm text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60 disabled:opacity-50 sm:w-auto sm:min-w-[200px]"
            >
              {tvSources.length === 0 ? (
                <option value="">{t.settings.noSourcesForType}</option>
              ) : (
                tvSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Anime */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="text-sm font-medium text-[#F8FAFC]">
              {t.settings.primaryAnime}
            </span>
            <select
              value={prefs.primaryAnimeSourceId ?? animeSources[0]?.id ?? ""}
              disabled={animeSources.length === 0}
              onChange={(e) =>
                updatePrefs({ primaryAnimeSourceId: e.target.value || null })
              }
              className="min-h-[44px] w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3 py-1.5 text-sm text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60 disabled:opacity-50 sm:w-auto sm:min-w-[200px]"
            >
              {animeSources.length === 0 ? (
                <option value="">{t.settings.noSourcesForType}</option>
              ) : (
                animeSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>
      </section>

      {/* Category & Tab Order */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Layers className="h-5 w-5 text-[var(--accent-ice)]" />
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                {t.settings.categoryOrderTitle}
              </h2>
            </div>
            <p className="text-xs text-[#8B95A7]">{t.settings.categoryOrderDesc}</p>
          </div>
          <button
            type="button"
            disabled={!prefs.categoryOrder}
            onClick={() => updatePrefs({ categoryOrder: null })}
            className="btn-obsidian-glass flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 text-xs font-medium disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
            <span>{t.settings.resetToInstallOrder}</span>
          </button>
        </div>

        <div className="space-y-2 border-t border-white/[0.08] pt-4">
          {resolvedCategoryOrder.map((cat, idx) => {
            const CatIcon =
              cat === "MOVIE" ? Film : cat === "TV" ? Tv : Flame;
            return (
              <div
                key={cat}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2.5"
              >
                <div className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#171A21] text-[var(--accent-ice)]">
                    <CatIcon className="h-4 w-4" />
                  </span>
                  <span className="text-sm font-medium text-[#F8FAFC]">
                    {categoryLabels[cat]}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={t.settings.moveUp}
                    title={t.settings.moveUp}
                    disabled={idx === 0}
                    onClick={() => moveCategory(idx, -1)}
                    className="btn-obsidian-glass flex h-8 w-8 items-center justify-center disabled:opacity-35"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t.settings.moveDown}
                    title={t.settings.moveDown}
                    disabled={idx === resolvedCategoryOrder.length - 1}
                    onClick={() => moveCategory(idx, 1)}
                    className="btn-obsidian-glass flex h-8 w-8 items-center justify-center disabled:opacity-35"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 border-t border-white/[0.08] pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div>
            <span className="text-sm font-medium text-[#F8FAFC]">
              {t.settings.defaultStartupTab}
            </span>
            <p className="text-xs text-[#8B95A7]">
              {t.settings.defaultStartupTabDesc}
            </p>
          </div>
          <select
            value={prefs.defaultCategory ?? "HOME"}
            onChange={(e) => {
              const val = e.target.value as DefaultCategory;
              void updatePrefs({
                defaultCategory: val === "HOME" ? null : val,
              });
            }}
            className="min-h-[44px] w-full rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3 py-1.5 text-sm text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60 sm:w-auto sm:min-w-[200px]"
          >
            <option value="HOME">{t.nav.home}</option>
            {resolvedCategoryOrder.map((cat) => (
              <option key={cat} value={cat}>
                {categoryLabels[cat]}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Watchlist New Episode Tracking */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-[#818CF8]" />
            <div>
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                {t.settings.watchlistTrackingTitle}
              </h2>
              <p className="mt-0.5 text-sm font-medium text-[#F8FAFC]">
                {t.settings.trackSeriesNewEpisodes}
              </p>
              <p className="mt-0.5 text-xs text-[#8B95A7]">
                {t.settings.trackSeriesNewEpisodesDesc}
              </p>
            </div>
          </div>
          <button
            onClick={() =>
              updatePrefs({
                trackSeriesNewEpisodes: !(prefs.trackSeriesNewEpisodes ?? true),
              })
            }
            className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
              (prefs.trackSeriesNewEpisodes ?? true) ? "bg-[var(--accent-ice)]" : "bg-[#1F242E] ring-1 ring-white/[0.10]"
            }`}
          >
            <span
              className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                (prefs.trackSeriesNewEpisodes ?? true) ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>
      </section>

      {/* Software Updates & LAN TV Relay */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-5 w-5 text-[var(--accent-ice)]" />
            <div>
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                {t.updates.title}
              </h2>
              <p className="text-xs text-[#8B95A7]">
                {t.updates.currentVersion}:{" "}
                <span className="font-semibold text-[#F8FAFC]">
                  v{updateInfo?.currentVersion || appVersion}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {updateStatus === "up_to_date" && (
              <span className="inline-flex items-center gap-1 rounded-[8px] border border-emerald-400/[0.28] bg-emerald-400/[0.12] px-3 py-1 text-xs font-medium text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t.updates.upToDate}
              </span>
            )}
            {updateInfo?.updateAvailable && (
              <span className="rounded-[8px] border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.12] px-3 py-1 text-xs font-semibold text-[var(--accent-ice)]">
                v{updateInfo.latestVersion} · {t.updates.availableBadge}
              </span>
            )}
            <button
              onClick={() => void checkForUpdates(true)}
              disabled={updateStatus === "checking"}
              className="btn-obsidian-glass inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold"
            >
              {updateStatus === "checking" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-ice)]" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-[var(--accent-ice)]" />
              )}
              <span>
                {updateStatus === "checking"
                  ? t.updates.checking
                  : t.updates.checkBtn}
              </span>
            </button>
          </div>
        </div>

        {/* Auto-check toggle */}
        <div className="flex items-center justify-between border-t border-white/[0.08] pt-4">
          <div>
            <p className="text-sm font-medium text-[#F8FAFC]">
              {t.updates.autoCheck}
            </p>
            <p className="text-xs text-[#8B95A7]">{t.updates.autoCheckDesc}</p>
          </div>
          <button
            onClick={() => setAutoCheckUpdates(!autoCheckUpdates)}
            className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
              autoCheckUpdates ? "bg-[var(--accent-ice)]" : "bg-[#1F242E] ring-1 ring-white/[0.10]"
            }`}
          >
            <span
              className={`block h-5 w-5 rounded-full bg-white transition-transform ${
                autoCheckUpdates ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {/* Inline update callout */}
        {updateInfo?.updateAvailable && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-ice)]/[0.28] bg-[var(--accent-ice)]/[0.09] p-3.5">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-[#F8FAFC]">
                {t.updates.availableTitle}: v{updateInfo.latestVersion}
              </p>
              {updateInfo.releaseNotes && (
                <p className="line-clamp-2 text-xs text-[#CBD5E1]">
                  {updateInfo.releaseNotes}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={openModal}
                className="btn-obsidian-glass px-3 py-1.5 text-xs font-medium"
              >
                {t.updates.releaseNotes}
              </button>
              {mobileOS ? (
                <button
                  onClick={openModal}
                  className="btn-obsidian-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t.updates.availableBadge}</span>
                </button>
              ) : (
                <button
                  onClick={() => {
                    openModal();
                    void installUpdate();
                  }}
                  disabled={
                    !updateInfo.desktopAsset ||
                    isUpdateBusy ||
                    updateStatus === "installed"
                  }
                  className="btn-obsidian-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs"
                >
                  {isUpdateBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isUpdateBusy ? t.updates.installing : t.updates.installBtn}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}

        {updateError && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{updateError}</span>
          </div>
        )}

        {/* LAN TV APK Update Relay */}
        {!mobileOS && (
        <div className="space-y-3 border-t border-white/[0.08] pt-4">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">
              {t.updates.tvPushTitle}
            </h3>
            <p className="text-xs text-[#8B95A7]">{t.updates.tvPushDesc}</p>
          </div>

          {pairedDevices.length === 0 ? (
            <p className="text-xs text-[#8B95A7]">{t.updates.noPairedTvs}</p>
          ) : (
            <div className="space-y-2">
              {pairedDevices.map((dev) => {
                const push = tvPushStatus[dev.id];
                const isPushing = push?.state === "pushing";
                const platformInfo = getDevicePlatformInfo(dev.platform, dev.name, {
                  tv: t.resources.deviceTypeTv,
                  mobile: t.resources.deviceTypeMobile,
                  desktop: t.resources.deviceTypeDesktop,
                });
                const DeviceIcon =
                  platformInfo.kind === "tv"
                    ? Tv
                    : platformInfo.kind === "mobile"
                      ? Smartphone
                      : Monitor;
                return (
                  <div
                    key={dev.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#171A21] text-[var(--accent-ice)]">
                        <DeviceIcon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium text-[#F8FAFC]">
                            {dev.name}
                          </p>
                          <span className="inline-flex items-center rounded-md border border-white/[0.11] bg-white/[0.055] px-2 py-0.5 text-[10px] font-semibold text-[#CBD5E1]">
                            {platformInfo.badge}
                          </span>
                        </div>
                        <p className="text-xs text-[#8B95A7]">
                          {dev.host}:{dev.port}
                        </p>
                        {push?.state === "success" && (
                          <p className="mt-0.5 whitespace-pre-line text-xs text-emerald-400">
                            {push.message || t.updates.tvPushSuccess}
                          </p>
                        )}
                        {push?.state === "error" && (
                          <p className="mt-0.5 whitespace-pre-line text-xs text-rose-400">
                            {push.message}
                          </p>
                        )}
                      </div>
                    </div>

                    {platformInfo.isTv && updateInfo?.androidTvAsset && (
                      <button
                        onClick={() => void pushToTv(dev.id)}
                        disabled={isPushing}
                        className="inline-flex items-center gap-1.5 rounded-[10px] border border-[#818CF8]/40 bg-[#818CF8]/15 px-3 py-1.5 text-xs font-semibold text-[#C7D2FE] hover:bg-[#818CF8]/25 disabled:opacity-50"
                      >
                        {isPushing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isPushing
                            ? t.updates.pushingToTv
                            : `${t.updates.pushToTvBtn} (v${updateInfo.latestVersion})`}
                        </span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        )}
      </section>

      {/* UI Language */}
      <section className="flex items-center justify-between rounded-2xl border border-white/[0.08] bg-[#111318] p-5">
        <div className="flex items-center gap-2.5">
          <Globe className="h-5 w-5 text-[#818CF8]" />
          <span className="text-base font-semibold text-[#F8FAFC]">
            {t.settings.uiLanguage}
          </span>
        </div>
        <select
          value={prefs.language}
          onChange={(e) =>
            updatePrefs({ language: e.target.value as "tr" | "en" })
          }
          className="rounded-[10px] border border-white/[0.08] bg-[#0B0C10] px-3.5 py-2 text-sm text-[#F8FAFC] outline-none focus:border-[var(--accent-ice)]/60"
        >
          <option value="tr">Türkçe</option>
          <option value="en">English</option>
        </select>
      </section>
    </div>
  );
}
