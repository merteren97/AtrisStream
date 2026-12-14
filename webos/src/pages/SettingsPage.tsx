import { PerformancePanel } from "../components/PerformancePanel";
import { ServiceStatus } from "../components/ServiceStatus";
import { ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import {
  CategoryOrderItem,
  DefaultCategoryOption,
  getEffectiveCategoryOrder,
} from "../lib/categoryOrder";
import { translate } from "../lib/i18n";
import { ACCENT_THEMES } from "../lib/themes";
import { useTvStore } from "../store/tvStore";
import { AtrisStreamLogo } from "../components/AtrisStreamLogo";
import { MediaType } from "../types";

const QUALITY_OPTIONS = ["Auto", "2160p", "1080p", "720p", "480p"];
const SUBTITLE_LANG_OPTIONS = ["tr", "en", "off"];
const FONT_SIZES = [16, 20, 24, 28, 32];
const TEXT_COLORS = [
  { label: "White", argb: 0xffffffff },
  { label: "Yellow", argb: 0xffffeb3b },
  { label: "Cyan", argb: 0xff38bdf8 },
  { label: "Green", argb: 0xff4ade80 },
];
const BG_OPACITIES = [
  { label: "0%", argb: 0x00000000 },
  { label: "50%", argb: 0x80000000 },
  { label: "80%", argb: 0xcc000000 },
  { label: "100%", argb: 0xff000000 },
];

export function argbToCssColor(argb: number): string {
  const a = ((argb >>> 24) & 0xff) / 255;
  const r = (argb >>> 16) & 0xff;
  const g = (argb >>> 8) & 0xff;
  const b = argb & 0xff;
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
}

export function SettingsPage() {
  const prefs = useTvStore((s) => s.preferences);
  const sources = useTvStore((s) => s.sources);
  const updatePreferences = useTvStore((s) => s.updatePreferences);
  const t = (k: Parameters<typeof translate>[1]) => translate(prefs.language, k);

  const enabledSources = sources.filter((s) => s.enabled);
  const sourcesFor = (type: MediaType) =>
    enabledSources.filter(
      (s) => s.supportedTypes.length === 0 || s.supportedTypes.indexOf(type) >= 0
    );

  const movieSources = sourcesFor("MOVIE");
  const tvSources = sourcesFor("TV");
  const animeSources = sourcesFor("ANIME");
  const appearance = prefs.subtitleAppearance;
  const effectiveCategoryOrder = getEffectiveCategoryOrder(sources, prefs.categoryOrder);
  const categoryLabel = (cat: CategoryOrderItem) =>
    cat === "MOVIE" ? t("movies") : cat === "TV" ? t("series") : t("anime");
  const startupOptions: Array<{ id: DefaultCategoryOption; label: string }> = [
    { id: "HOME", label: t("home") },
    ...effectiveCategoryOrder.map((cat) => ({ id: cat, label: categoryLabel(cat) })),
  ];

  const moveCategory = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= effectiveCategoryOrder.length) return;
    const next = effectiveCategoryOrder.slice();
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    void updatePreferences({ categoryOrder: next });
  };

  return (
    <div>
      <div className="tv-header">
        <h1 className="tv-title">{t("settingsTitle")}</h1>
      </div>
      <ServiceStatus />
      <PerformancePanel tr={prefs.language === "tr"} />

      <div style={{ display: "grid", gap: 20 }}>
        {/* 1. App Theme (6 V4 Prism Themes + Logo Preview) */}
        <section className="tv-panel">
          <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 4 }}>{t("themeTitle")}</h2>
          <p style={{ fontSize: 13, color: "var(--tv-text-muted)", marginBottom: 14 }}>
            {t("themeDesc")}
          </p>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            {ACCENT_THEMES.map((theme) => (
              <button
                key={theme.id}
                type="button"
                data-tv-focusable="true"
                className={`tv-btn${
                  prefs.accentTheme === theme.id ? " tv-btn-primary" : ""
                }`}
                onClick={() => void updatePreferences({ accentTheme: theme.id })}
              >
                <AtrisStreamLogo themeId={theme.id} size={22} />
                <span
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: 999,
                    backgroundColor: theme.accentPrimary,
                    border: "2px solid rgba(255, 255, 255, 0.78)",
                  }}
                />
                <span>{theme.name}</span>
              </button>
            ))}
          </div>
        </section>

        {/* 2. Primary Sources (Movie / TV / Anime priority) */}
        <section className="tv-panel">
          <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 4 }}>
            {t("primarySourcesTitle")}
          </h2>
          <p style={{ fontSize: 13, color: "var(--tv-text-muted)", marginBottom: 16 }}>
            {t("primarySourcesDesc")}
          </p>

          <div style={{ display: "grid", gap: 14 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--tv-text-muted)", marginBottom: 8 }}>
                {t("primaryMovies")}
              </div>
              {movieSources.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--tv-text-dim)" }}>{t("noMatchingSources")}</div>
              ) : (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  {movieSources.map((src) => (
                    <button
                      key={`pm-${src.id}`}
                      type="button"
                      data-tv-focusable="true"
                      className={`tv-btn${
                        prefs.primaryMovieSourceId === src.id ? " tv-btn-primary" : ""
                      }`}
                      onClick={() => void updatePreferences({ primaryMovieSourceId: src.id })}
                    >
                      <span>{src.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--tv-text-muted)", marginBottom: 8 }}>
                {t("primarySeries")}
              </div>
              {tvSources.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--tv-text-dim)" }}>{t("noMatchingSources")}</div>
              ) : (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  {tvSources.map((src) => (
                    <button
                      key={`pt-${src.id}`}
                      type="button"
                      data-tv-focusable="true"
                      className={`tv-btn${
                        prefs.primaryTvSourceId === src.id ? " tv-btn-primary" : ""
                      }`}
                      onClick={() => void updatePreferences({ primaryTvSourceId: src.id })}
                    >
                      <span>{src.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--tv-text-muted)", marginBottom: 8 }}>
                {t("primaryAnime")}
              </div>
              {animeSources.length === 0 ? (
                <div style={{ fontSize: 13, color: "var(--tv-text-dim)" }}>{t("noMatchingSources")}</div>
              ) : (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  {animeSources.map((src) => (
                    <button
                      key={`pa-${src.id}`}
                      type="button"
                      data-tv-focusable="true"
                      className={`tv-btn${
                        prefs.primaryAnimeSourceId === src.id ? " tv-btn-primary" : ""
                      }`}
                      onClick={() => void updatePreferences({ primaryAnimeSourceId: src.id })}
                    >
                      <span>{src.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 3. New Episode Tracking */}
        <section className="tv-panel">
          <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 4 }}>
            {t("episodeTrackingTitle")}
          </h2>
          <p style={{ fontSize: 13, color: "var(--tv-text-muted)", marginBottom: 12 }}>
            {t("episodeTrackingDesc")}
          </p>
          <div style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              data-tv-focusable="true"
              className={`tv-btn${prefs.trackSeriesNewEpisodes ? " tv-btn-primary" : ""}`}
              onClick={() => void updatePreferences({ trackSeriesNewEpisodes: true })}
            >
              <span>{t("toggleOn")}</span>
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              className={`tv-btn${!prefs.trackSeriesNewEpisodes ? " tv-btn-primary" : ""}`}
              onClick={() => void updatePreferences({ trackSeriesNewEpisodes: false })}
            >
              <span>{t("toggleOff")}</span>
            </button>
          </div>
        </section>

        {/* 4. Language & Video Quality & Subtitle Language */}
        <section className="tv-panel" style={{ display: "grid", gap: 18 }}>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>{t("languageTitle")}</h2>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                data-tv-focusable="true"
                className={`tv-btn${prefs.language === "tr" ? " tv-btn-primary" : ""}`}
                onClick={() => void updatePreferences({ language: "tr" })}
              >
                <span>Türkçe</span>
              </button>
              <button
                type="button"
                data-tv-focusable="true"
                className={`tv-btn${prefs.language === "en" ? " tv-btn-primary" : ""}`}
                onClick={() => void updatePreferences({ language: "en" })}
              >
                <span>English</span>
              </button>
            </div>
          </div>

          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>{t("qualityTitle")}</h2>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {QUALITY_OPTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${prefs.preferredQuality === q ? " tv-btn-primary" : ""}`}
                  onClick={() => void updatePreferences({ preferredQuality: q })}
                >
                  <span className="tabular-nums">{q}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>{t("subtitleLangTitle")}</h2>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {SUBTITLE_LANG_OPTIONS.map((code) => (
                <button
                  key={code}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${
                    prefs.preferredSubtitleLang === code ? " tv-btn-primary" : ""
                  }`}
                  onClick={() => void updatePreferences({ preferredSubtitleLang: code })}
                >
                  <span>
                    {code === "tr"
                      ? "Türkçe (tr)"
                      : code === "en"
                      ? "English (en)"
                      : t("subtitleOff")}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* 5. Subtitle Appearance + Live Preview */}
        <section className="tv-panel" style={{ display: "grid", gap: 14 }}>
          <h2 style={{ fontSize: 19, fontWeight: 700 }}>{t("subtitleStyleTitle")}</h2>

          <div
            style={{
              backgroundColor: "#05070c",
              border: "1px solid var(--tv-border)",
              borderRadius: 12,
              padding: "22px 16px",
              display: "flex",
              justifyContent: "center",
            }}
          >
            <span
              style={{
                backgroundColor: argbToCssColor(appearance.backgroundColorArgb),
                color: argbToCssColor(appearance.textColorArgb),
                fontSize: `${appearance.fontSizeSp}px`,
                padding: "4px 12px",
                borderRadius: 6,
                fontWeight: 500,
              }}
            >
              {t("subtitlePreview")}
            </span>
          </div>

          <div>
            <div className="tabular-nums" style={{ fontSize: 13, color: "var(--tv-text-muted)", marginBottom: 8 }}>
              {t("subtitleSize")}: {appearance.fontSizeSp}sp
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {FONT_SIZES.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${appearance.fontSizeSp === sz ? " tv-btn-primary" : ""}`}
                  onClick={() =>
                    void updatePreferences({
                      subtitleAppearance: { ...appearance, fontSizeSp: sz },
                    })
                  }
                >
                  <span className="tabular-nums">{sz}sp</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 13, color: "var(--tv-text-muted)", marginBottom: 8 }}>
              {t("subtitleColor")}
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {TEXT_COLORS.map((c) => (
                <button
                  key={c.label}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${
                    appearance.textColorArgb === c.argb ? " tv-btn-primary" : ""
                  }`}
                  onClick={() =>
                    void updatePreferences({
                      subtitleAppearance: { ...appearance, textColorArgb: c.argb },
                    })
                  }
                >
                  <span>{c.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 13, color: "var(--tv-text-muted)", marginBottom: 8 }}>
              {t("subtitleBgOpacity")}
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {BG_OPACITIES.map((op) => (
                <button
                  key={op.label}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${
                    appearance.backgroundColorArgb === op.argb ? " tv-btn-primary" : ""
                  }`}
                  onClick={() =>
                    void updatePreferences({
                      subtitleAppearance: { ...appearance, backgroundColorArgb: op.argb },
                    })
                  }
                >
                  <span className="tabular-nums">{op.label}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* 6. Category & Tab Order */}
        <section className="tv-panel" style={{ display: "grid", gap: 14 }}>
          <div>
            <h2 style={{ fontSize: 19, fontWeight: 700, marginBottom: 4 }}>
              {t("categoryOrderTitle")}
            </h2>
            <p style={{ fontSize: 13, color: "var(--tv-text-muted)" }}>
              {t("categoryOrderDesc")}
            </p>
          </div>

          <div style={{ display: "grid", gap: 10 }}>
            {effectiveCategoryOrder.map((cat, idx) => (
              <div
                key={cat}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 14px",
                  borderRadius: 10,
                  border: "1px solid var(--tv-border)",
                  backgroundColor: "var(--tv-bg-base)",
                }}
              >
                <div className="tabular-nums" style={{ fontSize: 15, fontWeight: 600 }}>
                  {idx + 1}. {categoryLabel(cat)}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    data-tv-focusable="true"
                    className="tv-btn"
                    disabled={idx === 0}
                    aria-label={t("moveUp")}
                    onClick={() => moveCategory(idx, -1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    type="button"
                    data-tv-focusable="true"
                    className="tv-btn"
                    disabled={idx === effectiveCategoryOrder.length - 1}
                    aria-label={t("moveDown")}
                    onClick={() => moveCategory(idx, 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div>
            <button
              type="button"
              data-tv-focusable="true"
              className="tv-btn"
              disabled={!prefs.categoryOrder}
              onClick={() => void updatePreferences({ categoryOrder: null })}
            >
              <RotateCcw size={16} />
              <span>{t("resetInstallOrder")}</span>
            </button>
          </div>

          <div>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--tv-text-muted)", marginBottom: 8 }}>
              {t("defaultStartupTabTitle")}
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {startupOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-tv-focusable="true"
                  className={`tv-btn${
                    (prefs.defaultCategory || "HOME") === opt.id ? " tv-btn-primary" : ""
                  }`}
                  onClick={() =>
                    void updatePreferences({
                      defaultCategory: opt.id === "HOME" ? null : opt.id,
                    })
                  }
                >
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* 7. Version & Platform */}
        <section className="tv-panel">
          <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 6 }}>{t("appVersionTitle")}</h2>
          <div className="tabular-nums" style={{ fontSize: 14, color: "var(--accent)" }}>
            AtrisStream webOS TV v{__APP_VERSION__}
          </div>
        </section>
      </div>
    </div>
  );
}
