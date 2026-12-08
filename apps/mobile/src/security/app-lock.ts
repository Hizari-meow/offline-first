import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import type { SecureStoreAdapter } from "../db/types";

export const LOCK_ENABLED_KEY = "expense_tracker_lock_enabled";
export const LOCK_PIN_SALT_KEY = "expense_tracker_lock_pin_salt";
export const LOCK_PIN_HASH_KEY = "expense_tracker_lock_pin_hash";
export const LOCK_TIMEOUT_MS_KEY = "expense_tracker_lock_timeout_ms";
export const LOCK_FAILED_ATTEMPTS_KEY = "expense_tracker_lock_failed_attempts";
export const LOCK_LOCKED_UNTIL_MS_KEY = "expense_tracker_lock_locked_until_ms";

export const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
export const MAX_FREE_PIN_ATTEMPTS = 5;
export const BASE_LOCKOUT_MS = 30_000;
export const MAX_LOCKOUT_MS = 15 * 60_000;

export interface AppLockState {
  initialized: boolean;
  enabled: boolean;
  locked: boolean;
  timeoutMs: number;
  biometricAvailable: boolean;
  failedAttempts: number;
  lockedUntilMs: number | null;
}

export interface BiometricAdapter {
  isAvailable(): Promise<boolean>;
  authenticate(promptMessage: string): Promise<boolean>;
}

const PIN_RE = /^\d{4,12}$/;

/**
 * Băm SHA-256 dùng `@noble/hashes` đã kiểm toán (đạt chuẩn NIST FIPS 180-4).
 */
export function sha256Hex(input: string): string {
  return bytesToHex(sha256(utf8ToBytes(input)));
}

/**
 * Thời gian khóa tạm tăng dần theo số lần nhập sai PIN (từ lần thứ 5 trở đi: 30s, 60s, 120s..., tối đa 15 phút).
 */
export function computePinLockoutMs(failedAttempts: number): number {
  if (failedAttempts < MAX_FREE_PIN_ATTEMPTS) {
    return 0;
  }
  const exponent = Math.min(10, failedAttempts - MAX_FREE_PIN_ATTEMPTS);
  return Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** exponent);
}

function generateSaltHex(numBytes = 16): string {
  const bytes = new Uint8Array(numBytes);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function createExpoBiometricAdapter(): BiometricAdapter {
  return {
    async isAvailable(): Promise<boolean> {
      try {
        const LocalAuth = await import("expo-local-authentication");
        const hasHardware = await LocalAuth.hasHardwareAsync();
        if (!hasHardware) return false;
        return LocalAuth.isEnrolledAsync();
      } catch {
        return false;
      }
    },
    async authenticate(promptMessage: string): Promise<boolean> {
      try {
        const LocalAuth = await import("expo-local-authentication");
        const result = await LocalAuth.authenticateAsync({
          promptMessage,
          fallbackLabel: "Dùng mã PIN",
          disableDeviceFallback: true,
        });
        return result.success;
      } catch {
        return false;
      }
    },
  };
}

export interface AppLockController {
  getState(): AppLockState;
  subscribe(listener: (state: AppLockState) => void): () => void;
  init(): Promise<AppLockState>;
  enable(pin: string, timeoutMs?: number): Promise<void>;
  disable(): Promise<void>;
  setTimeoutMs(ms: number): Promise<void>;
  lockNow(): void;
  onAppStateChange(nextState: string): void;
  unlockWithPin(pin: string): Promise<boolean>;
  unlockWithBiometrics(): Promise<boolean>;
}

export function createAppLockController(deps: {
  secureStore: SecureStoreAdapter;
  biometrics?: BiometricAdapter;
  now?: () => number;
}): AppLockController {
  const { secureStore, biometrics = createExpoBiometricAdapter(), now = () => Date.now() } = deps;
  const listeners = new Set<(state: AppLockState) => void>();

  let state: AppLockState = {
    initialized: false,
    enabled: false,
    locked: false,
    timeoutMs: DEFAULT_LOCK_TIMEOUT_MS,
    biometricAvailable: false,
    failedAttempts: 0,
    lockedUntilMs: null,
  };
  let backgroundedAt: number | null = null;
  let authenticatingBiometric = false;

  const update = (patch: Partial<AppLockState>): AppLockState => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener(state);
    }
    return state;
  };

  const parseStoredTimeout = (raw: string | null): number => {
    if (!raw) return DEFAULT_LOCK_TIMEOUT_MS;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : DEFAULT_LOCK_TIMEOUT_MS;
  };

  const parseNonNegInt = (raw: string | null): number => {
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  };

  const clearLockoutPersistence = async () => {
    await Promise.all([
      secureStore.deleteItemAsync(LOCK_FAILED_ATTEMPTS_KEY),
      secureStore.deleteItemAsync(LOCK_LOCKED_UNTIL_MS_KEY),
    ]);
  };

  const recordFailedAttempt = async () => {
    const nextFailed = state.failedAttempts + 1;
    const cooldownMs = computePinLockoutMs(nextFailed);
    const nextLockedUntil = cooldownMs > 0 ? now() + cooldownMs : null;

    await secureStore.setItemAsync(LOCK_FAILED_ATTEMPTS_KEY, String(nextFailed));
    if (nextLockedUntil !== null) {
      await secureStore.setItemAsync(LOCK_LOCKED_UNTIL_MS_KEY, String(nextLockedUntil));
    } else {
      await secureStore.deleteItemAsync(LOCK_LOCKED_UNTIL_MS_KEY);
    }

    update({
      failedAttempts: nextFailed,
      lockedUntilMs: nextLockedUntil,
    });
  };

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async init() {
      const [
        enabledRaw,
        hashRaw,
        saltRaw,
        timeoutRaw,
        failedRaw,
        lockedUntilRaw,
        biometricAvailable,
      ] = await Promise.all([
        secureStore.getItemAsync(LOCK_ENABLED_KEY),
        secureStore.getItemAsync(LOCK_PIN_HASH_KEY),
        secureStore.getItemAsync(LOCK_PIN_SALT_KEY),
        secureStore.getItemAsync(LOCK_TIMEOUT_MS_KEY),
        secureStore.getItemAsync(LOCK_FAILED_ATTEMPTS_KEY),
        secureStore.getItemAsync(LOCK_LOCKED_UNTIL_MS_KEY),
        biometrics.isAvailable().catch(() => false),
      ]);
      const enabled = enabledRaw === "1" && Boolean(hashRaw) && Boolean(saltRaw);
      const timeoutMs = parseStoredTimeout(timeoutRaw);
      const failedAttempts = enabled ? parseNonNegInt(failedRaw) : 0;
      const parsedUntil = enabled && lockedUntilRaw ? Number(lockedUntilRaw) : NaN;
      const lockedUntilMs =
        Number.isFinite(parsedUntil) && parsedUntil > now() ? parsedUntil : null;
      backgroundedAt = null;
      return update({
        initialized: true,
        enabled,
        locked: enabled,
        timeoutMs,
        biometricAvailable,
        failedAttempts,
        lockedUntilMs,
      });
    },

    async enable(pin: string, timeoutMs = state.timeoutMs) {
      if (!PIN_RE.test(pin)) {
        throw new Error("Mã PIN phải gồm 4 đến 12 chữ số (khuyến nghị 6 chữ số)");
      }
      if (!Number.isInteger(timeoutMs) || timeoutMs < 0) {
        throw new Error("Thời gian chờ khóa không hợp lệ");
      }
      const salt = generateSaltHex(16);
      const hash = sha256Hex(`${salt}:${pin}`);
      await secureStore.setItemAsync(LOCK_PIN_SALT_KEY, salt);
      await secureStore.setItemAsync(LOCK_PIN_HASH_KEY, hash);
      await secureStore.setItemAsync(LOCK_TIMEOUT_MS_KEY, String(timeoutMs));
      await secureStore.setItemAsync(LOCK_ENABLED_KEY, "1");
      await clearLockoutPersistence();
      backgroundedAt = null;
      const biometricAvailable = await biometrics.isAvailable().catch(() => false);
      update({
        initialized: true,
        enabled: true,
        locked: false,
        timeoutMs,
        biometricAvailable,
        failedAttempts: 0,
        lockedUntilMs: null,
      });
    },

    async disable() {
      await Promise.all([
        secureStore.deleteItemAsync(LOCK_ENABLED_KEY),
        secureStore.deleteItemAsync(LOCK_PIN_SALT_KEY),
        secureStore.deleteItemAsync(LOCK_PIN_HASH_KEY),
        clearLockoutPersistence(),
      ]);
      backgroundedAt = null;
      update({
        enabled: false,
        locked: false,
        failedAttempts: 0,
        lockedUntilMs: null,
      });
    },

    async setTimeoutMs(ms: number) {
      if (!Number.isInteger(ms) || ms < 0) {
        throw new Error("Thời gian chờ khóa không hợp lệ");
      }
      await secureStore.setItemAsync(LOCK_TIMEOUT_MS_KEY, String(ms));
      update({ timeoutMs: ms });
    },

    lockNow() {
      if (!state.enabled) return;
      backgroundedAt = null;
      update({ locked: true });
    },

    onAppStateChange(nextState: string) {
      if (authenticatingBiometric) {
        return;
      }
      // Bỏ qua "inactive" (notification shade, dialog hệ thống / biometric)
      if (nextState === "background") {
        if (backgroundedAt === null) {
          backgroundedAt = now();
        }
        return;
      }
      if (nextState === "active") {
        if (state.enabled && !state.locked && backgroundedAt !== null) {
          const elapsed = now() - backgroundedAt;
          if (elapsed >= state.timeoutMs) {
            backgroundedAt = null;
            update({ locked: true });
            return;
          }
        }
        backgroundedAt = null;
      }
    },

    async unlockWithPin(pin: string) {
      const currentNow = now();
      if (state.lockedUntilMs !== null && currentNow < state.lockedUntilMs) {
        return false;
      }
      if (state.lockedUntilMs !== null && currentNow >= state.lockedUntilMs) {
        await secureStore.deleteItemAsync(LOCK_LOCKED_UNTIL_MS_KEY);
        update({ lockedUntilMs: null });
      }

      if (!PIN_RE.test(pin)) {
        await recordFailedAttempt();
        return false;
      }
      const [salt, storedHash] = await Promise.all([
        secureStore.getItemAsync(LOCK_PIN_SALT_KEY),
        secureStore.getItemAsync(LOCK_PIN_HASH_KEY),
      ]);
      if (!salt || !storedHash) {
        return false;
      }
      const candidateHash = sha256Hex(`${salt}:${pin}`);
      if (!constantTimeEqual(candidateHash, storedHash)) {
        await recordFailedAttempt();
        return false;
      }
      backgroundedAt = null;
      await clearLockoutPersistence();
      update({
        locked: false,
        failedAttempts: 0,
        lockedUntilMs: null,
      });
      return true;
    },

    async unlockWithBiometrics() {
      if (!state.enabled || !state.biometricAvailable) {
        return false;
      }
      authenticatingBiometric = true;
      try {
        const ok = await biometrics.authenticate("Mở khóa Expense Tracker");
        if (ok) {
          backgroundedAt = null;
          await clearLockoutPersistence();
          update({
            locked: false,
            failedAttempts: 0,
            lockedUntilMs: null,
          });
        }
        return ok;
      } finally {
        authenticatingBiometric = false;
      }
    },
  };
}
