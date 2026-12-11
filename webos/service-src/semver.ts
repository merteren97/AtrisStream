export function compareSemver(aRaw: string, bRaw: string): number {
  const parse = (v: string): number[] => {
    const clean = (v || "0.0.0").trim().replace(/^v/i, "").split("-")[0] || "0.0.0";
    return clean.split(".").map((part) => {
      const n = parseInt(part.replace(/[^0-9]/g, ""), 10);
      return Number.isFinite(n) ? n : 0;
    });
  };
  const a = parse(aRaw);
  const b = parse(bRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

export function validateHttpUrl(raw: string): URL {
  const trimmed = (raw || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported");
  }
  return parsed;
}
