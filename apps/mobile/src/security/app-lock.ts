import type { SecureStoreAdapter } from "../db/types";

export const LOCK_ENABLED_KEY = "expense_tracker_lock_enabled";
export const LOCK_PIN_SALT_KEY = "expense_tracker_lock_pin_salt";
export const LOCK_PIN_HASH_KEY = "expense_tracker_lock_pin_hash";
export const LOCK_TIMEOUT_MS_KEY = "expense_tracker_lock_timeout_ms";
export const DEFAULT_LOCK_TIMEOUT_MS = 30_000;

export interface AppLockState {
  initialized: boolean;
  enabled: boolean;
  locked: boolean;
  timeoutMs: number;
  biometricAvailable: boolean;
}

export interface BiometricAdapter {
  isAvailable(): Promise<boolean>;
  authenticate(promptMessage: string): Promise<boolean>;
}

const PIN_RE = /^\d{4,8}$/;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure TypeScript SHA-256 (FIPS 180-4) để băm PIN kèm salt mà không phụ thuộc API gốc.
 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const hi = Math.floor(bitLen / 0x1_0000_0000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3);
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("");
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

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async init() {
      const [enabledRaw, hashRaw, saltRaw, timeoutRaw, biometricAvailable] = await Promise.all([
        secureStore.getItemAsync(LOCK_ENABLED_KEY),
        secureStore.getItemAsync(LOCK_PIN_HASH_KEY),
        secureStore.getItemAsync(LOCK_PIN_SALT_KEY),
        secureStore.getItemAsync(LOCK_TIMEOUT_MS_KEY),
        biometrics.isAvailable().catch(() => false),
      ]);
      const enabled = enabledRaw === "1" && Boolean(hashRaw) && Boolean(saltRaw);
      const timeoutMs = parseStoredTimeout(timeoutRaw);
      backgroundedAt = null;
      return update({
        initialized: true,
        enabled,
        locked: enabled,
        timeoutMs,
        biometricAvailable,
      });
    },

    async enable(pin: string, timeoutMs = state.timeoutMs) {
      if (!PIN_RE.test(pin)) {
        throw new Error("Mã PIN phải gồm 4 đến 8 chữ số");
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
      backgroundedAt = null;
      const biometricAvailable = await biometrics.isAvailable().catch(() => false);
      update({
        initialized: true,
        enabled: true,
        locked: false,
        timeoutMs,
        biometricAvailable,
      });
    },

    async disable() {
      await Promise.all([
        secureStore.deleteItemAsync(LOCK_ENABLED_KEY),
        secureStore.deleteItemAsync(LOCK_PIN_SALT_KEY),
        secureStore.deleteItemAsync(LOCK_PIN_HASH_KEY),
      ]);
      backgroundedAt = null;
      update({ enabled: false, locked: false });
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
      if (!PIN_RE.test(pin)) {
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
        return false;
      }
      backgroundedAt = null;
      update({ locked: false });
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
          update({ locked: false });
        }
        return ok;
      } finally {
        authenticatingBiometric = false;
      }
    },
  };
}
