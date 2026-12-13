import { InstalledSource } from "../types";

export type CategoryOrderItem = "MOVIE" | "TV" | "ANIME";
export type DefaultCategoryOption = "HOME" | CategoryOrderItem;

export const DEFAULT_CATEGORY_ORDER: CategoryOrderItem[] = ["MOVIE", "TV", "ANIME"];

export function getEffectiveCategoryOrder(
  sources: InstalledSource[],
  configuredOrder?: CategoryOrderItem[] | null
): CategoryOrderItem[] {
  const result: CategoryOrderItem[] = [];
  const pushUnique = (cat: string) => {
    if (
      (cat === "MOVIE" || cat === "TV" || cat === "ANIME") &&
      result.indexOf(cat) < 0
    ) {
      result.push(cat);
    }
  };

  if (Array.isArray(configuredOrder) && configuredOrder.length > 0) {
    for (let i = 0; i < configuredOrder.length; i += 1) {
      pushUnique(configuredOrder[i]);
    }
  } else {
    const enabledSorted = sources
      .filter((s) => s.enabled)
      .slice()
      .sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
    for (let i = 0; i < enabledSorted.length; i += 1) {
      const types = enabledSorted[i].supportedTypes || [];
      for (let j = 0; j < types.length; j += 1) {
        pushUnique(types[j]);
      }
    }
  }

  for (let i = 0; i < DEFAULT_CATEGORY_ORDER.length; i += 1) {
    pushUnique(DEFAULT_CATEGORY_ORDER[i]);
  }
  return result;
}
