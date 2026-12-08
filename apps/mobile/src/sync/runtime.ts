import { AppState } from "react-native";
import type { HybridLogicalClock } from "sync-core";
import {
  applyDiscardChoice,
  applyMergeChoice,
  clearLocalUserData,
  countUnsyncedOutboxOps,
  evaluateLoginDataPolicy,
} from "../auth/onboarding-policy";
import { createAuthSession, type AuthSession, type SessionUser } from "../auth/session";
import { getDb, getSecureStore } from "../db/client";
import { migrate } from "../db/migrations";
import { seedDefaults } from "../db/seed";
import type { DbClient } from "../db/types";
import { useUiStore } from "../store/ui-store";
import { createClock } from "./clock";
import { initDeviceId } from "./device";
import { SyncEngine } from "./engine";
import { createHttpSyncApi } from "./httpApi";
import { subscribeLocalMutations } from "./mutate";
import { createSqliteSyncStore } from "./sqliteStore";
import { fullResync } from "./sync-state";
import type { SyncApi, SyncStore } from "./types";

export interface SyncRuntime {
  db: DbClient;
  clock: HybridLogicalClock;
  deviceId: string;
  session: AuthSession;
  store: SyncStore;
  api: SyncApi;
  engine: SyncEngine;
}

let activeRuntime: SyncRuntime | null = null;
let bootPromise: Promise<SyncRuntime> | null = null;
let triggersStarted = false;

function resolveApiBaseUrl(): string {
  return process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000";
}

function resolveSyncPollIntervalMs(): number {
  const raw = Number(process.env.EXPO_PUBLIC_SYNC_POLL_MS);
  if (Number.isFinite(raw) && raw >= 1000) {
    return Math.trunc(raw);
  }
  return 5 * 60_000;
}

function startRuntimeTriggers(runtime: SyncRuntime): void {
  if (triggersStarted) return;
  triggersStarted = true;

  subscribeLocalMutations(() => {
    void runtime.session.getUser().then((user) => {
      if (user && !useUiStore.getState().pendingAuthChoiceUserId) {
        runtime.engine.requestSyncDebounced();
      }
    });
  });

  AppState.addEventListener("change", (state) => {
    if (state === "active") {
      void runtime.session.getUser().then((user) => {
        if (user && !useUiStore.getState().pendingAuthChoiceUserId) {
          runtime.engine.requestSync();
        }
      });
    }
  });

  setInterval(() => {
    void runtime.session.getUser().then((user) => {
      if (user && !useUiStore.getState().pendingAuthChoiceUserId) {
        runtime.engine.requestSync();
      }
    });
  }, resolveSyncPollIntervalMs());
}

export async function bootstrapLocalApp(): Promise<SyncRuntime> {
  if (activeRuntime) return activeRuntime;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    const db = getDb();
    const secureStore = getSecureStore();
    await migrate(db);
    const deviceId = await initDeviceId(db, secureStore);
    const clock = createClock(deviceId);
    const savedHlc = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_state WHERE key = 'hlc'",
    );
    clock.restore(savedHlc?.value ?? null);
    await seedDefaults(db);

    const baseUrl = resolveApiBaseUrl();
    const session = createAuthSession({
      baseUrl,
      secureStore,
      onSessionExpired: () => {
        useUiStore.getState().setSyncStatus("auth_required");
        useUiStore.getState().setSyncUserEmail(null);
        useUiStore
          .getState()
          .setSyncError(
            "Phiên đăng nhập đã hết hạn — cần đăng nhập lại để tiếp tục đồng bộ (dữ liệu offline & outbox vẫn an toàn).",
          );
      },
    });
    const store = createSqliteSyncStore(db, clock);
    const api = createHttpSyncApi({ baseUrl, session });
    const engine = new SyncEngine({
      api,
      store,
      deviceId,
      isOnline: async () => true,
      onStatus: (status) => useUiStore.getState().setSyncStatus(status),
    });
    await engine.init();

    const user = await session.restore();
    useUiStore.getState().setSyncUserEmail(user?.email ?? null);

    const runtime: SyncRuntime = { db, clock, deviceId, session, store, api, engine };
    activeRuntime = runtime;
    startRuntimeTriggers(runtime);
    if (user) {
      engine.requestSync();
    }
    return runtime;
  })().finally(() => {
    bootPromise = null;
  });

  return bootPromise;
}

export function getRuntime(): SyncRuntime {
  if (!activeRuntime) {
    throw new Error("Cơ sở dữ liệu chưa được khởi tạo. Hãy gọi bootstrapLocalApp() trước.");
  }
  return activeRuntime;
}

async function finishAuthSession(
  runtime: SyncRuntime,
  user: SessionUser,
): Promise<"ready" | "needs_choice"> {
  useUiStore.getState().setSyncError(null);
  useUiStore.getState().setSyncUserEmail(user.email);
  const outcome = await evaluateLoginDataPolicy(runtime.db, runtime.api, user.id);
  if (outcome === "needs_choice") {
    useUiStore.getState().setPendingAuthChoiceUserId(user.id);
    return "needs_choice";
  }
  useUiStore.getState().setPendingAuthChoiceUserId(null);
  await runtime.engine.syncNow();
  return "ready";
}

export async function registerAndSync(
  email: string,
  password: string,
): Promise<"ready" | "needs_choice"> {
  const runtime = getRuntime();
  const user = await runtime.session.register(email, password);
  return finishAuthSession(runtime, user);
}

export async function loginAndSync(
  email: string,
  password: string,
): Promise<"ready" | "needs_choice"> {
  const runtime = getRuntime();
  const user = await runtime.session.login(email, password);
  return finishAuthSession(runtime, user);
}

export async function resolveLoginConflictChoice(choice: "merge" | "discard"): Promise<void> {
  const runtime = getRuntime();
  const userId = useUiStore.getState().pendingAuthChoiceUserId;
  if (!userId) return;

  if (choice === "merge") {
    await applyMergeChoice(runtime.db, userId);
  } else {
    await applyDiscardChoice(runtime.db, userId);
  }
  useUiStore.getState().setPendingAuthChoiceUserId(null);
  await runtime.engine.syncNow();
}

export async function triggerSyncNow(): Promise<void> {
  const runtime = getRuntime();
  useUiStore.getState().setSyncError(null);
  try {
    await runtime.engine.syncNow();
  } catch (err) {
    useUiStore.getState().setSyncError((err as Error).message);
    throw err;
  }
}

export async function triggerFullResync(): Promise<void> {
  const runtime = getRuntime();
  useUiStore.getState().setSyncError(null);
  await fullResync(runtime.db);
  await runtime.engine.syncNow();
}

export async function retryFailedSyncOp(opId: string): Promise<void> {
  const runtime = getRuntime();
  await runtime.store.retryFailedOp(opId);
  if (await runtime.session.getUser()) {
    runtime.engine.requestSync();
  }
}

export async function discardFailedSyncOp(opId: string): Promise<void> {
  const runtime = getRuntime();
  await runtime.store.discardFailedOp(opId);
}

export async function getUnsyncedCountForLogout(): Promise<number> {
  const runtime = getRuntime();
  return countUnsyncedOutboxOps(runtime.db);
}

export async function logoutAccount(): Promise<void> {
  const runtime = getRuntime();
  await runtime.session.logout();
  await clearLocalUserData(runtime.db, true);
  useUiStore.getState().setSyncUserEmail(null);
  useUiStore.getState().setPendingAuthChoiceUserId(null);
  useUiStore.getState().setSyncStatus("idle");
  useUiStore.getState().setSyncError(null);
}

export async function deleteAccountAndClearLocal(password: string): Promise<void> {
  if (!password) {
    throw new Error("Vui lòng nhập mật khẩu hiện tại để xác nhận");
  }
  const runtime = getRuntime();
  await runtime.session.deleteAccount(password);
  await clearLocalUserData(runtime.db, true);
  useUiStore.getState().setSyncUserEmail(null);
  useUiStore.getState().setPendingAuthChoiceUserId(null);
  useUiStore.getState().setSyncStatus("idle");
  useUiStore.getState().setSyncError(null);
}
