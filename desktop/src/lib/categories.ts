import type { CategoryType, DefaultCategory, InstalledSource } from "../types/models";

export const DEFAULT_CATEGORY_ORDER: CategoryType[] = ["MOVIE", "TV", "ANIME"];

const VALID_CATEGORIES = new Set<CategoryType>(DEFAULT_CATEGORY_ORDER);

function isCategoryType(value: unknown): value is CategoryType {
  return typeof value === "string" && VALID_CATEGORIES.has(value as CategoryType);
}

/**
 * Resolves the display order of main media categories ("MOVIE", "TV", "ANIME").
 * - If `categoryOrder` is explicitly configured, validates and completes it with any missing categories.
 * - Otherwise, defaults to Movies -> Series -> Anime (`["MOVIE", "TV", "ANIME"]`).
 */
export function resolveCategoryOrder(
  _sources: InstalledSource[],
  categoryOrder?: CategoryType[] | null
): CategoryType[] {
  const result: CategoryType[] = [];
  const seen = new Set<CategoryType>();

  const pushUnique = (cat: CategoryType) => {
    if (!seen.has(cat)) {
      seen.add(cat);
      result.push(cat);
    }
  };

  if (Array.isArray(categoryOrder) && categoryOrder.length > 0) {
    for (const item of categoryOrder) {
      if (isCategoryType(item)) {
        pushUnique(item);
      }
    }
  }

  for (const fallback of DEFAULT_CATEGORY_ORDER) {
    pushUnique(fallback);
  }

  return result;
}

export function categoryToRoute(
  category: CategoryType
): "movies" | "series" | "anime" {
  if (category === "MOVIE") return "movies";
  if (category === "TV") return "series";
  return "anime";
}

export function defaultCategoryToRoute(
  category?: DefaultCategory | null
): "home" | "movies" | "series" | "anime" {
  if (!category || category === "HOME") return "home";
  return categoryToRoute(category);
}
