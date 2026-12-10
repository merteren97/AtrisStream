export interface SubtitleLanguageOption {
  code: string;
  labelTr: string;
  labelEn: string;
}

export const SUBTITLE_LANGUAGE_OPTIONS: SubtitleLanguageOption[] = [
  { code: "tr", labelTr: "Türkçe", labelEn: "Turkish" },
  { code: "en", labelTr: "İngilizce", labelEn: "English" },
  { code: "de", labelTr: "Almanca", labelEn: "German" },
  { code: "fr", labelTr: "Fransızca", labelEn: "French" },
  { code: "es", labelTr: "İspanyolca", labelEn: "Spanish" },
  { code: "ja", labelTr: "Japonca", labelEn: "Japanese" },
  { code: "ar", labelTr: "Arapça", labelEn: "Arabic" },
  { code: "pt", labelTr: "Portekizce", labelEn: "Portuguese" },
  { code: "it", labelTr: "İtalyanca", labelEn: "Italian" },
  { code: "ru", labelTr: "Rusça", labelEn: "Russian" },
  { code: "ko", labelTr: "Korece", labelEn: "Korean" },
  { code: "zh", labelTr: "Çince", labelEn: "Chinese" },
  { code: "nl", labelTr: "Felemenkçe", labelEn: "Dutch" },
  { code: "pl", labelTr: "Lehçe", labelEn: "Polish" },
];

const LANG_ALIAS_MAP: Record<string, string> = {
  tr: "tr",
  tur: "tr",
  turkish: "tr",
  türkçe: "tr",
  turkce: "tr",

  en: "en",
  eng: "en",
  english: "en",
  ingilizce: "en",
  cr_english: "en",

  de: "de",
  deu: "de",
  ger: "de",
  german: "de",
  deutsch: "de",
  almanca: "de",

  fr: "fr",
  fra: "fr",
  fre: "fr",
  french: "fr",
  français: "fr",
  francais: "fr",
  fransızca: "fr",
  fransizca: "fr",

  es: "es",
  spa: "es",
  spanish: "es",
  español: "es",
  espanol: "es",
  ispanyolca: "es",

  ja: "ja",
  jpn: "ja",
  jap: "ja",
  japanese: "ja",
  japonca: "ja",

  ar: "ar",
  ara: "ar",
  arabic: "ar",
  arapça: "ar",
  arapca: "ar",

  pt: "pt",
  por: "pt",
  portuguese: "pt",
  português: "pt",
  portugues: "pt",
  portekizce: "pt",

  it: "it",
  ita: "it",
  italian: "it",
  italiano: "it",
  italyanca: "it",

  ru: "ru",
  rus: "ru",
  russian: "ru",
  rusça: "ru",
  rusca: "ru",

  ko: "ko",
  kor: "ko",
  korean: "ko",
  korece: "ko",

  zh: "zh",
  zho: "zh",
  chi: "zh",
  chinese: "zh",
  çince: "zh",
  cince: "zh",

  nl: "nl",
  nld: "nl",
  dut: "nl",
  dutch: "nl",
  nederlands: "nl",
  felemenkçe: "nl",
  felemenkce: "nl",

  pl: "pl",
  pol: "pl",
  polish: "pl",
  polski: "pl",
  lehçe: "pl",
  lehce: "pl",
};

const LABEL_KEYWORDS: Record<string, string[]> = {
  tr: ["turkish", "türkçe", "turkce"],
  en: ["english", "cr_english", "ingilizce"],
  de: ["german", "deutsch", "almanca"],
  fr: ["french", "français", "francais", "fransızca", "fransizca"],
  es: ["spanish", "español", "espanol", "ispanyolca"],
  ja: ["japanese", "japonca"],
  ar: ["arabic", "arapça", "arapca"],
  pt: ["portuguese", "português", "portugues", "portekizce"],
  it: ["italian", "italiano", "italyanca"],
  ru: ["russian", "rusça", "rusca"],
  ko: ["korean", "korece"],
  zh: ["chinese", "mandarin", "cantonese", "çince", "cince"],
  nl: ["dutch", "nederlands", "felemenkçe", "felemenkce"],
  pl: ["polish", "polski", "lehçe", "lehce"],
};

export function normalizeSubtitleLang(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return "";

  if (LANG_ALIAS_MAP[cleaned]) {
    return LANG_ALIAS_MAP[cleaned];
  }

  // Handle locale codes like en-US, pt_BR, zh-Hans, cr_english
  const primaryToken = cleaned.split(/[-_\s/()]+/).filter(Boolean)[0];
  if (primaryToken && LANG_ALIAS_MAP[primaryToken]) {
    return LANG_ALIAS_MAP[primaryToken];
  }

  // Check if any alias appears as a distinct word/token
  const tokens = cleaned.split(/[^a-zçğıöşü]+/i).filter(Boolean);
  for (const token of tokens) {
    if (LANG_ALIAS_MAP[token]) {
      return LANG_ALIAS_MAP[token];
    }
  }

  return cleaned;
}

export function matchesSubtitleLang(
  trackLang: string | null | undefined,
  trackLabel: string | null | undefined,
  targetLang: string | null | undefined
): boolean {
  const normalizedTarget = normalizeSubtitleLang(targetLang);
  if (!normalizedTarget || normalizedTarget === "off" || normalizedTarget === "all") {
    return false;
  }

  if (trackLang && normalizeSubtitleLang(trackLang) === normalizedTarget) {
    return true;
  }

  if (trackLabel) {
    const labelLower = trackLabel.trim().toLowerCase();
    const keywords = LABEL_KEYWORDS[normalizedTarget];
    if (keywords && keywords.some((kw) => labelLower.includes(kw))) {
      return true;
    }
    if (normalizeSubtitleLang(trackLabel) === normalizedTarget) {
      return true;
    }
  }

  return false;
}

export function getSubtitleLangLabel(code: string, uiLang: "tr" | "en"): string {
  const normalized = normalizeSubtitleLang(code);
  const found = SUBTITLE_LANGUAGE_OPTIONS.find((opt) => opt.code === normalized);
  if (found) {
    return uiLang === "tr" ? found.labelTr : found.labelEn;
  }
  return code ? code.toUpperCase() : "";
}
