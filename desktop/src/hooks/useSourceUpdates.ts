import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/tauri";
import type { RepoCatalogSource, SourceRepositoryView } from "../types/models";

const AUTO_REFRESH_STALE_MS = 15 * 60 * 1000;

export interface SourceUpdateTarget {
  repoUrl: string;
  catalogItem: RepoCatalogSource;
}

export function useSourceUpdates() {
  const { data: repositories = [] } = useQuery<SourceRepositoryView[]>({
    queryKey: ["sourceRepositories"],
    queryFn: api.getSourceRepositories,
    staleTime: 60_000,
  });

  const totalUpdates = useMemo(
    () => repositories.reduce((sum, r) => sum + (r.updateCount || 0), 0),
    [repositories]
  );

  const updateTargetById = useMemo(() => {
    const map = new Map<string, SourceUpdateTarget>();
    for (const view of repositories) {
      for (const item of view.sources) {
        if (item.installState === "updateAvailable") {
          map.set(item.id, {
            repoUrl: view.repository.url,
            catalogItem: item,
          });
        }
      }
    }
    return map;
  }, [repositories]);

  return {
    repositories,
    totalUpdates,
    updateTargetById,
  };
}

export function useAutoCheckSourceRepositories() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const repos = await api.getSourceRepositories();
        if (cancelled || repos.length === 0) return;

        const now = Date.now();
        const needsRefresh = repos.some((view) => {
          const syncedAt = view.repository.lastSyncedAt || 0;
          const syncedMs = syncedAt > 1_000_000_000_000 ? syncedAt : syncedAt * 1000;
          return syncedMs <= 0 || now - syncedMs >= AUTO_REFRESH_STALE_MS;
        });
        if (!needsRefresh) return;

        await api.refreshAllSourceRepositories();
        if (!cancelled) {
          queryClient.invalidateQueries({ queryKey: ["sourceRepositories"] });
        }
      } catch {
        // Best-effort silent background check
      }
    }, 3500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [queryClient]);
}
