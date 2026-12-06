import { useCallback, useEffect, useState } from "react";
import type { EntityName } from "sync-core";
import { subscribeDbChanges } from "../../db/events";
import type { DbExecutor } from "../../db/types";
import { getRuntime } from "../../sync/runtime";

export interface DbQueryState<T> {
  data: T;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useDbQuery<T>(
  loader: (db: DbExecutor) => Promise<T>,
  initialValue: T,
  deps: readonly unknown[],
  watchEntities?: readonly EntityName[],
): DbQueryState<T> {
  const [data, setData] = useState<T>(initialValue);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let alive = true;
    const runLoad = async () => {
      try {
        const { db } = getRuntime();
        const result = await loader(db);
        if (alive) {
          setData(result);
          setError(null);
          setLoading(false);
        }
      } catch (err) {
        if (alive) {
          setError((err as Error).message);
          setLoading(false);
        }
      }
    };

    void runLoad();

    const unsub = subscribeDbChanges((changed) => {
      if (!watchEntities || changed.some((entity) => watchEntities.includes(entity))) {
        void runLoad();
      }
    });

    return () => {
      alive = false;
      unsub();
    };
  }, [...deps, nonce]);

  return { data, loading, error, refresh };
}
