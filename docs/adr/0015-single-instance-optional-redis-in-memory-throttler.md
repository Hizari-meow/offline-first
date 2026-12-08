# ADR-0015: Triển khai Production đơn instance — Redis tùy chọn, Argon2id 512 MB & Điều khoản Free Tier

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-08
- **Người quyết định:** Project Owner (duyệt bắt đầu Giai đoạn 7) & Tech Lead / Architect
- **Liên quan:** [ADR-0002](0002-redis-role-rate-limiting.md), [ADR-0011](0011-redis-outage-rate-limit-policy.md)

## Bối cảnh

Theo `ADR-0002`, Redis chỉ đóng duy nhất vai trò lưu bộ đếm rate limiting phân tán cho NestJS `@nestjs/throttler` (`user_sync_counters`, `refresh_tokens`, `processed_ops` và toàn bộ dữ liệu nghiệp vụ đều nằm trong PostgreSQL). Khi phát hành ở Giai đoạn 7 với quy mô cá nhân / portfolio (`1` instance API chạy trên container free-tier `512 MB RAM / 0.1 CPU`), việc bắt buộc thuê thêm Managed Redis ngoài làm tăng độ phức tạp vận hành, thêm network hop TLS trên mọi request auth/sync, và có nguy cơ chạm giới hạn miễn phí.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Luôn bắt buộc Managed Redis ngoài (ví dụ Upstash Redis Free):**
   - _Ưu điểm:_ Sẵn sàng cho mô hình `>= 2` instance API.
   - _Nhược điểm:_ Thêm tài khoản/bí mật thứ ba phải quản trị, tăng độ trễ mỗi request auth/sync, không cần thiết khi chỉ chạy 1 container.
2. **Lựa chọn B — Làm `REDIS_URL` tùy chọn ở production 1 instance, fallback sang In-Memory Throttler giới hạn dung lượng (Được chọn):**
   - Khi `REDIS_URL` được khai báo (local Docker Compose, CI, hoặc deploy nhiều instance sau này), hệ thống dùng `RedisThrottlerStorage` kèm chính sách fail-open + log throttle theo `ADR-0011`.
   - Khi `REDIS_URL` bỏ trống / rỗng trên deploy 1 instance, `RedisService` không mở kết nối Redis (`/health` trả `"redis": "disabled"`), và `RedisThrottlerStorage` tự động chuyển sang **`BoundedMemoryThrottlerStorage`** (giới hạn `maxKeys = 10_000`, dọn key hết hạn và evict LRU khi tràn để chống cạn RAM).

## Quyết định (Accepted)

Chốt **tổ hợp chi phí \$0/tháng** cho bản phát hành đầu tiên (1 instance API) cùng các quy tắc kỹ thuật sau:

### 1. Stack & Điều khoản Free Tier (Kiểm tra ngày `2026-12-08` — cần rà soát định kỳ vì chính sách nhà cung cấp có thể thay đổi)

| Dịch vụ / Thành phần   | Gói sử dụng                            | Thông số & Giới hạn miễn phí ghi nhận (`2026-12-08`)                                                                                                                                                                                                                                   | Nguồn chính thức                                                                                                                                                                              |
| :--------------------- | :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **API Hosting**        | Render Web Service — Free (`$0/tháng`) | `512 MB RAM`, `0.1 CPU`; tự **ngủ (spin down) sau 15 phút không có traffic**; cold start ~1 phút; đĩa ephemeral; **không hỗ trợ `preDeployCommand` ở gói Free**; `1` proxy hop sau edge mặc định (`*.onrender.com`, hoặc `2` hop nếu đặt thêm Cloudflare proxied phía trước).          | [Render Free](https://render.com/docs/free), [Pre-Deploy Command](https://render.com/docs/pre-deploy-command), [Proxy Hops](https://render.com/docs/web-services#host-and-port-configuration) |
| **PostgreSQL 16**      | Neon Serverless — Free (`$0/tháng`)    | `0.5 GB` lưu trữ, `100 CU-hours/tháng`; **Instant Restore / PITR tối đa 6 giờ (chặn mức thay đổi WAL 1 GB)**; tự scale-to-zero và tự thức lại khi có kết nối mới; tách **`DATABASE_URL`** (`-pooler`) cho runtime và **`DIRECT_DATABASE_URL`** (unpooled) cho `prisma migrate deploy`. | [Neon Pricing](https://neon.com/pricing), [Neon Restore Window](https://neon.com/docs/introduction/restore-window)                                                                            |
| **Rate Limit Store**   | In-Memory (`$0/tháng`, `ADR-0015`)     | Dùng `BoundedMemoryThrottlerStorage` (`maxKeys = 10_000`) khi chạy đúng 1 instance. Nếu nâng lên `>= 2` replica bắt buộc gắn `REDIS_URL`.                                                                                                                                              | Nội bộ (`apps/api/src/redis/in-memory-throttler.storage.ts`)                                                                                                                                  |
| **Mobile Cloud Build** | Expo EAS Build — Free (`$0/tháng`)     | **30 builds/tháng** (`15 Android + 15 iOS`), timeout 45 phút/build, low-priority queue, remote keystore do EAS quản lý. Dự án **chỉ build Android** (`.apk` + `.aab`); iOS chưa build do yêu cầu Apple Developer (\$99/năm).                                                           | [Expo EAS Pricing](https://expo.dev/pricing)                                                                                                                                                  |
| **Error Tracking**     | Sentry Developer — Free (`$0/tháng`)   | **5,000 errors/tháng**, `1` user, giữ dữ liệu `30` ngày, tự rơi event khi hết quota (không phát sinh phí vượt mức).                                                                                                                                                                    | [Sentry Pricing](https://sentry.io/pricing/)                                                                                                                                                  |

### 2. Container Non-Root & Migration Strategy

- `apps/api/Dockerfile` build multi-stage trên `node:24-bookworm-slim` và chạy bằng user không phải root (**`USER node`**, UID `1000`).
- Vì **Render Free không hỗ trợ `preDeployCommand`** (chỉ có từ gói trả phí), `apps/api/docker-entrypoint.sh` chạy `prisma migrate deploy` (qua `DIRECT_DATABASE_URL` không qua pooler) **lúc container khởi động** khi `RUN_MIGRATIONS_ON_BOOT=true` — an toàn tuyệt đối với mô hình **đúng 1 instance**. Khi nâng cấp lên trả phí / `>= 2` replica, đặt `RUN_MIGRATIONS_ON_BOOT=false` và chuyển `prisma migrate deploy` lên bước pre-deploy của nền tảng.

### 3. Định cỡ Argon2id & Kết quả đo thật trên container `512 MB RAM / 0.1 CPU` (`2026-12-08`)

- Mặc định của thư viện `argon2` (`64 MiB`) dễ gây OOM trên container `512 MB RAM` khi có nhiều request đăng nhập đồng thời. Dự án chọn cấu hình khuyến nghị OWASP: **`type = argon2id`, `memoryCost = 19456` KiB (~19 MiB), `timeCost = 2`, `parallelism = 1`**.
- **Kết quả đo thực tế** trên Docker image `expense-api:ci` chạy với `--memory=512m --memory-swap=512m --cpus=0.1` (`REDIS_URL=""`, `TRUST_PROXY_HOPS=1`, Postgres 16):
  - **Cold boot (gồm `prisma migrate deploy`):** ~**43 giây** (`readyAfterChecks=43`).
  - **`POST /auth/register`:** **520 ms**.
  - **5 lần `POST /auth/login` tuần tự:** `[783, 594, 506, 401, 494]` ms (trung vị **506 ms**, cao nhất **783 ms**).
  - **4 request `POST /auth/login` đồng thời (4 tài khoản khác nhau):** tổng thời gian tường **2409 ms**, cả 4 trả `200`.
  - **Bộ nhớ đỉnh quan sát qua `docker stats`:** **`145 MiB / 512 MiB` (`28.32%`)**, **`OOMKilled = false`**.
- Nhờ tốc độ chấp nhận được (~0.5–0.8s/login trên 0.1 CPU) kết hợp giới hạn **5 lần / phút theo tài khoản** (`LoginAccountThrottlerGuard`) và **10 lần / phút theo IP thật** (`TRUST_PROXY_HOPS=1`), hệ thống vừa kháng brute-force phân tán vừa an toàn bộ nhớ.

## Đánh đổi

- Bộ đếm rate limit trong RAM sẽ reset mỗi khi container free-tier ngủ dậy hoặc redeploy, và không chia sẻ giữa nhiều replica (khắc phục tức thì bằng cách cấp `REDIS_URL`).
- Render Free khiến request đầu tiên sau 15 phút nhàn rỗi chậm ~1 phút: client mobile đặt request timeout `65_000 ms` trong `createHttpSyncApi` cùng backoff mũ để đồng bộ tự hồi phục êm mà không làm gián đoạn thao tác offline.
