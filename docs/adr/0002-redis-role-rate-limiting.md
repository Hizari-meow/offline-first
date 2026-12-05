# ADR-0002: Vai trò của Redis trong hệ thống (Chỉ dùng cho Rate Limiting phân tán)

- **Trạng thái:** Accepted
- **Ngày:** 2026-12-05
- **Người quyết định:** Tech Lead / Architect, Backend Engineer & Project Owner

## Bối cảnh

`docker-compose.yml` của dự án khai báo cả PostgreSQL và Redis (mục A2, C3 trong `docs/system-design.md`). Nếu không phân định rõ ranh giới ngay từ Giai đoạn 0, lập trình viên rất dễ dùng nhầm Redis để lưu dữ liệu cần tính ACID (như `server_version` counter hoặc `refresh_tokens`), gây lệch trạng thái với PostgreSQL.

## Các lựa chọn đã cân nhắc

1. **Bỏ Redis khỏi `docker-compose.yml` ở Giai đoạn 0:** Giảm một container lúc mới khởi tạo nhưng sau này phải sửa lại hạ tầng local và CI khi triển khai Giai đoạn 3 (rate limit auth/sync).
2. **Giữ Redis trong `docker-compose.yml` và giới hạn ranh giới sử dụng:** Dựng sẵn hạ tầng chuẩn ngay từ Giai đoạn 0, đồng thời chỉ cài client `ioredis` vào `apps/api` khi bắt đầu Giai đoạn 3 để không tạo dependency/code chết ở Giai đoạn 0–2.

## Quyết định

- Giữ dịch vụ `redis` (`redis:7-alpine` kèm healthcheck) trong `docker-compose.yml` ngay từ Giai đoạn 0.
- **Vai trò duy nhất của Redis:** Lưu trữ bộ đếm **rate limiting phân tán** (qua `@nestjs/throttler` / `ioredis`) cho các endpoint nhạy cảm (`/auth/login`, `/auth/register`, `/auth/refresh`, `/sync/push`, `/sync/pull`) bắt đầu từ Giai đoạn 3–4 (và cache không-nguồn-sự-thật nếu cần sau này).
- **Tuyệt đối không dùng Redis** để lưu `user_sync_counters` (phải nằm trong PostgreSQL để khóa hàng `FOR UPDATE` cùng transaction push) hay `refresh_tokens` (cần khóa ngoại và atomic rotation cùng transaction PostgreSQL).
- Ở Giai đoạn 0–2, `apps/api` **chưa** cài `ioredis` để giữ dependency tối giản và sạch sẽ.

## Đánh đổi

- Chạy thêm một container `redis:7-alpine` nhẹ (~nhài chục MB RAM) ở môi trường dev. Đổi lại, hạ tầng Docker ổn định xuyên suốt từ Giai đoạn 0 đến khi deploy và tránh được lỗi thiết kế dùng nhầm Redis làm nguồn sự thật.
