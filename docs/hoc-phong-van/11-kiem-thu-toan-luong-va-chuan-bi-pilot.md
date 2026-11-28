# Bước 11 · Kiểm thử toàn luồng và chuẩn bị pilot

## Luồng cần đọc trước

```mermaid
flowchart LR
  C[Chromium] --> F[Next.js]
  F --> N[NestJS API]
  N --> P[(PostgreSQL + RLS)]
  N --> V[(Vault)]
  W[Worker NestJS] --> P
  W --> V
  W --> R[(Redis / BullMQ)]
  W --> A[FastAPI]
  N -. probe .-> A
  N -. scan upload .-> S[ClamAV khi bật pilot]
```

Trong bài test, Bid Manager đăng nhập và chọn tổ chức, tạo hồ sơ, lot, dòng hàng hóa và tải XLSX nhãn `CONFIDENTIAL`. Catalog Manager tạo phiên bản catalog với chứng cứ 220 V. Analyst trích xuất điều kiện tối thiểu 200 V và chạy so sánh. Matcher dùng chứng cứ gắn với phiên bản catalog để trả `PASS`. Reviewer đọc đối chiếu và duyệt. Bid Manager tải PDF và XLSX. Test đọc các sheet, kết quả và vị trí chứng cứ. Tài khoản BID_MANAGER có membership ở cả hai tổ chức, nên phép thử sai tenant kiểm tra được cả ràng buộc theo hồ sơ trong một phiên hợp lệ. [Test Playwright](../../fe/e2e/pilot-workflow.spec.ts)

## Kiến trúc repo và tiến trình

| Phần | Nhiệm vụ | File bắt đầu đọc |
| --- | --- | --- |
| FE | Giao diện, proxy `/api/v1`, giữ cookie theo cùng origin | [next.config.ts](../../fe/next.config.ts) |
| API | JWT, membership, upload, lưu snapshot và policy, tạo yêu cầu duyệt | [AppModule](../../be/api/src/app.module.ts) |
| Worker | Nhận hoặc claim job, đọc snapshot, áp dụng retry/cancel, lưu kết quả | [AnalysisProcessor](../../be/worker/src/orchestrators/analysis-processor.ts) |
| FastAPI | Parse, OCR, trích xuất, matching và dựng báo cáo | [FastAPI entrypoint](../../ai/app/main.py) |
| Hạ tầng | Build độc lập, secrets, mạng và các bước khởi động | [Compose](../../be/infra/compose.staging.yaml) |

NestJS và Python chạy ở hai tiến trình. NestJS sở hữu auth, phân quyền và mutation. FastAPI nhận đầu vào đã được worker xác minh và chỉ giao tiếp với caller nội bộ. Kết quả của parser và matcher đi qua kiểm tra schema và kiểm tra nguồn trước khi worker lưu vào DB. BullMQ giúp nhận job chạy lại sau sự cố. PostgreSQL giữ outbox và trạng thái nghiệp vụ để worker có thể tiếp tục sau khi Redis hồi phục.

## Hai lỗi được tìm thấy khi chạy giống staging

- Upload XLSX bị từ chối vì file tạm tên `upload` thiếu định dạng mà openpyxl cần khi mở theo đường dẫn. API parser hiện chọn phần mở rộng từ MIME đã qua allow-list. Tên người dùng nhập không tham gia tạo đường dẫn. Test mới gửi file XLSX qua route FastAPI và kiểm tra cả subprocess. [Mã parser](../../ai/app/api/routes/parse.py), [test parser](../../ai/tests/test_document_parser.py)
- Test SSE dùng một hạn chờ ba giây cho phép đọc stream. Nếu đợi `app.close()` xong mới đọc EOF, thời gian dọn các kết nối keep-alive khác có thể làm timeout dù stream đã đóng đúng. Test hiện đọc EOF đồng thời với shutdown, rồi đợi shutdown hoàn thành trước khi dọn dữ liệu. [Test SSE](../../be/api/test/integration/analysis-step8.test.ts)

## Cách đánh giá ở bước 11

| Phép thử | Điều cần chứng minh |
| --- | --- |
| Fresh deploy và nâng cấp | Cài mới được từ migration đầu. DB cũ vẫn giữ dữ liệu sau migration mới |
| Hai tenant | Membership hợp lệ chỉ cho truy cập tài nguyên trong scope |
| Retry/cancel | Giao lại cùng job không ghi trùng, job đã hủy không commit kết quả dở |
| Evidence | So khớp có nguồn đúng model, đúng phiên bản, đúng vị trí. Kết quả không có chứng cứ được yêu cầu xác minh |
| Phục hồi | Bản DB và file chụp cùng một mốc, báo cáo khôi phục có cùng checksum và kích thước |
| CI | Contract sinh lại trùng bản lưu. Xây dựng, test và security scan là điều kiện của release |

Kết quả benchmark synthetic chạy ba lần trên máy local gồm PDF chữ 30 trang (trung vị 0,429 giây), XLSX 500 hàng (0,030 giây) và matcher 10.000 cặp (0,128 giây). Đây là thời gian của công đoạn Python, chưa tính upload, network, queue, OCR scan nhiều trang hoặc thời gian chờ Reviewer. [Code benchmark](../../be/infra/staging/benchmark.py)

## Ôn phỏng vấn

**Liveness và readiness khác nhau thế nào?** Liveness cho biết tiến trình còn trả lời. Readiness quyết định có chuyển traffic vào tiến trình hay chưa, dựa trên dependency cần cho request hoặc job. Redis gián đoạn thì API có thể sống, readiness phản ánh dependency đang lỗi, và cache có thể tái kết nối khi Redis trở lại.

**Tại sao dùng role migration riêng?** Migration cần DDL. API/worker chỉ dùng runtime role theo quyền được cấp. Tenant context được đặt trong transaction để pool không giữ lại scope của request trước. Kiểm thử với hai tenant phát hiện lỗi ở cả lớp service lẫn RLS.

**Tại sao backup PostgreSQL thôi chưa đủ?** DB chứa metadata, audit, kết quả và khóa object. Báo cáo cần bytes của file. Restore phải cùng mốc dữ liệu và kiểm tra hash sau khi giải nén, nếu không màn hình có thể báo đã duyệt nhưng tải file lỗi.

**Rollback và restore dùng khi nào?** Rollback đổi bộ image khi phiên bản cũ đọc được schema mới. Restore đưa cả DB và kho file về một mốc đã chụp. Trước khi restore cần xác nhận mất bao nhiêu cập nhật và quyền phê duyệt.

**Tại sao matcher nhanh chưa chứng minh hệ thống nhanh?** Thời gian toàn luồng còn phụ thuộc dung lượng file, OCR, Redis backlog, DB và chờ người duyệt. So sánh p95 API, queue depth và số job lỗi giúp tìm tầng đang làm chậm hệ thống. [Runbook pilot](../PILOT_RUNBOOK.md)
