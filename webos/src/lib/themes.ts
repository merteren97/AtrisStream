export type AccentThemeId = "cyan" | "crimson" | "violet" | "coral" | "emerald" | "gold";

export interface AccentThemeSpec {
  id: AccentThemeId;
  name: string;
  accentPrimary: string;
  accentSecondary: string;
  accentRgb: string;
  frontGrad: [string, string, string];
  echoColor: string;
  tileTint: string;
}

export const ACCENT_THEMES: AccentThemeSpec[] = [
  {
    id: "cyan",
    name: "Electric Cyan",
    accentPrimary: "#38BDF8",
    accentSecondary: "#818CF8",
    accentRgb: "56, 189, 248",
    frontGrad: ["#7DD3FC", "#38BDF8", "#4F46E5"],
    echoColor: "#5865F2",
    tileTint: "#161F33",
  },
  {
    id: "crimson",
    name: "Crimson Pulse",
    accentPrimary: "#F43F5E",
    accentSecondary: "#FB7185",
    accentRgb: "244, 63, 94",
    frontGrad: ["#FDA4AF", "#F43F5E", "#BE123C"],
    echoColor: "#E11D48",
    tileTint: "#26121A",
  },
  {
    id: "violet",
    name: "Violet Aurora",
    accentPrimary: "#A855F7",
    accentSecondary: "#EC4899",
    accentRgb: "168, 85, 247",
    frontGrad: ["#E879F9", "#A855F7", "#6D28D9"],
    echoColor: "#EC4899",
    tileTint: "#1F132C",
  },
  {
    id: "coral",
    name: "Sunset Coral",
    accentPrimary: "#FB7185",
    accentSecondary: "#F97316",
    accentRgb: "251, 113, 133",
    frontGrad: ["#FDBA74", "#FB7185", "#E11D48"],
    echoColor: "#F97316",
    tileTint: "#271814",
  },
  {
    id: "emerald",
    name: "Emerald Neon",
    accentPrimary: "#14B8A6",
    accentSecondary: "#38BDF8",
    accentRgb: "20, 184, 166",
    frontGrad: ["#5EEAD4", "#14B8A6", "#0284C7"],
    echoColor: "#0EA5E9",
    tileTint: "#102426",
  },
  {
    id: "gold",
    name: "Obsidian Gold",
    accentPrimary: "#F59E0B",
    accentSecondary: "#FBBF24",
    accentRgb: "245, 158, 11",
    frontGrad: ["#FDE68A", "#F59E0B", "#B45309"],
    echoColor: "#F59E0B",
    tileTint: "#231C11",
  },
];

export function resolveAccentTheme(id?: string | null): AccentThemeSpec {
  const norm = (id || "").trim().toLowerCase();
  return ACCENT_THEMES.find((t) => t.id === norm) || ACCENT_THEMES[0];
}

export function applyAccentTheme(id?: string | null): AccentThemeSpec {
  const spec = resolveAccentTheme(id);
  const root = document.documentElement;
  root.style.setProperty("--accent", spec.accentPrimary);
  root.style.setProperty("--accent-2", spec.accentSecondary);
  root.style.setProperty("--accent-rgb", spec.accentRgb);
  return spec;
}
