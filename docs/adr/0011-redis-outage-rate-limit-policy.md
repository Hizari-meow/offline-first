# ADR-0011: Chính sách xử lý khi Redis mất kết nối (Rate Limiter Fail-Open vs Fail-Closed)

- **Trạng thái:** Accepted (chốt tại Cổng Giai đoạn 4)
- **Ngày:** 2026-12-06
- **Người quyết định:** Project Owner (duyệt đề xuất của Backend Engineer & Security Engineer)

## Bối cảnh

Theo `ADR-0002`, Redis được dùng duy nhất làm kho lưu bộ đếm rate limiting phân tán cho API NestJS (`RedisThrottlerStorage` qua `@nestjs/throttler` và `ioredis`). Trong vận hành thực tế, Redis có thể gặp sự cố tạm thời (khởi động lại, đứt mạng nội bộ, hết bộ nhớ) trong khi PostgreSQL vẫn hoạt động bình thường. Nếu `RedisThrottlerStorage.increment()` không bắt lỗi Redis, mọi request HTTP (kể cả `/auth/login`, `/sync/push`, `/sync/pull`) sẽ văng ngoại lệ chưa xử lý và trả `500 Internal Server Error` cho toàn bộ người dùng.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Fail-closed (Chặn toàn bộ request khi Redis chết, trả `503 Service Unavailable`):**
   - _Ưu điểm:_ Giữ nguyên mức chống brute-force/flood ngay cả khi Redis sập.
   - _Nhược điểm:_ Biến một thành phần phụ trợ (bộ đếm rate limit, không chứa dữ liệu nguồn sự thật) thành điểm nghẽn đơn (**single point of failure**) làm tê liệt toàn bộ dịch vụ đồng bộ và đăng nhập của người dùng thật. **Không phù hợp** với app quản lý chi tiêu cá nhân.
2. **Lựa chọn B — Fail-open có kiểm soát: cho request đi qua + ghi log cảnh báo có cấu trúc (Khuyến nghị):**
   - _Ưu điểm:_ Người dùng vẫn đăng nhập và đồng bộ bình thường trên PostgreSQL khi Redis chập chờn; sự cố Redis được phát hiện tức thì qua cả log cảnh báo (`console.warn` / Sentry) lẫn endpoint giám sát `GET /health` (trả lỗi khi `redis.ping()` thất bại).
   - _Nhược điểm:_ Trong khoảng thời gian Redis sập, lớp rate limit tạm thời mất tác dụng (vẫn còn JWT auth, argon2id, Zod schema và `user_sync_counters FOR UPDATE` bảo vệ tính toàn vẹn dữ liệu).

## Quyết định

Chọn **Lựa chọn B (Fail-open có kiểm soát + giới hạn tần suất log cảnh báo)**:

1. Trong `RedisThrottlerStorage.increment()` (`apps/api/src/redis/redis-throttler.storage.ts`): bọc lời gọi `eval` tới Redis trong `try/catch`. Nếu Redis lỗi hoặc timeout, ghi `console.warn` có cấu trúc (gồm `throttlerName`, `error`, số lần bị gộp `suppressed`) nhưng **giới hạn tần suất tối đa 1 lần / 10 giây** để tránh bão log (log flood) khi lưu lượng lớn trong lúc Redis chết, và trả về trạng thái chưa bị chặn (`isBlocked: false`, `totalHits: 1`).
2. Trong `HealthService.getStatus()`: giữ nguyên kiểm tra `this.redis.ping()` **không** bắt lỗi bỏ qua, để hệ thống giám sát / load balancer biết Redis đang chết và cảnh báo đội vận hành ngay.

## Đánh đổi

- Ưu tiên **tính sẵn sàng (availability)** của đồng bộ và đăng nhập thay vì chặn oan toàn bộ user khi Redis sự cố. Có thể siết bằng cơ chế fallback bộ nhớ cục bộ trong 1 process ở phiên bản mở rộng sau nếu cần, nhưng với Giai đoạn 3–4 thì fail-open + cảnh báo là cân bằng hợp lý nhất.
