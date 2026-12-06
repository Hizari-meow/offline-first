# ADR-0006: Chính sách dữ liệu tạo khi chưa đăng nhập (Adopt / Merge / Discard) & Seed mặc định tất định

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-06
- **Người quyết định:** Tech Lead / Architect, Security Engineer, Mobile Engineer (đề xuất) & Project Owner (duyệt)

## Bối cảnh

Theo lộ trình dự án, ứng dụng dùng được 100% ở chế độ **Local-only** trước khi người dùng đăng ký/đăng nhập (`sync_state.owner_user_id` lúc này chưa có). Khi người dùng đăng ký tài khoản mới hoặc đăng nhập vào tài khoản đã tồn tại (trên cùng máy hoặc máy thứ hai), dữ liệu SQLite hiện có trên máy (bao gồm dữ liệu seed mặc định và dữ liệu người dùng tự nhập) cần được xử lý rõ ràng để không mất dữ liệu thật, không nhân đôi dữ liệu seed mặc định giữa nhiều thiết bị, và không làm rò rỉ dữ liệu giữa các tài khoản khác nhau (rủi ro IDOR cục bộ).

## Các tình huống cần xử lý

1. **Máy chưa có dữ liệu do người dùng tạo** (chỉ trống hoặc chỉ có dữ liệu seed khởi tạo mặc định chưa sửa/chưa có giao dịch).
2. **Đăng ký mới** (hoặc đăng nhập vào tài khoản mới trên server chưa có dữ liệu, `last_version = 0`) trong khi máy local **đã có** ví/danh mục/giao dịch do người dùng tạo.
3. **Đăng nhập vào tài khoản đã có dữ liệu trên server** trong khi máy local **cũng đang có** dữ liệu do người dùng tạo.
4. **Đăng xuất User A → đăng nhập User B** trên cùng thiết bị.

## Các phương án đã cân nhắc

1. **Luôn tự động Adopt & Merge mọi lúc:**
   - _Ưu điểm:_ Không cần hộp thoại hỏi người dùng.
   - _Nhược điểm:_ Nếu seed dùng UUID v7 ngẫu nhiên trên từng thiết bị, máy B đăng nhập vào tài khoản đã có dữ liệu từ máy A sẽ đẩy thêm một bộ ví/danh mục mặc định trùng lặp lên server; nếu User A đăng xuất chưa sạch, dữ liệu bị trộn lẫn âm thầm vào User B.
2. **Luôn xóa sạch local khi đăng nhập tài khoản cũ, chỉ Adopt khi đăng ký mới:**
   - _Ưu điểm:_ Không bao giờ trùng dữ liệu seed.
   - _Nhược điểm:_ Người dùng đã ghi 2 tuần chi tiêu offline rồi mới tạo/đăng nhập tài khoản cũ trên máy khác sẽ bị **mất trắng dữ liệu 2 tuần đó** mà không được cảnh báo.
3. **Seed mặc định tất định (UUID v5 + HLC cũ) + phân nhánh theo ngữ cảnh & hỏi xác nhận tường minh khi hai phía đều có dữ liệu thật (Chọn phương án này):**
   - Tách biệt rõ "seed mặc định chưa chạm tới" và "dữ liệu do người dùng tạo".
   - Seed giữa mọi thiết bị dùng chung ID và đồng hồ gốc nên merge tự gộp (lũy đẳng), không nhân đôi ngay cả khi hai thiết bị đều từng tạo dữ liệu offline rồi mới đăng nhập cùng tài khoản.

## Quyết định

### 1. Seed mặc định tất định (áp dụng ngay từ Giai đoạn 1)

- Toàn bộ bản ghi seed mặc định (ví mặc định `"default:wallet:cash"` và cây danh mục mặc định như `"default:category:food"`, `"default:category:food:coffee"`, ...) sinh `id` bằng **UUID v5** từ một `SEED_NAMESPACE_UUID` cố định của ứng dụng + khóa định danh duy nhất của phần tử seed.
- Toàn bộ bản ghi seed mang `created_at = "1970-01-01T00:00:00.000Z"` và `field_clock` cố định rất cũ **`"000000000000001-0000-seed"`** trên mọi trường thuộc `MERGEABLE_FIELDS`.
- **Ý nghĩa:** Mọi thiết bị sinh cùng `id` và cùng `field_clock` cho dữ liệu mặc định → khi sync lên cùng một tài khoản, `mergeRecord` tự gộp lũy đẳng mà không bao giờ nhân đôi; mọi sửa đổi/xóa của người dùng trên bản ghi seed đều có HLC thực tế lớn hơn nên luôn thắng.
- **Ngoại lệ có chủ đích đối với Quy tắc bất biến #5:** Chỉ tập bản ghi seed hệ thống cố định dùng UUID v5 tất định; 100% bản ghi do người dùng tạo vẫn bắt buộc dùng **UUID v7**.

### 2. Phân biệt thay đổi của người dùng (`has_user_mutations`)

- Cờ `sync_state.has_user_mutations` (`"0"` / `"1"`) **chỉ được bật lên `"1"` trong `mutate()` khi thao tác có `origin = "user"`** (do người dùng trực tiếp tạo/sửa/xóa ví, danh mục, giao dịch, ngân sách).
- Tuyệt đối **không bật `has_user_mutations`** bởi thao tác khởi tạo seed (`origin = "seed"`) hay các cập nhật dây chuyền khi xóa danh mục (`origin = "cascade"`, dù thực tế thao tác xóa danh mục gốc mang `origin = "user"` đã bật cờ đó).

### 3. Chính sách chuyển dữ liệu khi xác thực (`owner_user_id`)

Khi `owner_user_id` đang rỗng (`null`) và người dùng xác thực thành công với `userId`:

1. **Local chưa có thay đổi người dùng (`has_user_mutations !== "1"`):**
   Xóa dữ liệu seed local + `outbox`, đặt `owner_user_id = userId`, `cursor = 0`, và thực hiện `pull` toàn bộ từ server.
2. **Đăng ký mới hoặc tài khoản trên server chưa có dữ liệu (`pull` trang đầu rỗng & `nextCursor === 0`):**
   Tự động **Adopt**: giữ nguyên dữ liệu local và `outbox`, gán `owner_user_id = userId`, rồi chạy `push` đưa toàn bộ dữ liệu local lên server.
3. **Tài khoản trên server đã có dữ liệu VÀ local cũng có dữ liệu người dùng (`has_user_mutations === "1"`):**
   Dừng trước khi sync, hiển thị hộp thoại cho người dùng chọn tường minh 1 trong 2:
   - **Gộp vào tài khoản (Merge):** gán `owner_user_id = userId`, chạy `push` rồi `pull` (các bản ghi `id` khác nhau cùng tồn tại; ngân sách trùng `(category_id, period)` xử lý theo quy tắc A6; seed mặc định tự gộp nhờ UUID v5 + HLC cũ).
   - **Thay thế bằng dữ liệu tài khoản (Discard local):** cung cấp nút tùy chọn **Xuất CSV sao lưu trước**, sau đó xóa sạch dữ liệu local + `outbox`, gán `owner_user_id = userId`, đặt `cursor = 0` và `pull` toàn bộ từ server.

### 4. Khi Đăng xuất (Logout) & Bảo vệ cô lập tài khoản

- Kiểm tra số op `pending`/`sending`/`failed` trong `outbox`: nếu `> 0`, cảnh báo rõ cho người dùng rằng dữ liệu chưa đồng bộ sẽ bị mất nếu đăng xuất ngay (gợi ý bấm "Đồng bộ ngay" nếu có mạng).
- Khi xác nhận đăng xuất: xóa sạch 4 bảng nghiệp vụ, xóa `outbox`, xóa `'cursor'`, `'hlc'`, `'owner_user_id'`, `'has_user_mutations'` trong `sync_state` (**giữ lại `'device_id'` theo `ADR-0004`**), và xóa access/refresh token trong `SecureStore`.
- Nếu phát hiện `owner_user_id` hiện tại khác `userId` của token mới, từ chối đồng bộ và buộc dọn local theo quy trình đăng xuất trước khi nhận phiên mới.

## Đánh đổi

- Cần hàm `uuidv5` thuần (SHA-1) và quy ước tham số `origin: "user" | "seed" | "cascade"` ở `mutate()`. Đổi lại, không nhân đôi danh mục/ví mặc định trên nhiều thiết bị, không mất dữ liệu offline của người dùng và chống rò rỉ chéo giữa hai tài khoản trên cùng thiết bị.
