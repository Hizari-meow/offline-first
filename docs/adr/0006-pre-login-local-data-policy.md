# ADR-0006: Chính sách dữ liệu tạo khi chưa đăng nhập (Adopt / Merge / Discard)

- **Trạng thái:** Proposed (chờ Project Owner duyệt trước khi bước vào Giai đoạn 3–4)
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect, Security Engineer, Mobile Engineer (đề xuất) & Project Owner (duyệt)

## Bối cảnh

Theo lộ trình dự án, ứng dụng dùng được 100% ở chế độ **Local-only** trước khi người dùng đăng ký/đăng nhập (`sync_state.owner_user_id` lúc này chưa có). Khi người dùng đăng ký tài khoản mới hoặc đăng nhập vào tài khoản đã tồn tại (trên cùng máy hoặc máy thứ hai), dữ liệu SQLite hiện có trên máy cần được xử lý rõ ràng để không mất dữ liệu thật của người dùng và không làm rò rỉ dữ liệu giữa các tài khoản khác nhau (rủi ro IDOR cục bộ).

## Các tình huống cần xử lý

1. **Máy chưa có dữ liệu do người dùng tạo** (chỉ trống hoặc chỉ có dữ liệu mẫu khởi tạo mặc định chưa sửa/chưa có giao dịch).
2. **Đăng ký mới** (hoặc đăng nhập vào tài khoản mới trên server chưa có dữ liệu, `last_version = 0`) trong khi máy local **đã có** ví/danh mục/giao dịch do người dùng tạo.
3. **Đăng nhập vào tài khoản đã có dữ liệu trên server** trong khi máy local **cũng đang có** dữ liệu do người dùng tạo.
4. **Đăng xuất User A → đăng nhập User B** trên cùng thiết bị.

## Các phương án đã cân nhắc

1. **Luôn tự động Adopt & Merge mọi lúc:**
   - _Ưu điểm:_ Không cần hộp thoại hỏi người dùng.
   - _Nhược điểm:_ Nếu máy B cài app mới (có seed mặc định) rồi đăng nhập vào tài khoản đã có dữ liệu, hệ thống sẽ đẩy seed mặc định của máy B lên làm **trùng ví / trùng danh mục**; nếu trước đó User A đăng xuất chưa sạch, dữ liệu bị trộn lẫn âm thầm vào User B.
2. **Luôn xóa sạch local khi đăng nhập tài khoản cũ, chỉ Adopt khi đăng ký mới:**
   - _Ưu điểm:_ Không bao giờ trùng dữ liệu seed.
   - _Nhược điểm:_ Người dùng đã ghi 2 tuần chi tiêu offline rồi mới tạo/đăng nhập tài khoản cũ trên máy khác sẽ bị **mất trắng dữ liệu 2 tuần đó** mà không được cảnh báo.
3. **Phân nhánh theo ngữ cảnh + hỏi xác nhận tường minh khi hai phía đều có dữ liệu thật (Khuyến nghị):**
   - Tách biệt rõ "seed mặc định chưa chạm tới" và "dữ liệu do người dùng tạo".
   - Không bao giờ âm thầm xóa dữ liệu người dùng hoặc âm thầm trộn dữ liệu hai nguồn khi cả hai phía đều không rỗng.

## Quyết định đề xuất (Khuyến nghị Phương án 3)

1. **Đánh dấu nguồn gốc dữ liệu local:**
   - Theo dõi cờ `sync_state.has_user_mutations` (`"0"` / `"1"`, bật lên `"1"` ngay khi người dùng tạo/sửa/xóa bất kỳ ví, giao dịch, ngân sách hoặc sửa danh mục qua UI; seed mặc định không bật cờ này).
2. **Khi `owner_user_id` đang rỗng (`null`) và người dùng xác thực thành công với `userId`:**
   - **Trường hợp 1 — Local chưa có thay đổi người dùng (`has_user_mutations != "1"`):**
     Xóa seed local + `outbox`, đặt `owner_user_id = userId`, `cursor = 0`, và thực hiện `pull` toàn bộ từ server.
   - **Trường hợp 2 — Đăng ký mới hoặc tài khoản trên server chưa có dữ liệu (`pull` trang đầu rỗng & `nextCursor === 0`):**
     Tự động **Adopt** (nhận nuôi): giữ nguyên dữ liệu local và `outbox`, gán `owner_user_id = userId`, rồi chạy `push` đưa toàn bộ dữ liệu local lên server.
   - **Trường hợp 3 — Tài khoản trên server đã có dữ liệu VÀ local cũng có dữ liệu người dùng (`has_user_mutations === "1"`):**
     Dừng trước khi sync, hiển thị hộp thoại cho người dùng chọn tường minh 1 trong 2:
     - **Gộp vào tài khoản (Merge):** gán `owner_user_id = userId`, chạy `push` rồi `pull` (các bản ghi `id` khác nhau cùng tồn tại; ngân sách trùng `(category_id, period)` xử lý theo quy tắc A6).
     - **Thay thế bằng dữ liệu tài khoản (Discard local):** cung cấp nút tùy chọn **Xuất CSV sao lưu trước**, sau đó xóa sạch dữ liệu local + `outbox`, gán `owner_user_id = userId`, đặt `cursor = 0` và `pull` toàn bộ từ server.
3. **Khi Đăng xuất (Logout):**
   - Kiểm tra số op `pending`/`sending`/`failed` trong `outbox`: nếu `> 0`, cảnh báo rõ cho người dùng rằng dữ liệu chưa đồng bộ sẽ bị mất nếu đăng xuất ngay (gợi ý bấm "Đồng bộ ngay" nếu có mạng).
   - Khi xác nhận đăng xuất: xóa sạch 4 bảng nghiệp vụ, xóa `outbox`, xóa `'cursor'`, `'hlc'`, `'owner_user_id'`, `'has_user_mutations'` trong `sync_state` (**giữ lại `'device_id'`**), và xóa access/refresh token trong `SecureStore`.
4. **Ràng buộc an toàn:** Nếu phát hiện `owner_user_id` hiện tại khác `userId` của token mới (trường hợp bất thường), từ chối đồng bộ và buộc dọn local theo quy trình đăng xuất trước khi nhận phiên mới.

## Đánh đổi

- Cần thêm 1 cờ nhỏ `has_user_mutations` trong `sync_state` và 1 màn hình/hộp thoại xác nhận Merge vs Discard khi đăng nhập tài khoản cũ từ máy đã có dữ liệu offline. Đổi lại, bảo vệ tuyệt đối dữ liệu người dùng và chống rò rỉ chéo giữa hai tài khoản trên cùng thiết bị.
