import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/tauri";
import { getTranslations } from "../lib/i18n";
import { applyAccentThemeCss, readStoredAccentTheme } from "../lib/themes";
import type { AppPreferences } from "../types/models";

const DEFAULT_PREFS: AppPreferences = {
  playerEngine: "libmpv",
  hardwareDecoding: true,
  preferredQuality: "Auto",
  preferredSubtitleLang: "tr",
  preferredAudioLang: "",
  autoPlayNext: true,
  ambientVideo: false,
  playerLayout: "center",
  rememberLastSubtitleLang: true,
  accentTheme: readStoredAccentTheme(),
  language: "tr",
  subtitleAppearance: {
    fontSizeSp: 20,
    textColorArgb: 0xffffffff,
    backgroundColorArgb: 0x80000000,
    edgeType: 1,
    verticalOffsetPct: 8,
  },
  primaryMovieSourceId: null,
  primaryTvSourceId: null,
  primaryAnimeSourceId: null,
  trackSeriesNewEpisodes: true,
  categoryOrder: null,
  defaultCategory: null,
  hasSeenCategoryOrderHint: false,
};

export function usePreferences() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["preferences"],
    queryFn: api.getPreferences,
  });

  const prefs: AppPreferences = query.data
    ? {
        ...DEFAULT_PREFS,
        ...query.data,
        subtitleAppearance: {
          ...DEFAULT_PREFS.subtitleAppearance,
          ...(query.data.subtitleAppearance ?? {}),
        },
      }
    : DEFAULT_PREFS;
  const t = getTranslations(prefs.language);

  useEffect(() => {
    applyAccentThemeCss(prefs.accentTheme);
  }, [prefs.accentTheme]);

  const saveMutation = useMutation({
    mutationFn: (next: AppPreferences) => api.savePreferences(next),
    onSuccess: (_data, next) => {
      queryClient.setQueryData(["preferences"], next);
    },
  });

  return {
    prefs,
    t,
    isLoading: query.isLoading,
    savePreferences: saveMutation.mutateAsync,
    isSaving: saveMutation.isPending,
  };
}
