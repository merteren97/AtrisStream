import { invoke } from "@tauri-apps/api/core";
import { isMobileOS } from "./platform";

export type AccentThemeId =
  | "cyan"
  | "crimson"
  | "violet"
  | "coral"
  | "emerald"
  | "gold";

export interface AccentThemeSpec {
  id: AccentThemeId;
  nameTr: string;
  nameEn: string;
  descTr: string;
  descEn: string;
  accentPrimary: string;
  accentSecondary: string;
  accentRgb: string; // "56, 189, 248"
  secondaryRgb: string;
  frontGrad: [string, string, string];
  echoColor: string;
  tileTint: string;
}

export const ACCENT_THEMES: AccentThemeSpec[] = [
  {
    id: "cyan",
    nameTr: "Electric Cyan",
    nameEn: "Electric Cyan",
    descTr: "Sky Cyan → Indigo · Klasik AtrisStream",
    descEn: "Sky Cyan → Indigo · Signature AtrisStream",
    accentPrimary: "#38BDF8",
    accentSecondary: "#818CF8",
    accentRgb: "56, 189, 248",
    secondaryRgb: "129, 140, 248",
    frontGrad: ["#7DD3FC", "#38BDF8", "#4F46E5"],
    echoColor: "#5865F2",
    tileTint: "#161F33",
  },
  {
    id: "crimson",
    nameTr: "Crimson Pulse",
    nameEn: "Crimson Pulse",
    descTr: "Rose → Cinema Red · Sinema enerjisi",
    descEn: "Rose → Cinema Red · Cinema energy",
    accentPrimary: "#F43F5E",
    accentSecondary: "#FB7185",
    accentRgb: "244, 63, 94",
    secondaryRgb: "251, 113, 133",
    frontGrad: ["#FDA4AF", "#F43F5E", "#BE123C"],
    echoColor: "#E11D48",
    tileTint: "#26121A",
  },
  {
    id: "violet",
    nameTr: "Violet Aurora",
    nameEn: "Violet Aurora",
    descTr: "Amethyst → Magenta · Modern anime",
    descEn: "Amethyst → Magenta · Modern anime",
    accentPrimary: "#A855F7",
    accentSecondary: "#EC4899",
    accentRgb: "168, 85, 247",
    secondaryRgb: "236, 72, 153",
    frontGrad: ["#E879F9", "#A855F7", "#6D28D9"],
    echoColor: "#EC4899",
    tileTint: "#1F132C",
  },
  {
    id: "coral",
    nameTr: "Sunset Coral",
    nameEn: "Sunset Coral",
    descTr: "Amber → Coral → Rose · Sıcak dinamik",
    descEn: "Amber → Coral → Rose · Warm dynamic",
    accentPrimary: "#FB7185",
    accentSecondary: "#F97316",
    accentRgb: "251, 113, 133",
    secondaryRgb: "249, 115, 22",
    frontGrad: ["#FDBA74", "#FB7185", "#E11D48"],
    echoColor: "#F97316",
    tileTint: "#271814",
  },
  {
    id: "emerald",
    nameTr: "Emerald Neon",
    nameEn: "Emerald Neon",
    descTr: "Mint → Teal → Deep Sky · Siber turkuaz",
    descEn: "Mint → Teal → Deep Sky · Cyber teal",
    accentPrimary: "#14B8A6",
    accentSecondary: "#38BDF8",
    accentRgb: "20, 184, 166",
    secondaryRgb: "56, 189, 248",
    frontGrad: ["#5EEAD4", "#14B8A6", "#0284C7"],
    echoColor: "#0EA5E9",
    tileTint: "#102426",
  },
  {
    id: "gold",
    nameTr: "Obsidian Gold",
    nameEn: "Obsidian Gold",
    descTr: "Champagne → Amber Gold · VIP sinema",
    descEn: "Champagne → Amber Gold · VIP cinema",
    accentPrimary: "#F59E0B",
    accentSecondary: "#FBBF24",
    accentRgb: "245, 158, 11",
    secondaryRgb: "251, 191, 36",
    frontGrad: ["#FDE68A", "#F59E0B", "#B45309"],
    echoColor: "#F59E0B",
    tileTint: "#231C11",
  },
];

const THEME_STORAGE_KEY = "atris_accent_theme";

export function resolveAccentTheme(id?: string | null): AccentThemeSpec {
  const normalized = (id ?? "").trim().toLowerCase();
  return (
    ACCENT_THEMES.find((t) => t.id === normalized) ?? ACCENT_THEMES[0]
  );
}

export function readStoredAccentTheme(): AccentThemeId {
  try {
    return resolveAccentTheme(localStorage.getItem(THEME_STORAGE_KEY)).id;
  } catch {
    return "cyan";
  }
}

export function applyAccentThemeCss(themeId?: string | null): AccentThemeSpec {
  const theme = resolveAccentTheme(themeId);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.atrisTheme = theme.id;
    root.style.setProperty("--accent-ice", theme.accentPrimary);
    root.style.setProperty("--accent-indigo", theme.accentSecondary);
    root.style.setProperty("--accent-rgb", theme.accentRgb);
    root.style.setProperty("--accent-indigo-rgb", theme.secondaryRgb);
    root.style.setProperty("--color-atris-cyan", theme.accentPrimary);
    root.style.setProperty("--color-atris-indigo", theme.accentSecondary);
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme.id);
  } catch {
    // ignore storage errors
  }
  return theme;
}

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function applyNativeThemeIcon(themeId: AccentThemeId): Promise<void> {
  if (typeof window === "undefined") return;

  // Android native activity-alias bridge (if injected)
  const androidBridge = (
    window as unknown as {
      __atrisAndroid?: { setAppIcon?: (theme: string) => void };
    }
  ).__atrisAndroid;
  if (androidBridge && typeof androidBridge.setAppIcon === "function") {
    try {
      androidBridge.setAppIcon(themeId);
    } catch {
      // non-fatal
    }
    return;
  }

  if (!isTauriRuntime()) return;

  // Desktop (window.setIcon) and iOS (UIApplication.setAlternateIconName)
  try {
    await invoke<void>("set_app_theme_icon", { theme: themeId });
  } catch {
    // Non-fatal (e.g. LiveContainer on iOS or Wayland on Linux)
    if (!isMobileOS()) {
      // ignore desktop icon set failures silently
    }
  }
}
