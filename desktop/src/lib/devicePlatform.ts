export type DeviceKind = "tv" | "mobile" | "desktop";
export type MobileSubPlatform = "ios" | "android" | null;

export interface DevicePlatformLabels {
  tv?: string;
  mobile?: string;
  desktop?: string;
}

export interface DevicePlatformInfo {
  kind: DeviceKind;
  subPlatform: MobileSubPlatform;
  isTv: boolean;
  badge: string;
}

const TV_NAME_RE =
  /\b(tv|shield|chromecast|bravia|fire\s*stick|fire\s*tv|mi\s*box|android\s*tv|google\s*tv|apple\s*tv|webos|tizen)\b/i;
const IOS_NAME_RE = /\b(iphone|ipad|ipod|ios|ipados)\b/i;
const ANDROID_MOBILE_NAME_RE =
  /\b(android|pixel|galaxy|xiaomi|redmi|poco|oneplus|huawei|oppo|vivo|samsung|phone|telefon|mobil)\b/i;
const DESKTOP_NAME_RE =
  /\b(windows|win10|win11|macbook|imac|macos|mac|linux|ubuntu|fedora|arch|desktop|pc|laptop|workstation|masaüstü)\b/i;

function detectSubPlatform(
  platform?: string | null,
  name?: string | null
): MobileSubPlatform {
  const p = (platform ?? "").trim().toLowerCase();
  const n = (name ?? "").trim().toLowerCase();

  if (
    p === "ios" ||
    p.includes("iphone") ||
    p.includes("ipad") ||
    p.includes("ipados")
  ) {
    return "ios";
  }
  if (
    p === "android" ||
    p.includes("android_mobile") ||
    p.includes("android-mobile")
  ) {
    return "android";
  }
  if (!p || p === "mobile") {
    if (IOS_NAME_RE.test(n)) return "ios";
    if (ANDROID_MOBILE_NAME_RE.test(n) && !TV_NAME_RE.test(n)) return "android";
  }
  return null;
}

export function classifyDevicePlatform(
  platform?: string | null,
  name?: string | null
): DeviceKind {
  const p = (platform ?? "").trim().toLowerCase();
  const n = (name ?? "").trim().toLowerCase();

  if (p) {
    if (
      p === "tv" ||
      p.includes("android_tv") ||
      p.includes("android-tv") ||
      p.includes("androidtv") ||
      p.includes("google_tv") ||
      p.includes("fire_tv") ||
      p.includes("firetv")
    ) {
      return "tv";
    }
    if (
      p === "ios" ||
      p === "android" ||
      p.includes("mobile") ||
      p.includes("iphone") ||
      p.includes("ipad") ||
      p.includes("phone") ||
      p.includes("tablet")
    ) {
      return "mobile";
    }
    if (
      p.includes("windows") ||
      p === "win" ||
      p.includes("macos") ||
      p.includes("darwin") ||
      p.includes("linux") ||
      p.includes("desktop")
    ) {
      return "desktop";
    }
  }

  // Legacy paired devices without explicit platform field: infer from device name
  if (TV_NAME_RE.test(n)) return "tv";
  if (IOS_NAME_RE.test(n)) return "mobile";
  if (ANDROID_MOBILE_NAME_RE.test(n)) return "mobile";
  if (DESKTOP_NAME_RE.test(n)) return "desktop";

  // Legacy paired devices before v0.2.3 were primarily Android TVs
  return "tv";
}

export function getDevicePlatformInfo(
  platform?: string | null,
  name?: string | null,
  labels?: DevicePlatformLabels
): DevicePlatformInfo {
  const kind = classifyDevicePlatform(platform, name);
  const subPlatform = kind === "mobile" ? detectSubPlatform(platform, name) : null;
  const tvLabel = labels?.tv ?? "TV";
  const mobileLabel = labels?.mobile ?? "Mobil";
  const desktopLabel = labels?.desktop ?? "Masaüstü";

  let badge: string;
  if (kind === "tv") {
    badge = tvLabel;
  } else if (kind === "mobile") {
    if (subPlatform === "ios") {
      badge = `${mobileLabel} · iOS`;
    } else if (subPlatform === "android") {
      badge = `${mobileLabel} · Android`;
    } else {
      badge = mobileLabel;
    }
  } else {
    badge = desktopLabel;
  }

  return {
    kind,
    subPlatform,
    isTv: kind === "tv",
    badge,
  };
}
