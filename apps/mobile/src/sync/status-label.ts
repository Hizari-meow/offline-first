import type { SyncStatus } from "./engine";

export interface SyncStatusLabelInput {
  syncUserEmail: string | null;
  syncStatus: SyncStatus;
  pending: number;
  sending: number;
  failed: number;
}

/**
 * Chuẩn hóa nhãn trạng thái đồng bộ rõ ràng cho người dùng cuối.
 */
export function describeSyncStatus({
  syncUserEmail,
  syncStatus,
  pending,
  sending,
  failed,
}: SyncStatusLabelInput): string {
  if (!syncUserEmail) {
    return pending > 0
      ? `Chưa đăng nhập · lưu cục bộ (${pending} op)`
      : "Chưa đăng nhập (chỉ lưu cục bộ)";
  }
  if (syncStatus === "paused_clock_drift") {
    return "Tạm dừng do lệch giờ";
  }
  if (syncStatus === "auth_required") {
    return "Cần đăng nhập";
  }
  if (syncStatus === "error" || failed > 0) {
    return failed > 0 ? `Lỗi đồng bộ (${failed} op lỗi)` : "Lỗi đồng bộ";
  }
  if (syncStatus === "syncing" || sending > 0) {
    return "Đang đồng bộ...";
  }
  if (pending > 0) {
    return syncStatus === "offline"
      ? `Ngoại tuyến · Đang chờ ${pending} op`
      : `Đang chờ ${pending} op`;
  }
  if (syncStatus === "offline") {
    return "Ngoại tuyến";
  }
  return "Đã đồng bộ";
}
