import { describeSyncStatus } from "../src/sync/status-label";

describe("describeSyncStatus", () => {
  it("renders clear Vietnamese sync states covering all 7 lifecycle cases", () => {
    expect(
      describeSyncStatus({
        syncUserEmail: null,
        syncStatus: "idle",
        pending: 0,
        sending: 0,
        failed: 0,
      }),
    ).toBe("Chưa đăng nhập (chỉ lưu cục bộ)");

    expect(
      describeSyncStatus({
        syncUserEmail: "a@example.com",
        syncStatus: "idle",
        pending: 0,
        sending: 0,
        failed: 0,
      }),
    ).toBe("Đã đồng bộ");

    expect(
      describeSyncStatus({
        syncUserEmail: "a@example.com",
        syncStatus: "idle",
        pending: 3,
        sending: 0,
        failed: 0,
      }),
    ).toBe("Đang chờ 3 op");

    expect(
      describeSyncStatus({
        syncUserEmail: "a@example.com",
        syncStatus: "syncing",
        pending: 2,
        sending: 2,
        failed: 0,
      }),
    ).toBe("Đang đồng bộ...");

    expect(
      describeSyncStatus({
        syncUserEmail: "a@example.com",
        syncStatus: "error",
        pending: 0,
        sending: 0,
        failed: 1,
      }),
    ).toBe("Lỗi đồng bộ (1 op lỗi)");

    expect(
      describeSyncStatus({
        syncUserEmail: "a@example.com",
        syncStatus: "auth_required",
        pending: 2,
        sending: 0,
        failed: 0,
      }),
    ).toBe("Cần đăng nhập");

    expect(
      describeSyncStatus({
        syncUserEmail: "a@example.com",
        syncStatus: "paused_clock_drift",
        pending: 1,
        sending: 0,
        failed: 0,
      }),
    ).toBe("Tạm dừng do lệch giờ");

    expect(
      describeSyncStatus({
        syncUserEmail: "a@example.com",
        syncStatus: "offline",
        pending: 4,
        sending: 0,
        failed: 0,
      }),
    ).toBe("Ngoại tuyến · Đang chờ 4 op");
  });
});
