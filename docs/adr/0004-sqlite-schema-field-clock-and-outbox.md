# ADR-0004: Chốt Schema SQLite phía client (HLC theo trường, `deviceId`, và Outbox an toàn khi `sending`)

- **Trạng thái:** Proposed (chờ Project Owner duyệt trước khi bước vào Giai đoạn 1)
- **Ngày:** 2026-12-05 (cập nhật 2026-12-06)
- **Người quyết định:** Tech Lead / Architect, Mobile Engineer (đề xuất) & Project Owner (duyệt)

## Bối cảnh

Trước khi bước vào Giai đoạn 1 (Local-only app có `mutate()` ghi sẵn outbox) và Giai đoạn 2 (`sync-core`), cần chốt hợp đồng lưu trữ SQLite phía client sao cho:

1. Giai đoạn 1 ghi được dữ liệu local + outbox mà chưa cần toàn bộ thuật toán merge của Giai đoạn 2.
2. Khi bật sync ở Giai đoạn 4, mọi bản ghi nằm sẵn trong SQLite và `outbox` đều hợp lệ với `sync-core` Zod schema và Postgres DDL mà không phải migrate dữ liệu ngược.
3. Khắc phục các rủi ro đã nhận diện trong code mẫu của `docs/system-design.md` (kiểu boolean `0/1`, thiếu trường mặc định khi tạo mới, coalescing đảo thứ tự khóa ngoại, `nodeId` giả trước khi sync, và ghi đè op đang `sending`).

## Quyết định đề xuất

### 1. Migration có phiên bản

- Dùng `PRAGMA user_version` để theo dõi phiên bản schema.
- Mỗi bước migration chạy trong `withExclusiveTransactionAsync`, sau đó cập nhật `PRAGMA user_version`.

### 2. Sinh và lưu bền `deviceId` ngay từ Giai đoạn 1

- Ngay lần khởi động đầu tiên ở Giai đoạn 1 (kể cả khi chưa có tài khoản đăng nhập), app kiểm tra và sinh **`deviceId` bằng UUID v7** nếu chưa tồn tại.
- Lưu bền `deviceId` trong **`expo-secure-store`** (theo Quy tắc bất biến #13/thiết kế B6) và đồng bộ bản sao vào `sync_state` (key `'device_id'`) để tầng dữ liệu/test Node đọc được nhất quán.
- `deviceId` này được dùng trực tiếp làm **`nodeId` thật của HLC** ngay từ giao dịch local đầu tiên (tuyệt đối không dùng chuỗi tạm như `"local"`, tránh hai máy tạo cùng HLC giả hoặc phải viết lại `field_clock` khi đăng nhập).

### 3. Bảng nghiệp vụ và cột đồng bộ (`wallets`, `categories`, `transactions`, `budgets`)

- Tất cả 4 bảng dùng khóa chính `id TEXT PRIMARY KEY` sinh ở client bằng **UUID v7**.
- Tất cả 4 bảng bắt buộc có đủ 5 cột metadata đồng bộ:
  - `field_clock TEXT NOT NULL DEFAULT '{}'` — JSON map `<fieldName>: <HlcString>` cho **từng trường** nằm trong `MERGEABLE_FIELDS[entity]`.
  - `created_at TEXT NOT NULL` (ISO-8601 UTC).
  - `updated_at TEXT NOT NULL` (ISO-8601 UTC).
  - `deleted_at TEXT` (ISO-8601 UTC hoặc `NULL`, phục vụ soft delete / tombstone).
  - `server_version INTEGER` (`NULL` khi chưa từng sync, cập nhật khi pull từ server).
- **Không đặt `FOREIGN KEY` cứng** trong SQLite giữa 4 bảng nghiệp vụ vì khi `pull` phân trang theo `server_version`, `transaction` có thể đến trước `wallet` hoặc `category`; toàn vẹn tham chiếu do tầng domain + server bảo đảm. Vẫn giữ `CHECK` cục bộ (`amount_minor > 0`, `limit_minor > 0`, `type`, ràng buộc `transfer_shape`) và các partial index `WHERE deleted_at IS NULL`.

### 4. Quy tắc chuẩn hóa dữ liệu giữa SQLite ↔ `SyncRecord` ↔ `outbox.payload`

- **Kiểu boolean:** SQLite lưu `wallets.archived` là `INTEGER (0 | 1)`, nhưng khi đọc lên `SyncRecord` và tuần tự hóa vào `outbox.payload` phải chuyển tường minh sang `boolean` (`false | true`) để khớp Zod schema ở `sync-core`.
- **Khởi tạo đủ trường & `field_clock` khi tạo mới:** Khi `mutate()` tạo bản ghi mới, **toàn bộ** trường thuộc `MERGEABLE_FIELDS[entity]` (kể cả giá trị mặc định như `archived: false`, `opening_balance_minor: 0`, hoặc `null` cho trường tùy chọn) phải được ghi vào bản ghi và đóng dấu `field_clock[field] = ts`.
- **Cầu nối Giai đoạn 1 → Giai đoạn 2:** Giai đoạn 1 dùng `ClockPort` tối giản phát sinh chuỗi đúng định dạng `<15-digit-wall>-<4-hex-counter>-<deviceId>`; sang Giai đoạn 2, `HybridLogicalClock` trong `sync-core` thay thế bộ đếm này mà không cần đổi schema SQLite.

### 5. Bảng `outbox` và quy tắc Coalescing an toàn với `sending` & khóa ngoại

- Bảng `outbox`:
  - `op_id TEXT PRIMARY KEY` (UUID v7, là khóa idempotency gửi lên server).
  - `entity TEXT NOT NULL CHECK (entity IN ('wallet','category','budget','transaction'))`
  - `entity_id TEXT NOT NULL`
  - `payload TEXT NOT NULL` (JSON đầy đủ của `SyncRecord`)
  - `created_at INTEGER NOT NULL` (epoch ms để sắp xếp FIFO trong lô)
  - `attempts INTEGER NOT NULL DEFAULT 0`
  - `status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','failed'))`
  - `last_error TEXT`
- **Coalescing giữ thứ tự khóa ngoại cho dòng `'pending'`:** Khi người dùng sửa tiếp bản ghi đang có dòng `status = 'pending'` trong `outbox`, cập nhật `op_id` mới và `payload` mới nhưng **giữ nguyên `created_at` gốc** của dòng `'pending'` đó (không xóa rồi chèn `Date.now()` mới làm ví đứng sau giao dịch).
- **Bảo vệ dòng đang `'sending'`:**
  - `mutate()` **tuyệt đối không** cập nhật hay xóa dòng có `status = 'sending'` (vì request HTTP đang bay có thể thành công trên server và sau đó gọi `markApplied(opId)` để xóa đúng dòng `'sending'` đó — nếu ghi đè sẽ làm mất bản sửa mới nhất).
  - Nếu bản ghi hiện chỉ có dòng `'sending'` mà chưa có dòng `'pending'`, `mutate()` chèn một dòng `'pending'` mới nằm cạnh dòng `'sending'` (mỗi `(entity, entity_id)` có tối đa 1 `'sending'` + 1 `'pending'`).
  - Khi lỗi mạng hoặc khôi phục sau crash, `releaseSending()` (chạy trong 1 transaction) chuyển `'sending' -> 'pending'` và nếu cùng `(entity, entity_id)` lúc đó tồn tại cả 2 dòng `'pending'`, gộp thành 1 dòng duy nhất giữ **`created_at` nhỏ hơn** và **`op_id` + `payload` mới hơn**.
- Khi `takePendingOps(limit)` lấy lô gửi lên server, sắp xếp ưu tiên theo thứ tự phụ thuộc thực thể (`wallet -> category -> budget -> transaction`, rồi `created_at ASC`).

### 6. Bảng `sync_state`

- `sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)` lưu `'cursor'`, `'hlc'`, `'device_id'`, và `'owner_user_id'` (chính sách chuyển dữ liệu khi đăng nhập mô tả tại `docs/adr/0006-pre-login-local-data-policy.md`).

## Đánh đổi

- Logic `mutate()` và `releaseSending()` chặt chẽ hơn code mẫu một chút (xử lý 2 trạng thái `pending`/`sending` và giữ `created_at`), nhưng loại bỏ hoàn toàn hai lỗi kinh điển: mất cập nhật khi sửa trong lúc đang sync và lỗi FK khi coalesce ví sau giao dịch.
