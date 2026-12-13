import { InstalledSource } from "../types";

export type CategoryOrderItem = "MOVIE" | "TV" | "ANIME";
export type DefaultCategoryOption = "HOME" | CategoryOrderItem;

export const DEFAULT_CATEGORY_ORDER: CategoryOrderItem[] = ["MOVIE", "TV", "ANIME"];

export function getEffectiveCategoryOrder(
  _sources: InstalledSource[],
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
  }

  for (let i = 0; i < DEFAULT_CATEGORY_ORDER.length; i += 1) {
    pushUnique(DEFAULT_CATEGORY_ORDER[i]);
  }
  return result;
}
