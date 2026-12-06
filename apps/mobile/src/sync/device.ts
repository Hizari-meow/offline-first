import { uuidv7 } from "uuidv7";
import type { DbClient, SecureStoreAdapter } from "../db/types";

const SECURE_STORE_DEVICE_KEY = "expense_tracker_device_id";
const SYNC_STATE_DEVICE_KEY = "device_id";

/**
 * ADR-0004: SecureStore là nguồn chuẩn (authoritative source) của device_id.
 * Mỗi lần mở app luôn đọc từ SecureStore (sinh UUIDv7 nếu chưa có) rồi ghi đè lại
 * bản sao vào bảng sync_state của SQLite để giữ đồng bộ.
 */
export async function initDeviceId(db: DbClient, secureStore: SecureStoreAdapter): Promise<string> {
  let deviceId = await secureStore.getItemAsync(SECURE_STORE_DEVICE_KEY);
  if (!deviceId) {
    deviceId = uuidv7();
    await secureStore.setItemAsync(SECURE_STORE_DEVICE_KEY, deviceId);
  }

  await db.runAsync(
    `INSERT INTO sync_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    SYNC_STATE_DEVICE_KEY,
    deviceId,
  );

  return deviceId;
}
