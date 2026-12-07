import { createMemorySecureStore } from "./helpers/in-memory-sqlite";
import {
  createAppLockController,
  DEFAULT_LOCK_TIMEOUT_MS,
  LOCK_ENABLED_KEY,
  LOCK_PIN_HASH_KEY,
  LOCK_PIN_SALT_KEY,
  sha256Hex,
  type BiometricAdapter,
} from "../src/security/app-lock";

describe("Biometric & PIN App Lock controller", () => {
  it("computes standard SHA-256 hex digest", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("boots unlocked when disabled, and boots locked on cold start when previously enabled", async () => {
    const store = createMemorySecureStore();
    const bio: BiometricAdapter = {
      isAvailable: async () => false,
      authenticate: async () => false,
    };

    const lockA = createAppLockController({ secureStore: store, biometrics: bio });
    const s1 = await lockA.init();
    expect(s1.initialized).toBe(true);
    expect(s1.enabled).toBe(false);
    expect(s1.locked).toBe(false);
    expect(s1.timeoutMs).toBe(DEFAULT_LOCK_TIMEOUT_MS);

    await lockA.enable("2468", 60_000);
    expect(lockA.getState().enabled).toBe(true);
    expect(lockA.getState().locked).toBe(false);

    // Đảm bảo SecureStore không lưu plaintext PIN
    expect(await store.getItemAsync(LOCK_ENABLED_KEY)).toBe("1");
    const hash = await store.getItemAsync(LOCK_PIN_HASH_KEY);
    const salt = await store.getItemAsync(LOCK_PIN_SALT_KEY);
    expect(hash).toBeTruthy();
    expect(salt).toBeTruthy();
    expect(hash).not.toContain("2468");

    // Cold boot lần sau với cùng SecureStore -> tự khóa ngay khi mở app
    const lockB = createAppLockController({ secureStore: store, biometrics: bio });
    const s2 = await lockB.init();
    expect(s2.enabled).toBe(true);
    expect(s2.locked).toBe(true);
    expect(s2.timeoutMs).toBe(60_000);
  });

  it("validates PIN format, rejects wrong PIN, unlocks with right PIN, and supports disable", async () => {
    const store = createMemorySecureStore();
    const lock = createAppLockController({
      secureStore: store,
      biometrics: { isAvailable: async () => false, authenticate: async () => false },
    });
    await lock.init();

    await expect(lock.enable("12a4")).rejects.toThrow(/4 đến 8 chữ số/);
    await expect(lock.enable("123")).rejects.toThrow(/4 đến 8 chữ số/);

    await lock.enable("1234");
    lock.lockNow();
    expect(lock.getState().locked).toBe(true);

    expect(await lock.unlockWithPin("9999")).toBe(false);
    expect(lock.getState().locked).toBe(true);

    expect(await lock.unlockWithPin("1234")).toBe(true);
    expect(lock.getState().locked).toBe(false);

    await lock.disable();
    expect(lock.getState().enabled).toBe(false);
    expect(lock.getState().locked).toBe(false);
  });

  it("handles biometric unlock and ignores transient 'inactive' state", async () => {
    let bioShouldSucceed = false;
    const store = createMemorySecureStore();
    const lock = createAppLockController({
      secureStore: store,
      biometrics: {
        isAvailable: async () => true,
        authenticate: async () => bioShouldSucceed,
      },
    });
    await lock.init();
    await lock.enable("5678", 0);
    expect(lock.getState().biometricAvailable).toBe(true);

    // "inactive" (notification shade / biometric prompt) không tự khóa
    lock.onAppStateChange("inactive");
    lock.onAppStateChange("active");
    expect(lock.getState().locked).toBe(false);

    lock.lockNow();
    expect(lock.getState().locked).toBe(true);

    expect(await lock.unlockWithBiometrics()).toBe(false);
    expect(lock.getState().locked).toBe(true);

    bioShouldSucceed = true;
    expect(await lock.unlockWithBiometrics()).toBe(true);
    expect(lock.getState().locked).toBe(false);
  });

  it("enforces configurable background auto-lock timeout boundaries accurately", async () => {
    let fakeNow = 1_000_000;
    const store = createMemorySecureStore();
    const lock = createAppLockController({
      secureStore: store,
      biometrics: { isAvailable: async () => false, authenticate: async () => false },
      now: () => fakeNow,
    });
    await lock.init();
    await lock.enable("1234", 30_000);

    // 29,999ms ở background (< 30,000ms) -> quay lại active vẫn mở khóa
    lock.onAppStateChange("background");
    fakeNow += 29_999;
    lock.onAppStateChange("active");
    expect(lock.getState().locked).toBe(false);

    // Đúng 30,000ms ở background -> quay lại active bị khóa
    lock.onAppStateChange("background");
    fakeNow += 30_000;
    lock.onAppStateChange("active");
    expect(lock.getState().locked).toBe(true);

    // Mở khóa rồi đổi timeout về 0ms -> khóa ngay tức thì khi vừa xuống background
    expect(await lock.unlockWithPin("1234")).toBe(true);
    await lock.setTimeoutMs(0);
    lock.onAppStateChange("background");
    lock.onAppStateChange("active");
    expect(lock.getState().locked).toBe(true);
  });
});
