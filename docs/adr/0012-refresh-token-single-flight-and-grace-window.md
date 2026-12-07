# ADR-0012: Single-Flight Refresh Token ở Client & Cân nhắc Cửa sổ Ân hạn ở Server

- **Trạng thái:** Accepted (chốt Lựa chọn S1 tại Cổng Giai đoạn 4)
- **Ngày:** 2026-12-06
- **Người quyết định:** Project Owner (duyệt đề xuất của Security Engineer & Mobile Engineer)

## Bối cảnh

Hệ thống áp dụng **Refresh Token Rotation + Reuse Detection** (`apps/api/src/auth/auth.service.ts`): ngay khi `RT1` được dùng tại `POST /auth/refresh`, server đánh dấu `RT1.revoked_at = now()`, cấp `RT2` mới, và nếu bất kỳ ai gửi lại `RT1` một lần nữa, server thu hồi toàn bộ họ token (`family_id`) và trả `401 REFRESH_TOKEN_REUSED`.

Trên ứng dụng di động, hai tình huống có thể kích hoạt gửi trùng `RT1` dù không có kẻ tấn công:

1. **Race condition ở chính client:** Khi `accessToken` vừa hết hạn, `push` và `pull` (hoặc 2 lần kích hoạt UI/trigger) chạy gần nhau và cùng nhận `401`. Nếu cả hai cùng đọc `RT1` từ `SecureStore` và gọi `POST /auth/refresh`, request thứ 2 tới sau sẽ dùng lại `RT1` đã vừa bị request thứ 1 xoay sang `RT2` → server coi là đánh cắp token và **đăng xuất oan người dùng**.
2. **Mất gói tin mạng trên đường phản hồi của server hoặc OS kill tiến trình:** Client gọi `/auth/refresh` với `RT1`, server đã commit xoay sang `RT2`, nhưng đúng lúc phản hồi HTTP bay về thì mạng di động rớt kết nối khiến client không nhận được `RT2`, **hoặc** client đã nhận được `RT2` trong RAM nhưng bị hệ điều hành OS kill / crash ngay trước khi `SecureStore` kịp ghi xong xuống đĩa. Ở lần mở app / retry sau, client vẫn chỉ còn `RT1` và gửi lại `RT1`.

## Các lựa chọn đã cân nhắc

### Phía Mobile Client (Bắt buộc làm ngay ở Giai đoạn 4)

- **Single-flight refresh + kiểm tra token vừa dùng:**
  - Hàm `refreshSingleFlight(failedAccessToken?)` giữ một promise dùng chung `inFlightRefresh`.
  - Mọi request cùng nhận `401` đều `await inFlightRefresh`, do đó chỉ bắn **duy nhất 1** `POST /auth/refresh`.
  - Nếu một request đến trễ sau khi `inFlightRefresh` đã xong (nhưng request đó ban đầu gửi đi bằng `failedAccessToken` cũ khác với `accessToken` hiện tại trong bộ nhớ/SecureStore), hàm lập tức trả luôn `accessToken` mới mà **không gọi `/auth/refresh` thêm lần nữa**.

### Phía Server (Cân nhắc cửa sổ ân hạn ngắn — ví dụ `10 giây`)

1. **Lựa chọn S1 — Giữ chặt không có ân hạn (Strict Rotation ngay lập tức):**
   - _Ưu điểm:_ Bảo mật tối đa (kẻ trộm gửi `RT1` chậm hơn client hợp lệ dù 1 giây cũng bị phát hiện và khóa cả họ token ngay); DB không cần lưu thêm gì liên quan tới token thô.
   - _Nhược điểm:_ Nếu đúng thời điểm xoay token mà mạng rớt mất gói phản hồi `RT2` từ server về client, người dùng phải đăng nhập lại (nhưng **dữ liệu SQLite + `outbox` vẫn an toàn 100%**, không mất bất kỳ giao dịch nào vì `logout` ép chỉ chạy khi user tự bấm, còn hết phiên đồng bộ chỉ dừng lại chờ đăng nhập lại vào chính `owner_user_id` đó).
2. **Lựa chọn S2 — Mở cửa sổ ân hạn `10 giây` (`replaced_by` vừa tạo ở đầu chuỗi):**
   - _Lưu ý bảo mật quan trọng:_ Server hiện tại **chỉ lưu `token_hash` (SHA-256)** trong DB, không lưu raw `RT2`, nên server không thể "trả lại đúng `RT2` cũ". Muốn mở ân hạn `10 giây` mà vẫn không lưu raw `RT2` trong DB, server phải chấp nhận xoay tiếp từ `RT2 -> RT3` nếu `RT1` bị gọi lại trong vòng `10 giây` và `RT2` chưa từng được sử dụng (nhưng kẻ trộm bắt được gói `RT1` trong 10s đầu sẽ cướp được `RT3` và vô hiệu hóa client hợp lệ trong thầm lặng!). Còn nếu lưu raw/encrypted `RT2` tạm trong Redis 10s thì tăng độ phức tạp hạ tầng lẫn bề mặt lộ bí mật.

## Quyết định

1. **Client (Áp dụng ở Giai đoạn 4 & siết bền vững ở Giai đoạn 5):**
   - Triển khai **Single-flight refresh + so sánh `failedAccessToken`** trong `apps/mobile/src/auth/session.ts` và `apps/mobile/src/sync/httpApi.ts`.
   - Trong `saveTokens()`: **bắt buộc ghi xong `SecureStore` (`await Promise.all([...])`) trước khi cập nhật `cachedAccessToken` trong RAM**, thu hẹp tối đa cửa sổ crash/OS kill khiến token RAM mới hơn token bền vững trên đĩa.
   - **Đường phục hồi khi hết phiên (`REFRESH_TOKEN_REUSED` / `SessionExpiredError`):**
     - Chỉ xóa token đăng nhập (`clearTokens()`); **tuyệt đối giữ nguyên dữ liệu SQLite cục bộ, `outbox` đang chờ và `owner_user_id` trong `sync_state`**.
     - Chuyển `sync_status` sang `"auth_required"` (UI hiển thị trạng thái `"cần đăng nhập"`).
     - Khi người dùng đăng nhập lại **cùng tài khoản** (`owner_user_id` khớp `user.id`), `evaluateLoginDataPolicy` tự nhận diện cùng chủ sở hữu → **không hiện hộp thoại Gộp/Xóa**, giữ nguyên toàn bộ dữ liệu + `outbox` và lập tức đẩy các op đang chờ lên server.
2. **Server (Chốt Lựa chọn S1 — Strict rotation, không mở cửa sổ ân hạn):** Bảo toàn mô hình bảo mật sạch _"server chỉ lưu `token_hash`, mọi reuse là thu hồi toàn họ ngay"_, tránh lỗ hổng đánh cắp im lặng trong cửa sổ 10s; chấp nhận trường hợp hiếm gặp (rớt mạng hoặc OS kill ngay khoảnh khắc nhận `RT2`) sẽ đi qua đường phục hồi `"cần đăng nhập"` không mất dữ liệu ở trên.

## Đánh đổi

- Single-flight giải quyết 100% lỗi đua đồng thời ở tầng ứng dụng di động. Nếu giữ S1 ở server, hy sinh trải nghiệm hiếm gặp (rớt mạng đúng khoảnh khắc 100ms HTTP response của `/auth/refresh`) để đổi lấy đảm bảo bảo mật không có vùng xám cho kẻ tấn công phát lại token cũ.
