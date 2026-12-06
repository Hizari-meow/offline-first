# ADR-0002: Vai trò của Redis trong hệ thống (Chỉ dùng cho Rate Limiting phân tán, thêm ở Giai đoạn 3)

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-05 (cập nhật 2026-12-06)
- **Người quyết định:** Tech Lead / Architect, Backend Engineer & Project Owner

## Bối cảnh

`docker-compose.yml` trong tài liệu gốc khai báo cả PostgreSQL và Redis (mục A2, C3 trong `docs/system-design.md`). Nếu không phân định rõ ranh giới ngay từ đầu, lập trình viên dễ dùng nhầm Redis cho dữ liệu cần tính ACID (như `server_version` counter hoặc `refresh_tokens`), đồng thời việc bật sẵn container Redis ở Giai đoạn 0–2 khi chưa có code nào dùng là dư thừa và dễ xung đột cổng dev (`6379`).

## Các lựa chọn đã cân nhắc

1. **Bật sẵn Redis trong `docker-compose.yml` từ Giai đoạn 0:** Dễ gây xung đột cổng cục bộ cho dịch vụ chưa hề được kết nối trong Giai đoạn 0–2.
2. **Bỏ Redis khỏi `docker-compose.yml` trong Giai đoạn 0–2, thêm lại ở Giai đoạn 3 và khóa chặt vai trò:** Giữ môi trường dev tối giản đúng nhu cầu từng giai đoạn, tránh code/dịch vụ chết.

## Quyết định

- **Giai đoạn 0–2:** Bỏ dịch vụ `redis` khỏi `docker-compose.yml` (chỉ giữ `postgres:16-alpine`) và chưa cài `ioredis` trong `apps/api`.
- **Giai đoạn 3:** **Thêm lại `redis` (`redis:7-alpine` kèm healthcheck) vào `docker-compose.yml`** khi triển khai rate limiting phân tán cho API.
- **Vai trò duy nhất của Redis:** Lưu trữ bộ đếm **rate limiting phân tán** (qua `@nestjs/throttler` / `ioredis`) cho các endpoint nhạy cảm (`/auth/login`, `/auth/register`, `/auth/refresh`, `/sync/push`, `/sync/pull`) bắt đầu từ Giai đoạn 3–4 (và cache không-nguồn-sự-thật nếu cần sau này).
- **Tuyệt đối không dùng Redis** để lưu `user_sync_counters` (phải nằm trong PostgreSQL để khóa hàng `FOR UPDATE` cùng transaction push) hay `refresh_tokens` (cần khóa ngoại và atomic rotation cùng transaction PostgreSQL).

## Đánh đổi

- Sẽ có một bước nhỏ cập nhật lại `docker-compose.yml` và `.env.example` ở đầu Giai đoạn 3 để thêm lại Redis. Đổi lại, Giai đoạn 0–2 sạch hoàn toàn, không chạy hạ tầng thừa.
