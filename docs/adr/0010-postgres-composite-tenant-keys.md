# ADR-0010: Dùng khóa chính và khóa ngoại tổ hợp `(user_id, id)` trên PostgreSQL

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect, Backend Engineer & Project Owner (duyệt 2026-12-06)

## Bối cảnh

Theo `ADR-0006` (đã duyệt), mọi thiết bị dùng **UUID v5 tất định** cố định cho ví mặc định (`"default:wallet:cash"`) và 7 danh mục mặc định (`"default:category:food"`, ...) trước khi đăng nhập. Đồng thời theo `ADR-0004` (đã duyệt), `device_id` gắn bền theo phần cứng trong `SecureStore` và được giữ lại sau khi đăng xuất để đổi tài khoản trên cùng thiết bị.

Nếu DDL PostgreSQL trong tài liệu thiết kế ban đầu đặt `id uuid PRIMARY KEY` đơn cột trên `wallets`, `categories`, `transactions`, `budgets`, `devices`, thì:

1. Khi User A đồng bộ xong các bản ghi seed mặc định UUID v5, sau đó User B đăng ký/đăng nhập và chạy `push`, câu lệnh `INSERT` với cùng `id` sẽ **đụng khóa chính toàn hệ thống** (hoặc tệ hơn nếu `ON CONFLICT(id)` ghi đè nhầm dữ liệu sang User B!).
2. Khóa ngoại đơn cột `transactions.wallet_id REFERENCES wallets(id)` không tự ngăn được lỗi lập trình viên quên lọc `user_id` khi kiểm tra sở hữu tham chiếu (IDOR).

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Đổi client sang sinh UUID v7 riêng cho seed sau khi đăng nhập:**
   - _Nhược điểm:_ Phá vỡ `ADR-0006` (sẽ lại nhân đôi seed mặc định giữa các thiết bị của cùng 1 user trước lúc sync lần đầu). **Loại.**
2. **Lựa chọn B — Dùng khóa chính tổ hợp `PRIMARY KEY (user_id, id)` và khóa ngoại tổ hợp `(user_id, <ref_id>)` ở PostgreSQL (Khuyến nghị):**
   - _Ưu điểm:_
     - Mỗi `user_id` có không gian UUID hoàn toàn độc lập: User A và User B đều dùng chung bộ UUID v5 seed mặc định (hoặc thậm chí cùng `device_id` phần cứng khi đổi máy/đổi tài khoản) mà **không bao giờ đụng khóa chính hay rò dữ liệu chéo**.
     - Khóa ngoại tổ hợp `FOREIGN KEY (user_id, wallet_id) REFERENCES wallets(user_id, id)` ép buộc **ngay ở tầng engine PostgreSQL** rằng giao dịch của User B không thể trỏ vào ví của User A (tuyến phòng thủ thứ 2 chống IDOR bên cạnh kiểm tra ứng dụng).
     - Không thay đổi bất kỳ cột hay hợp đồng JSON nào gửi về client (`SyncRecord.id` vẫn là `id`, `user_id` vẫn bị loại bỏ trong `pull`).
   - _Nhược điểm:_ `Prisma` schema sử dụng `@@id([userId, id])` thay vì `@id` đơn.

## Quyết định (Đề xuất)

Áp dụng **Lựa chọn B** trong toàn bộ DDL PostgreSQL & `schema.prisma` từ Giai đoạn 3:

- `devices`: `PRIMARY KEY (user_id, id)`
- `wallets`: `PRIMARY KEY (user_id, id)`
- `categories`: `PRIMARY KEY (user_id, id)`
- `transactions`: `PRIMARY KEY (user_id, id)` kèm composite FK `(user_id, wallet_id)` -> `wallets(user_id, id)`, `(user_id, to_wallet_id)` -> `wallets(user_id, id)`, `(user_id, category_id)` -> `categories(user_id, id)`
- `budgets`: `PRIMARY KEY (user_id, id)` kèm composite FK `(user_id, category_id)` -> `categories(user_id, id)`
- `processed_ops`: giữ `PRIMARY KEY (user_id, op_id)` (đã là composite sẵn trong thiết kế gốc).

## Đánh đổi

- Mọi truy vấn upsert/find theo thực thể ở `EntityRepo` đều phải truyền đủ cặp `(user_id, id)` — đây chính xác là kỷ luật chống IDOR bắt buộc của hệ thống.

## Bảo đảm thứ tự seed mặc định UUID v5 trước giao dịch (`outbox` & Adopt)

Vì PostgreSQL dùng khóa ngoại tổ hợp `(user_id, wallet_id) REFERENCES wallets(user_id, id)` và `(user_id, category_id) REFERENCES categories(user_id, id)`, toàn bộ ví/danh mục seed UUID v5 mà giao dịch người dùng trỏ vào **bắt buộc phải được đẩy lên server trước (hoặc trong cùng transaction `push` theo thứ tự ưu tiên)**. Hệ thống bảo đảm bất biến này qua 4 lớp:

1. `seedDefaults()` (`apps/mobile/src/db/seed.ts`) chạy qua `mutateBatch(...)` nên **8 bản ghi seed mặc định** (1 ví `Tiền mặt` + 7 danh mục) đều được ghi vào bảng `outbox` ngay khi khởi tạo app offline.
2. Khi chạy `Adopt` hoặc `Merge` sau lúc đăng ký/đăng nhập (`ADR-0006`), hàm `ensureUnpushedRecordsInOutbox()` kiểm tra và bổ sung vào `outbox` bất kỳ bản ghi seed/local nào có `server_version IS NULL` mà chưa có dòng chờ đẩy trong `outbox`.
3. `sqliteStore.takePendingOps(limit)` sắp xếp theo thứ tự thực thể `wallet -> category -> budget -> transaction` rồi mới tới `created_at ASC`.
4. Phía server `SyncService.push()` cũng sắp xếp lại từng lô theo `wallet -> category -> budget -> transaction` trước khi chạy kiểm tra tham chiếu & upsert vào Postgres.
