# ADR-0009: Không đặt Foreign Key cho `categories.parent_id` ở PostgreSQL

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect, Backend Engineer & Project Owner (duyệt 2026-12-06)

## Bối cảnh

`ADR-0004` đã ghi nhận rủi ro thứ tự khi `outbox` coalescing giữ `created_at` gốc và `takePendingOps` chia lô gửi lên server (tối đa 200 op/lô):

- Nếu danh mục con `C` được tạo trước (`T1`), danh mục cha `P` được tạo sau (`T2`), rồi ở `T3` người dùng gán `C.parent_id = P`, thì dòng `outbox` của `C` có `created_at = T1 < T2` nên `C` có thể được đẩy lên server ở **trước `P`**, thậm chí ở **lô `push` trước** `P`.
- Ngoài ra khi sync giữa nhiều thiết bị offline, thiết bị A đẩy `C` lên trước khi thiết bị B đẩy `P`.

Nếu bảng PostgreSQL `categories` đặt ràng buộc khóa ngoại `parent_id REFERENCES categories(user_id, id)` (kể cả `DEFERRABLE INITIALLY DEFERRED` vì `DEFERRABLE` chỉ hoãn đến cuối 1 transaction, không cứu được trường hợp `C` và `P` nằm ở **2 lô HTTP `push` khác nhau**), server sẽ từ chối `op` của `C` với lỗi vi phạm FK.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Giữ FK `parent_id` trong Postgres và buộc client tự sắp xếp topo `categories` trước khi push:**
   - _Nhược điểm:_ Chỉ giải quyết được trong cùng 1 thiết bị nếu gộp vào 1 lô, vẫn gãy nếu lô cắt ngang giữa `C` và `P` hoặc nếu `P` đến từ một thiết bị khác offline; thêm code topo phức tạp cho outbox.
2. **Lựa chọn B — Không đặt FK cứng cho `categories.parent_id` ở PostgreSQL; chặn tự tham chiếu ở app/DB và chuẩn hóa lúc đọc (Khuyến nghị):**
   - _Ưu điểm:_ `C` và `P` có thể đến server theo **bất kỳ thứ tự nào và ở bất kỳ lô nào** mà không bao giờ bị reject oan; hàm thuần chuẩn hóa lúc đọc `resolveEffectiveCategoryParents` (`ADR-0003` mục 3) đã xử lý sẵn trường hợp "cha chưa tồn tại trong tập hiện có" (coi tạm là gốc cấp 1 cho tới khi `P` được đẩy/kéo về đủ).
   - _Nhược điểm:_ PostgreSQL không tự kiểm tra ở tầng schema xem `parent_id` có thuộc cùng `user_id` hay có trỏ tới UUID rác không.

## Quyết định (Đề xuất)

1. **DDL PostgreSQL:** Bỏ ràng buộc `FOREIGN KEY` trên cột `categories.parent_id` (giữ `CHECK (parent_id IS NULL OR parent_id <> id)` để chặn tự trỏ ngay trong DB, và tạo index `(user_id, parent_id)`).
2. **Kiểm tra an toàn khi `push` (chống IDOR):**
   - Chặn `parsed.parent_id === parsed.id`.
   - Khi `parsed.parent_id` đã tồn tại trong bảng `categories` cho **user khác** nhưng không tồn tại cho `userId` hiện tại thì vẫn kiểm tra: trong `assertReferencesBelongToUser`, vì bảng `categories` dùng khóa chính `(user_id, id)`, dữ liệu giữa 2 user hoàn toàn cô lập (`ADR-0010`). Ở tầng đọc SQLite phía mobile, các query chỉ lọc bảng `categories` của chính user đang đăng nhập, và `resolveEffectiveCategoryParents` xử lý an toàn mọi `parent_id` chưa tồn tại (coi tạm là danh mục cấp 1 cho đến khi danh mục cha đồng bộ về).

## Đánh đổi

- Chấp nhận `categories.parent_id` ở server ở trạng thái tạm "chờ cha đến" giống hệt SQLite client (`ADR-0004`). Đổi lại, bỏ hoàn toàn lỗi từ chối FK lệch lô/lệch thiết bị mà vẫn giữ an toàn cô lập tenant và cây tối đa 2 cấp lúc đọc.
