# ADR-0003: Phân cấp danh mục tối đa 2 cấp, chính sách xóa và sửa chữa sau merge đa thiết bị

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-05 (cập nhật 2026-12-06)
- **Người quyết định:** Tech Lead / Architect & Project Owner

## Bối cảnh

Mục A6 trong `docs/system-design.md` để mở hai phương án khi xóa danh mục đang có giao dịch (_"chuyển giao dịch sang Chưa phân loại hoặc từ chối"_), đồng thời truy vấn E4 ngầm định cây danh mục 2 cấp (`parent -> child`) nhưng chưa quy định ràng buộc khi tạo/sửa/xóa offline cũng như cách xử lý khi LWW cấp trường làm vỡ bất biến 2 cấp sau khi sync nhiều thiết bị.

## Các lựa chọn đã cân nhắc

1. **Từ chối xóa danh mục nếu còn giao dịch:** Gây trải nghiệm khó chịu và khó giải quyết tự động khi hai thiết bị offline vừa xóa danh mục vừa thêm giao dịch.
2. **Xóa mềm + chuyển giao dịch về "Chưa phân loại" + cây tối đa 2 cấp + bước sửa chữa tất định sau merge:** Tương thích offline-first ("xóa thắng") và bảo đảm báo cáo E4/E6 không bị vòng lặp vô hạn hay rớt nhóm cha.

## Quyết định

1. **Độ sâu cây danh mục tối đa 2 cấp (`cha -> con`):**
   - Danh mục cấp 1 có `parent_id = null`.
   - Danh mục cấp 2 có `parent_id` trỏ tới danh mục cấp 1 đang sống và phải **cùng `type`** (`income` hoặc `expense`) với danh mục cha.
   - Không cho phép danh mục đã có `parent_id != null` trở thành cha của danh mục khác (chặn ở tầng domain & schema validation).
2. **Chính sách khi xóa mềm (`deleted_at`) một danh mục** (trong **cùng một transaction** qua `mutate()`):
   - Giao dịch đang sống trỏ tới danh mục bị xóa chuyển `category_id = null` (`"Chưa phân loại"`), cập nhật `field_clock.category_id` và ghi outbox.
   - Nếu là danh mục cha, các danh mục con đang sống tách lên cấp 1 (`parent_id = null`), cập nhật `field_clock.parent_id` và ghi outbox.
   - Các ngân sách (`budgets`) đang sống gắn với danh mục bị xóa được đánh dấu xóa mềm (`deleted_at`), vì `budgets.category_id` là `NOT NULL`.
3. **Xung đột đa thiết bị làm vỡ bất biến 2 cấp và bước sửa chữa tất định sau `pull`:**
   - _Rủi ro sau `mergeRecord`:_ Vì mỗi bản ghi được merge độc lập theo LWW từng trường, hai thiết bị offline có thể tạo ra:
     - **Chuỗi 3 cấp (`A <- B <- C`):** Thiết bị 1 gán `B.parent_id = A`; Thiết bị 2 offline gán `C.parent_id = B` (khi `B` chưa có cha).
     - **Chu trình (`A <-> B`):** Thiết bị 1 gán `A.parent_id = B`; Thiết bị 2 offline gán `B.parent_id = A`.
     - **Lệch `type` hoặc cha đã xóa:** Cha bị đổi `type` hoặc bị xóa mềm ở thiết bị khác.
   - _Quy tắc sửa chữa tất định (`repairCategoryHierarchy`):_
     - Chạy ở **phía server** trước khi chốt trạng thái push trong transaction (đã khóa `user_sync_counters FOR UPDATE`) và chạy ở **phía client** ngay cuối `applyPull` trong cùng transaction SQLite trên tập danh mục đang sống (`deleted_at IS NULL`):
       1. Tự tham chiếu (`c.id === c.parent_id`), cha không tồn tại / đã `deleted_at`, hoặc `parent.type !== c.type`: đặt `c.parent_id = null`.
       2. Phát hiện chu trình (ví dụ `A <-> B`): phá chu trình tất định bằng cách giữ vai trò cha cho bản ghi có **`id` nhỏ hơn theo thứ tự từ điển UUIDv7** (tạo sớm hơn) và đặt `parent_id = null` cho bản ghi kia (nếu chu trình 2 nút thì nút có `id` nhỏ hơn trỏ vào nút lớn hơn bị cắt thành `null` — tức nút `id` nhỏ hơn trở thành gốc cấp 1; tổng quát: trong chu trình, nút có `id` lớn nhất trở thành con của nút `id` nhỏ hơn và nút `id` nhỏ hơn đặt `parent_id = null`, bảo đảm mọi thiết bị cắt đúng cùng 1 cạnh).
       3. Độ sâu `> 2` (`A <- B <- C` với `A` là gốc cấp 1 hợp lệ cùng `type`): nâng thẳng `C.parent_id = A` (nếu `A` không hợp lệ thì `null`) để giữ chi tiêu của `C` nằm đúng nhóm cấp 1 của `A` trong báo cáo E4/E6.
     - **Không sinh `clock.tick()` hay outbox mới** trong bước sửa chữa hậu-`applyPull` ở client, bảo đảm hàm sửa chữa thuần và tất định để mọi thiết bị hội tụ về đúng một cây tối đa 2 cấp mà không gây lặp sync vô tận.
   - Bước này sẽ được đưa thành **Kịch bản #10 trong bộ kiểm thử đa thiết bị ở Cổng Giai đoạn 5** (`docs/system-design.md` mục B8).

## Đánh đổi

- Trong trường hợp hiếm gặp tạo chuỗi 3 cấp khi offline, danh mục cháu `C` được nâng thành con trực tiếp của ông `A` thay vì tách rời thành cấp 1, giữ báo cáo theo nhóm cha chính xác nhưng thay đổi quan hệ trung gian `B -> C`.
