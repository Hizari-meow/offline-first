# Giao thức Đồng bộ (Sync Protocol) & Bảo vệ Phỏng vấn

## 1. Kiến trúc đồng bộ Hai pha (Push -> Pull)

```mermaid
sequenceDiagram
  autonumber
  participant UI as Mobile UI (mutate)
  participant DB as SQLite + Outbox
  participant Eng as SyncEngine
  participant API as NestJS /sync
  participant PG as PostgreSQL

  UI->>DB: Transaction: ghi bảng chính + outbox(pending) + hlc
  Note over Engine,DB: Coalescing: 1 dòng pending/entity_id giữ nguyên created_at đầu tiên
  Eng->>DB: takePendingOps (wallet -> category -> budget -> transaction)
  Eng->>API: POST /sync/push { deviceId, ops }
  API->>PG: BEGIN TX -> SELECT last_version FROM user_sync_counters WHERE user_id=$1 FOR UPDATE
  loop Từng op đã sắp theo thứ tự entity
    API->>PG: Kiểm tra processed_ops(user_id, op_id) -> trả kết quả cũ nếu trùng
    API->>PG: assertClocksSane(+24h) + kiểm tra tham chiếu thuộc user
    API->>PG: mergeRecord(local, incoming) + xử lý trùng live budget (category_id, period)
    API->>PG: Tăng version += 1 -> upsert bản ghi + lưu processed_ops
  end
  API-->>Eng: 200 { results: [applied | rejected] }
  Eng->>DB: Xóa op applied; đánh dấu failed nếu rejected
  loop while hasMore
    Eng->>API: GET /sync/pull?since=cursor&limit=100
    API-->>Eng: { changes, nextCursor, hasMore }
    Eng->>DB: applyPullBatch: kiểm tra HLC > +24h -> mergeRecord -> update cursor & hlc
    Eng-->>UI: emitDbChanges() tự làm mới màn hình
  end
```

---

## 2. Cơ chế Cốt lõi

### 2.1. Hybrid Logical Clock (HLC) & Per-field LWW

- Định dạng chuỗi cố định độ rộng để so sánh từ điển trực tiếp: `<wallMs:15 chữ số>-<counter:4 hex>-<nodeId>` (ví dụ `001765000000000-000a-0195...`).
- Mỗi bản ghi lưu `field_clock: Record<fieldName, Hlc>`. Khi `mutate()` chỉ sửa `note`, **chỉ `field_clock.note` tăng**, các trường khác giữ HLC cũ.
- Khi `mergeRecord(entity, local, incoming)` chạy (trên cả server lẫn client), từng trường thắng theo HLC lớn hơn (`compareHlc`), trong khi metadata hội tụ giao hoán:
  - `created_at = min(local, incoming)`
  - `updated_at = max(local, incoming)`
  - `deleted_at = min_non_null(local, incoming)` — đảm bảo **delete-wins**: một bản ghi đã bị xóa mềm không bao giờ hồi sinh bởi sửa đổi chậm hơn hoặc đồng thời.

### 2.2. Outbox Coalescing & Thứ tự thực thi (`ADR-0004`)

- Trong `mutateBatch()`, nếu cùng `(entity, entity_id)` đã có sẵn một dòng `status = 'pending'` trong `outbox`, hệ thống cập nhật payload và cấp `op_id` mới nhưng **giữ nguyên `created_at` ban đầu** (tránh tạo rác hàng chục op trung gian). Dòng đang `status = 'sending'` tuyệt đối không bị sửa để tránh mất delta nếu request đang bay trên mạng.
- Khi lấy hàng chờ (`takePendingOps`), câu truy vấn sắp xếp **`wallet -> category -> budget -> transaction`**, bảo đảm ví và danh mục cha (kể cả seed UUID v5 theo `ADR-0010`) luôn lên server trước các giao dịch tham chiếu tới chúng.

### 2.3. Chống lệch đồng hồ 2 chiều (`ADR-0008`)

- **Chiều Push (Server chặn giờ tương lai):** `assertClocksSane()` từ chối riêng op có bất kỳ `field_clock` nào vượt quá `serverNow + 24h` (`CLOCK_TOO_FAR_AHEAD`), trong khi các op hợp lệ cùng lô vẫn được áp dụng (`partial rejection`). Client chuyển op lỗi sang trạng thái `failed` để người dùng có thể bấm **Thử lại với giờ hiện tại** hoặc **Loại bỏ**.
- **Chiều Pull (Client chặn khi máy bị chậm >24h):** Nếu thiết bị chỉnh sai lùi giờ >24h, `tryReceiveRecordClocks()` ném cảnh báo lệch giờ. `applyPullBatch()` bỏ qua bản ghi lệch đó, bật cờ bền `clock_drift_active = '1'`, ghi `skipped_from_version = min(...)` và **TẠM DỪNG PUSH** (giữ nguyên `outbox`, lý do: nếu vẫn cho push bằng đồng hồ cũ, dữ liệu mới sẽ thua LWW âm thầm trên server). Khi đồng hồ máy trở lại bình thường, `reconcileClockDriftState()` tự gỡ cờ, lùi `cursor` về `skipped_from_version - 1` để kéo bù toàn bộ bản ghi từng bỏ qua, rồi mới tiếp tục push `outbox`.

### 2.4. Hai lỗi thực tế được Chaos/Fuzz Testing phát hiện

Fuzzer chạy trên 3 thiết bị SQLite với lỗi mạng sau commit và sai giờ ±18h đã lộ ra 2 edge case của partial unique index `budgets_unique_live ON budgets(category_id, period) WHERE deleted_at IS NULL`:

1. **Bịa `updated_at` cục bộ (`FUZZ_SEED=201293`):** Khi `applyPullBatch` tạm ẩn ngân sách thua cục bộ bằng timestamp `conflictIso` suy từ bản ghi chưa đồng bộ, sau đó bản ghi đó lại thua một ngân sách thứ 3 trên server ở mốc sớm hơn, hàm `pickMaxIso` trên `updated_at` khiến thiết bị giữ mãi `updated_at` lệch server (đồng thời lộ lỗ hổng `cursor` nâng quá mốc khi push ack).
2. **Kẹt bản ghi tạm ẩn (`FUZZ_SEED=185403`):** Một ngân sách hợp lệ trên server bị `applyPullBatch` ẩn tạm cục bộ vì đụng bản ghi offline chưa đẩy, rồi bản ghi offline đó bị xóa mềm trước khi đẩy -> ngân sách trên server không bao giờ được kéo lại và biến mất cục bộ vĩnh viễn.

- **Giải pháp sạch (`ADR-0013`, không dùng sentinel năm 9999):** Gỡ bỏ partial unique index `budgets_unique_live` ở cả SQLite (`SCHEMA_V2`) và PostgreSQL (`20261207000000_drop_budgets_unique_live`), giữ nguyên mọi bản ghi đồng bộ thô trong DB, và thực hiện deduplicate tất định lúc đọc qua `resolveEffectiveLiveBudgets` (`packages/sync-core/src/budgets.ts`, chọn bản ghi có `id` nhỏ nhất theo từ điển). Khi xóa ngân sách trên UI, `deleteBudget` xóa mềm toàn bộ bản ghi trùng live của `(category_id, period)`. Hai seed `201293` & `185403` được khóa làm hồi quy cố định trong `sync-chaos-fuzz.test.ts`.

---

## 3. Hỏi đáp Phỏng vấn (Interview Defense Notes)

- **1. Vì sao tự thiết kế HLC + Per-field LWW thay vì dùng thẳng thư viện CRDT (Yjs/Automerge)?**
  - Dữ liệu tài chính là bảng quan hệ (SQLite/PostgreSQL) với truy vấn tổng hợp (`SUM`, `GROUP BY`, `budgets`), không phải văn bản cộng tác tự do. CRDT đồ thị lịch sử tốn dung lượng log và khó ràng buộc khóa ngoại/số nguyên; Per-field LWW trên từng dòng bảng SQL cho chi phí lưu trữ O(số trường), truy vấn SQL native tốc độ cao và logic hội tụ gọn trong <100 dòng thuần TypeScript.
- **2. Vì sao không dùng cột `BIGSERIAL` / `updated_at` làm `cursor` cho `/sync/pull` mà phải khóa `user_sync_counters FOR UPDATE`?**
  - `updated_at` trên đa thiết bị không tăng đơn điệu theo thứ tự commit của server; còn `BIGSERIAL` cấp phát số trước khi commit transaction: Transaction A lấy version 10 nhưng commit sau Transaction B (version 11). Thiết bị pull với `since = 9` thấy 11, đặt `cursor = 11`, và **bỏ lỡ vĩnh viễn** version 10 vừa commit sau đó. Khóa hàng `FOR UPDATE` theo từng `user_id` chỉ tuần tự hóa giao dịch của **cùng một người dùng** (user khác không bị chặn) và bảo đảm `server_version` tuần tự không có lỗ trống.
- **3. Xử lý sao nếu mạng đứt ngay sau khi `/sync/push` commit trên server nhưng client chưa nhận được HTTP 200?**
  - Server lưu `(user_id, op_id) -> result JSON` vào bảng `processed_ops` trong **cùng transaction DB**. Client retry gửi lại chính `op_id` đó sẽ nhận lại đúng kết quả cũ mà không áp dụng lại và không tăng `server_version` lần hai.
- **4. Tại sao `ADR-0012` chọn strict refresh rotation (không ân hạn) và làm thế nào không mất dữ liệu user?**
  - Server chỉ băm SHA-256 refresh token nên không thể phát lại token thô cũ mà không giảm an toàn hay tăng trạng thái Redis. Nếu rớt mạng hoặc OS kill đúng 50ms phản hồi `/auth/refresh` (kể cả đã ghi `RT2` trước `AT2`), client chỉ xóa phiên JWT, **giữ nguyên toàn bộ SQLite và `outbox`**, đặt trạng thái `"cần đăng nhập"` (`auth_required`). User đăng nhập lại đúng `owner_user_id` sẽ tự động bỏ qua hộp thoại xung đột và đẩy toàn bộ `outbox` đang chờ lên server.
- **5. Khi 2 thiết bị sửa đồng thời tạo chu trình danh mục `A <-> B` hoặc cây 3 cấp, sao không sửa ngay trong DB lúc pull?**
  - Pull chạy phân trang: nếu con `C` về ở trang 1 còn cha `P` về ở trang 2, bước sửa ghi đè ở trang 1 sẽ cắt nhầm `C.parent_id = null` vĩnh viễn; chưa kể ghi đè không tăng `field_clock` sẽ gây lệch vĩnh viễn với server. Vì vậy ta giữ nguyên dữ liệu thô hội tụ và chạy hàm thuần tất định `resolveEffectiveCategoryParents` (bất biến hoán vị, lũy đẳng) ở tầng đọc.
