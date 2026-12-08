import type { PullResponse, PushRequest, PushResponse } from "sync-core";
import { SessionExpiredError, TransientAuthError, type AuthSession } from "../auth/session";
import type { SyncApi } from "./types";

export class RetryableError extends Error {}

// Cho phép chờ ~65s để chịu được cold-start khi API free-tier ngủ (Render ~1 phút).
const DEFAULT_REQUEST_TIMEOUT_MS = 65_000;

export function createHttpSyncApi(deps: {
  baseUrl: string;
  session: AuthSession;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
}): SyncApi {
  const fetchFn = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  async function request<T>(path: string, init: RequestInit, retried = false): Promise<T> {
    const usedToken = await deps.session.getAccessToken();
    if (!usedToken) {
      throw new SessionExpiredError();
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const callerSignal = init.signal;
    const abortFromCaller = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) {
        clearTimeout(timer);
        throw new RetryableError("aborted");
      }
      callerSignal.addEventListener("abort", abortFromCaller, { once: true });
    }

    let res: Response;
    try {
      res = await fetchFn(`${deps.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...(init.headers as Record<string, string> | undefined),
          Authorization: `Bearer ${usedToken}`,
        },
      });
    } catch {
      throw new RetryableError(timedOut ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abortFromCaller);
    }

    if (res.status === 401 && !retried) {
      try {
        await deps.session.refreshSingleFlight(usedToken);
      } catch (err) {
        if (err instanceof TransientAuthError) {
          throw new RetryableError(err.message);
        }
        throw err;
      }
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
