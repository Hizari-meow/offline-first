import type { PullResponse, PushRequest, PushResponse } from "sync-core";
import { SessionExpiredError, type AuthSession } from "../auth/session";
import type { SyncApi } from "./types";

export class RetryableError extends Error {}

export function createHttpSyncApi(deps: {
  baseUrl: string;
  session: AuthSession;
  fetchImpl?: typeof fetch;
}): SyncApi {
  const fetchFn = deps.fetchImpl ?? fetch;

  async function request<T>(path: string, init: RequestInit, retried = false): Promise<T> {
    const usedToken = await deps.session.getAccessToken();
    if (!usedToken) {
      throw new SessionExpiredError();
    }

    let res: Response;
    try {
      res = await fetchFn(`${deps.baseUrl}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(init.headers as Record<string, string> | undefined),
          Authorization: `Bearer ${usedToken}`,
        },
      });
    } catch {
      throw new RetryableError("network");
    }

    if (res.status === 401 && !retried) {
      await deps.session.refreshSingleFlight(usedToken);
      return request<T>(path, init, true);
    }

    if (res.status === 429 || res.status >= 500) {
      throw new RetryableError(`http_${res.status}`);
    }

    if (!res.ok) {
      throw new Error(`http_${res.status}`);
    }

    return (await res.json()) as T;
  }

  return {
    push: (req: PushRequest) =>
      request<PushResponse>("/sync/push", {
        method: "POST",
        body: JSON.stringify(req),
      }),
    pull: ({ since, limit }) =>
      request<PullResponse>(`/sync/pull?since=${since}&limit=${limit}`, {
        method: "GET",
      }),
  };
}
