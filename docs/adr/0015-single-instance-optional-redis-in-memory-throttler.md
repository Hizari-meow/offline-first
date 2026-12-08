# ADR-0015: Triển khai Production đơn instance — Redis tùy chọn & In-Memory Throttler Fallback

- **Trạng thái:** Proposed
- **Ngày:** 2026-12-08
- **Người quyết định:** Project Owner & Architect (chờ duyệt trước khi triển khai Giai đoạn 7)
- **Liên quan:** [ADR-0002](0002-redis-role-rate-limiting.md), [ADR-0011](0011-redis-outage-rate-limit-policy.md)

## Bối cảnh

Theo `ADR-0002`, Redis chỉ đóng duy nhất vai trò lưu bộ đếm rate limiting phân tán cho NestJS `@nestjs/throttler` (`user_sync_counters`, `refresh_tokens` và toàn bộ dữ liệu nghiệp vụ đều nằm trong PostgreSQL). Khi đưa backend lên môi trường thật ở Giai đoạn 7 với quy mô portfolio / dự án cá nhân (`1` instance API chạy trên nền tảng miễn phí hoặc rẻ nhất), việc bắt buộc phải thuê thêm dịch vụ Managed Redis riêng phát sinh chi phí hoặc thêm một thành phần dễ "ngủ" / giới hạn số command miễn phí.

## Các lựa chọn đã cân nhắc

1. **Lựa chọn A — Luôn dùng Managed Redis ngoài (ví dụ Upstash Redis Free):**
   - _Ưu điểm:_ Giữ nguyên cơ chế phân tán khi sau này bật >= 2 instance API, tách rời trạng thái khỏi process Node.js.
   - _Nhược điểm:_ Tốn thêm tài khoản/dịch vụ thứ 3 phải quản trị token/TLS (`rediss://`), chịu giới hạn quota/latency mạng bổ sung tới Redis cho mọi request `/auth/*` và `/sync/*`.
2. **Lựa chọn B — Làm `REDIS_URL` tùy chọn khi chạy 1 instance, fallback về In-Memory Throttler giới hạn dung lượng (Khuyến nghị cho Giai đoạn 7 đơn instance):**
   - _Cơ chế:_ Nếu `REDIS_URL` được khai báo, dùng `RedisThrottlerStorage` như hiện tại (`ADR-0002` + fail-open `ADR-0011`). Nếu `REDIS_URL` để trống trên bản deploy 1 instance, sử dụng bộ giới hạn trong RAM (`ThrottlerStorageService` có giới hạn key tối đa / LRU TTL để không rò rỉ bộ nhớ), đồng thời vẫn giữ khả năng bật lại Redis bất kỳ lúc nào chỉ bằng cách gắn `REDIS_URL` trong env.
   - _Ưu điểm:_ Chi phí \$0 cho Redis ở giai đoạn 1 instance, giảm 1 network hop trên mỗi request auth/sync, đơn giản hóa vận hành và không tạo điểm lỗi phụ khi triển khai free-tier.
   - _Nhược điểm:_ Bộ đếm rate limit bị reset mỗi khi container khởi động lại hoặc thức dậy sau sleep (chấp nhận được ở quy mô portfolio 1 instance). Không dùng cho mô hình nhiều hơn 1 instance vì mỗi instance sẽ đếm riêng rẽ.

## Đề xuất quyết định

Chọn **Lựa chọn B**: giữ nguyên thiết kế `RedisThrottlerStorage` sẵn có khi cấu hình `REDIS_URL`, và hỗ trợ vận hành **không cần Redis (`REDIS_URL` tùy chọn → In-Memory Throttler Fallback)** khi deploy production **đúng 1 API instance** ở Giai đoạn 7. Nếu nâng lên `>= 2` replica trong tương lai, bắt buộc cung cấp `REDIS_URL`.
