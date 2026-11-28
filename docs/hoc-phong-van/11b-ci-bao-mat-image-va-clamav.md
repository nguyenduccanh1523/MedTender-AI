# Bước 11b · CI, bảo mật image và ClamAV

## CI và kiểm tra bảo mật image

GitHub Actions chạy build, lint, typecheck, test API, worker, FE, AI và test tích hợp PostgreSQL/Redis. Job diễn tập dựng môi trường Docker riêng, dùng tài khoản tổng hợp, chạy ClamAV, Playwright, migration nâng cấp và khôi phục. Cuối job, Trivy quét image ở mức HIGH/CRITICAL. Một thay đổi có thể qua kiểm thử chức năng và vẫn bị chặn ở cổng bảo mật. [Workflow](../../.github/workflows/pilot-checks.yml)

Lần chạy CI đầu phát hiện React lên lịch cập nhật sau khi môi trường jsdom của test quyền workspace đã bị hủy. Bài test giờ đợi danh sách hồ sơ tải xong với từng role, rồi gọi cleanup để unmount component. Khi đọc kiểu lỗi này, kiểm tra component còn cập nhật state hoặc giữ timer sau khi bài test kết thúc. [Test phân quyền](../../fe/tests/workspace-permissions.test.tsx)

Các image ứng dụng dùng Alpine 3.24. Image AI giữ Python 3.12 và cài OCR tiếng Việt/Anh. Build cập nhật gói hệ thống và bỏ công cụ cài package khỏi image chạy ứng dụng. Migration dùng Prisma CLI từ dependency đã khóa. Khi đổi hệ điều hành, kiểm tra thêm thư viện native của Next.js, Prisma, PDFium và Tesseract. [Dockerfiles](../../be/infra/images)

## Upload đi qua ClamAV thế nào?

1. Backend xác thực người dùng, membership, token tải lên, kích thước và SHA-256. Kho chỉ phục vụ nội dung theo quyền của tổ chức.
2. Khi gọi hoàn tất upload, backend kiểm tra định dạng rồi gửi bytes qua giao thức INSTREAM. ClamAV chỉ nhận kết nối từ mạng Docker dành cho scanner.
3. Khi ClamAV xác nhận sạch, API chuyển file sang `CLEAN` và tạo job parser trong transaction. Khi ClamAV đánh dấu file, API chuyển sang `QUARANTINED`, ghi sự cố và chặn tải cũng như đọc nguồn.
4. Khi ClamAV mất kết nối, API trả 503 và rollback transaction. File vẫn ở `PENDING`. Sau khi scanner khỏe, người dùng có thể gọi hoàn tất lại cho cùng upload.

Bài test dùng hai PDF tổng hợp. Một file đi qua hết parser. File còn lại được gắn một chữ ký thử trong database của ClamAV để diễn tập nhánh cách ly. File có chữ ký thử vẫn là PDF lành tính. Upload vẫn dùng SHA-256 để kiểm tra tính toàn vẹn. [.mjs diễn tập](../../be/infra/staging/clamav-drill.mjs), [ClamAV client](../../be/api/src/integrations/malware-scanner/clamav.ts)

## Ôn phỏng vấn

**Tại sao chạy scan trước parser?** Parser và OCR xử lý định dạng phức tạp. Chạy scan trước khi giao job giúp ngăn file đã bị đánh dấu đến parser. Cả worker, đọc nguồn và tải file đều kiểm tra trạng thái sạch ở điểm sử dụng.

**Khi scanner chết, vì sao transaction cần rollback?** Nếu đánh dấu hoàn tất và tiêu hao token trước khi scanner trả lời, người dùng có thể mắc kẹt với file chưa quét. Rollback giữ trạng thái chờ và cho phép thử lại cùng upload.

**Tại sao test dependency và quét image đều cần?** Audit của pnpm xem lockfile ứng dụng. Trivy xem các gói thật trong image, bao gồm gói Debian và công cụ cài sẵn. Luồng chạy được là bằng chứng chức năng. Báo cáo quét và cách xử lý từng finding là bằng chứng trước khi phát hành.

**Diễn tập TLS local chứng minh điều gì?** Nó xác nhận redirect HTTP, tên máy trong chứng chỉ, trình khách xác thực CA và luồng qua reverse proxy. Domain thật cần kiểm tra riêng chứng chỉ và gia hạn của hạ tầng đích. [Runbook](../PILOT_RUNBOOK.md)
