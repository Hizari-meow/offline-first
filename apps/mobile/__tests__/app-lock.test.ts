import { createMemorySecureStore } from "./helpers/in-memory-sqlite";
import {
  computePinLockoutMs,
  createAppLockController,
  DEFAULT_LOCK_TIMEOUT_MS,
  LOCK_ENABLED_KEY,
  LOCK_FAILED_ATTEMPTS_KEY,
  LOCK_LOCKED_UNTIL_MS_KEY,
  LOCK_PIN_HASH_KEY,
  LOCK_PIN_SALT_KEY,
  sha256Hex,
  type BiometricAdapter,
} from "../src/security/app-lock";
import {
  createPrivacyScreenController,
  PRIVACY_SCREEN_ENABLED_KEY,
} from "../src/security/privacy-screen";

describe("Biometric & PIN App Lock controller", () => {
  it("matches NIST FIPS 180-4 SHA-256 test vectors via @noble/hashes", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("boots unlocked when disabled, and boots locked on cold start when previously enabled (6+ digit PIN)", async () => {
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

    await lockA.enable("654321", 60_000);
    expect(lockA.getState().enabled).toBe(true);
    expect(lockA.getState().locked).toBe(false);

    // Đảm bảo SecureStore không lưu plaintext PIN
    expect(await store.getItemAsync(LOCK_ENABLED_KEY)).toBe("1");
    const hash = await store.getItemAsync(LOCK_PIN_HASH_KEY);
    const salt = await store.getItemAsync(LOCK_PIN_SALT_KEY);
    expect(hash).toBeTruthy();
    expect(salt).toBeTruthy();
    expect(hash).not.toContain("654321");

    // Cold boot lần sau với cùng SecureStore -> tự khóa ngay khi mở app
    const lockB = createAppLockController({ secureStore: store, biometrics: bio });
    const s2 = await lockB.init();
    expect(s2.enabled).toBe(true);
    expect(s2.locked).toBe(true);
    expect(s2.timeoutMs).toBe(60_000);
  });

  it("validates 4-12 digit PIN format, rejects wrong PIN, unlocks with 10-digit PIN, and supports disable", async () => {
    const store = createMemorySecureStore();
    const lock = createAppLockController({
      secureStore: store,
      biometrics: { isAvailable: async () => false, authenticate: async () => false },
    });
    await lock.init();

    await expect(lock.enable("12a4")).rejects.toThrow(/4 đến 12 chữ số/);
    await expect(lock.enable("123")).rejects.toThrow(/4 đến 12 chữ số/);
    await expect(lock.enable("1234567890123")).rejects.toThrow(/4 đến 12 chữ số/);

    await lock.enable("1234567890");
    lock.lockNow();
    expect(lock.getState().locked).toBe(true);

    expect(await lock.unlockWithPin("999999")).toBe(false);
    expect(lock.getState().locked).toBe(true);
    expect(lock.getState().failedAttempts).toBe(1);

    expect(await lock.unlockWithPin("1234567890")).toBe(true);
    expect(lock.getState().locked).toBe(false);
    expect(lock.getState().failedAttempts).toBe(0);

    await lock.disable();
    expect(lock.getState().enabled).toBe(false);
    expect(lock.getState().locked).toBe(false);
  });

  it("persists failed PIN attempts and enforces exponential cooldown across restarts", async () => {
    let fakeNow = 10_000_000;
    const store = createMemorySecureStore();
    const bio: BiometricAdapter = {
      isAvailable: async () => false,
      authenticate: async () => false,
    };

    expect(computePinLockoutMs(4)).toBe(0);
    expect(computePinLockoutMs(5)).toBe(30_000);
    expect(computePinLockoutMs(6)).toBe(60_000);

    const lockA = createAppLockController({
      secureStore: store,
      biometrics: bio,
      now: () => fakeNow,
    });
    await lockA.init();
    await lockA.enable("123456");
    lockA.lockNow();

    // 4 lần sai đầu: chưa khóa tạm
    for (let i = 1; i <= 4; i += 1) {
      expect(await lockA.unlockWithPin("000000")).toBe(false);
      expect(lockA.getState().failedAttempts).toBe(i);
      expect(lockA.getState().lockedUntilMs).toBeNull();
    }

    // Lần sai thứ 5 -> khóa tạm 30s
    expect(await lockA.unlockWithPin("000000")).toBe(false);
    expect(lockA.getState().failedAttempts).toBe(5);
    expect(lockA.getState().lockedUntilMs).toBe(fakeNow + 30_000);

    // Trong lúc đang bị khóa tạm, nhập ĐÚNG PIN vẫn bị từ chối
    expect(await lockA.unlockWithPin("123456")).toBe(false);
    expect(lockA.getState().locked).toBe(true);

    // Khởi động lại app giữa lúc đang cooldown -> giữ nguyên failedAttempts & lockedUntilMs bền từ SecureStore
    fakeNow += 10_000;
    const lockB = createAppLockController({
      secureStore: store,
      biometrics: bio,
      now: () => fakeNow,
    });
    const rebootState = await lockB.init();
    expect(rebootState.failedAttempts).toBe(5);
    expect(rebootState.lockedUntilMs).toBe(10_030_000);
    expect(await lockB.unlockWithPin("123456")).toBe(false);

    // Hết 30s, nhập sai lần 6 -> tăng cooldown lên 60s
    fakeNow += 20_000;
    expect(await lockB.unlockWithPin("999999")).toBe(false);
    expect(lockB.getState().failedAttempts).toBe(6);
    expect(lockB.getState().lockedUntilMs).toBe(fakeNow + 60_000);

    // Hết 60s -> nhập đúng PIN mở khóa và xóa sạch trạng thái sai trong SecureStore
    fakeNow += 60_000;
    expect(await lockB.unlockWithPin("123456")).toBe(true);
    expect(lockB.getState().locked).toBe(false);
    expect(lockB.getState().failedAttempts).toBe(0);
    expect(lockB.getState().lockedUntilMs).toBeNull();
    expect(await store.getItemAsync(LOCK_FAILED_ATTEMPTS_KEY)).toBeNull();
    expect(await store.getItemAsync(LOCK_LOCKED_UNTIL_MS_KEY)).toBeNull();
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
    await lock.enable("567890", 0);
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
    await lock.enable("123456", 30_000);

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
    expect(await lock.unlockWithPin("123456")).toBe(true);
    await lock.setTimeoutMs(0);
    lock.onAppStateChange("background");
    lock.onAppStateChange("active");
    expect(lock.getState().locked).toBe(true);
  });

  it("obscures content on iOS inactive/background and toggles Android screen capture guard", async () => {
    const store = createMemorySecureStore();
    const iosCapture = { setPreventScreenCapture: jest.fn(async () => {}) };
    const iosPrivacy = createPrivacyScreenController({
      secureStore: store,
      platformOs: "ios",
      screenCapture: iosCapture,
    });
    await iosPrivacy.init();
    expect(iosPrivacy.getState().enabled).toBe(false);

    // Khi tắt: chuyển inactive không che màn hình
    iosPrivacy.onAppStateChange("inactive");
    expect(iosPrivacy.getState().obscured).toBe(false);

    // Bật tùy chọn: inactive/background lập tức che, active mở lại
    await iosPrivacy.setEnabled(true);
    expect(await store.getItemAsync(PRIVACY_SCREEN_ENABLED_KEY)).toBe("1");
    iosPrivacy.onAppStateChange("inactive");
    expect(iosPrivacy.getState().obscured).toBe(true);
    iosPrivacy.onAppStateChange("active");
    expect(iosPrivacy.getState().obscured).toBe(false);

    // Trên Android: gọi adapter expo-screen-capture tương ứng và giữ nguyên qua restart
    const androidCapture = { setPreventScreenCapture: jest.fn(async () => {}) };
    const androidPrivacy = createPrivacyScreenController({
      secureStore: store,
      platformOs: "android",
      screenCapture: androidCapture,
    });
    await androidPrivacy.init();
    expect(androidPrivacy.getState().enabled).toBe(true);
    expect(androidCapture.setPreventScreenCapture).toHaveBeenCalledWith(true);

    await androidPrivacy.setEnabled(false);
    expect(androidCapture.setPreventScreenCapture).toHaveBeenLastCalledWith(false);
    expect(await store.getItemAsync(PRIVACY_SCREEN_ENABLED_KEY)).toBeNull();
  });
});
