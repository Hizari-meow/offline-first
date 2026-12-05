# ADR-0004: Chốt Schema SQLite phía client (cột HLC theo trường, chuẩn hóa kiểu và Outbox an toàn khóa ngoại)

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-05
- **Người quyết định:** Tech Lead / Architect, Mobile Engineer & Project Owner

## Bối cảnh

Trước khi bước vào Giai đoạn 1 (Local-only app có `mutate()` ghi sẵn outbox) và Giai đoạn 2 (`sync-core`), cần chốt hợp đồng lưu trữ SQLite phía client sao cho:

1. Giai đoạn 1 ghi được dữ liệu local + outbox mà chưa cần toàn bộ thuật toán merge của Giai đoạn 2.
2. Khi bật sync ở Giai đoạn 4, mọi bản ghi nằm sẵn trong SQLite và `outbox` đều hợp lệ với `sync-core` Zod schema và Postgres DDL mà không phải viết lại dữ liệu.
3. Khắc phục các rủi ro tiềm ẩn đã nhận diện ở đoạn code mẫu trong `docs/system-design.md` (kiểu boolean `0/1` của SQLite, thiếu trường mặc định khi tạo mới, và coalescing làm đảo thứ tự khóa ngoại trong outbox).

## Quyết định

### 1. Migration có phiên bản

- Dùng `PRAGMA user_version` để theo dõi phiên bản schema.
- Mỗi bước migration chạy trong `withExclusiveTransactionAsync`, sau đó cập nhật `PRAGMA user_version`.

### 2. Bảng nghiệp vụ và cột đồng bộ (`wallets`, `categories`, `transactions`, `budgets`)

- Tất cả 4 bảng dùng khóa chính `id TEXT PRIMARY KEY` sinh ở client bằng **UUID v7**.
- Tất cả 4 bảng bắt buộc có đủ 5 cột metadata đồng bộ:
  - `field_clock TEXT NOT NULL DEFAULT '{}'` — JSON map `<fieldName>: <HlcString>` cho **từng trường** nằm trong `MERGEABLE_FIELDS[entity]`.
  - `created_at TEXT NOT NULL` (ISO-8601 UTC).
  - `updated_at TEXT NOT NULL` (ISO-8601 UTC).
  - `deleted_at TEXT` (ISO-8601 UTC hoặc `NULL`, phục vụ soft delete / tombstone).
  - `server_version INTEGER` (`NULL` khi chưa từng sync, cập nhật khi pull từ server).
- **Không đặt `FOREIGN KEY` cứng** trong SQLite giữa 4 bảng nghiệp vụ vì khi `pull` phân trang theo `server_version`, bản ghi `transaction` có thể đến trước `wallet` hoặc `category`; toàn vẹn tham chiếu do tầng domain + server bảo đảm. Tuy nhiên, giữ đầy đủ `CHECK` cục bộ (`amount_minor > 0`, `limit_minor > 0`, `type`, ràng buộc `transfer_shape`) và các partial index `WHERE deleted_at IS NULL`.

### 3. Quy tắc chuẩn hóa dữ liệu giữa SQLite ↔ `SyncRecord` ↔ `outbox.payload`

- **Kiểu boolean:** SQLite lưu `wallets.archived` là `INTEGER (0 | 1)`, nhưng khi đọc lên `SyncRecord` và tuần tự hóa vào `outbox.payload` phải chuyển tường minh sang `boolean` (`false | true`) để khớp Zod schema ở `sync-core`.
- **Khởi tạo đủ trường & `field_clock` khi tạo mới:** Khi `mutate()` tạo bản ghi mới, **toàn bộ** trường thuộc `MERGEABLE_FIELDS[entity]` (bao gồm giá trị mặc định như `archived: false`, `opening_balance_minor: 0`, hoặc `null` cho trường tùy chọn) phải được ghi vào bản ghi và đóng dấu `field_clock[field] = ts`. Nhờ vậy `outbox.payload` luôn là trạng thái đầy đủ, không thiếu field khi đẩy lên server.
- **Lộ trình Giai đoạn 1 → Giai đoạn 2:** Ở Giai đoạn 1, `mutate()` nhận chuỗi timestamp từ một `ClockPort` tương thích định dạng HLC (`<15-digit-wall>-<4-hex-counter>-<nodeId>`); sang Giai đoạn 2, `HybridLogicalClock` trong `sync-core` sẽ thay thế triển khai bộ đếm này mà không cần đổi schema SQLite.

### 4. Bảng `outbox` và quy tắc Coalescing giữ thứ tự phụ thuộc

- Bảng `outbox`:
  - `op_id TEXT PRIMARY KEY` (UUID v7, là khóa idempotency gửi lên server).
  - `entity TEXT NOT NULL CHECK (entity IN ('wallet','category','budget','transaction'))`
  - `entity_id TEXT NOT NULL`
  - `payload TEXT NOT NULL` (JSON đầy đủ của `SyncRecord`)
  - `created_at INTEGER NOT NULL` (epoch ms để sắp xếp FIFO trong lô)
  - `attempts INTEGER NOT NULL DEFAULT 0`
  - `status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','failed'))`
  - `last_error TEXT`
- **Sửa lỗi coalescing làm đảo thứ tự khóa ngoại:** Khi người dùng sửa tiếp một bản ghi đã có dòng `status = 'pending'` trong `outbox`, hệ thống cập nhật `op_id` mới và `payload` mới nhưng **giữ nguyên `created_at` gốc** (hoặc `UPDATE` tại chỗ dòng `pending` đó thay vì xóa đi chèn lại với `Date.now()` mới). Nhờ vậy, nếu người dùng tạo Ví W (`T1`), tạo Giao dịch TX (`T2`), rồi đổi tên Ví W (`T3`), op của Ví W vẫn giữ `created_at = T1 < T2` và được đẩy trước TX.
- Ngoài ra, khi `takePendingOps(limit)` lấy lô gửi lên server, câu truy vấn sắp xếp theo thứ tự phụ thuộc thực thể (`CASE entity WHEN 'wallet' THEN 1 WHEN 'category' THEN 2 WHEN 'budget' THEN 3 ELSE 4 END, created_at ASC`) để giảm tối đa lỗi tham chiếu khi lô đầu tiên chứa nhiều loại bản ghi.

### 5. Bảng `sync_state` và cô lập tài khoản trên cùng thiết bị

- Bảng `sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)` lưu `'cursor'`, `'hlc'`, và `'owner_user_id'` (khi người dùng đã đăng nhập).
- Khi chuyển tài khoản (User A đăng xuất, User B đăng nhập trên cùng thiết bị), kiểm tra `owner_user_id` trong `sync_state` để tránh rò rỉ hoặc đẩy nhầm dữ liệu local của User A sang User B (chi tiết xử lý triển khai ở Giai đoạn 3–4).

## Đánh đổi

- Việc map tường minh `INTEGER (0/1) ↔ boolean` và ghi đầy đủ mọi trường vào `field_clock` lúc tạo mới làm hàm `records.ts` / `mutate.ts` dài hơn vài dòng so với code mẫu ban đầu, nhưng loại bỏ hoàn toàn lỗi mismatch schema giữa SQLite và PostgreSQL/Zod và tránh lỗi khóa ngoại khi coalesce outbox.
