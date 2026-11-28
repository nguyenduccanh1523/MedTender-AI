# Bước 08 · Bản chốt phân tích, hàng đợi và tiến độ

Analyst mở **Hồ sơ thầu → Phân tích**, chọn lot, một checklist đã trích xuất và các phiên bản catalog áp dụng cho từng dòng hàng. Khi xác nhận, hệ thống chốt dữ liệu và tạo tác vụ chuẩn bị bộ cặp. **Sẵn sàng đối chiếu** nghĩa là worker đã chuẩn bị xong bộ cặp. Bước 09 sẽ dùng bộ cặp này để đánh giá mức đáp ứng và kiểm tra bằng chứng.

## Một ví dụ để đọc theo code

Lot gồm dòng 01 là máy theo dõi, dòng 02 là phụ kiện. Checklist có 2 yêu cầu cấp lot, 4 yêu cầu riêng của máy và 1 yêu cầu riêng của phụ kiện. Bạn gán 3 phiên bản sản phẩm cho máy và 2 phiên bản cho phụ kiện.

| Dòng hàng | Yêu cầu áp dụng cho mỗi phiên bản | Số phiên bản | Số cặp |
| --- | ---: | ---: | ---: |
| Máy theo dõi | 2 + 4 | 3 | 18 |
| Phụ kiện | 2 + 1 | 2 | 6 |
| **Tổng** | | | **24** |

Yêu cầu chung `LOT_GLOBAL` áp dụng cho mỗi ứng viên. Yêu cầu của một item chỉ ghép với ứng viên được gán cho item đó. Bạn có thể chọn riêng dòng máy nếu muốn chuẩn bị 18 cặp. Mỗi dòng nhận tối đa 10 ứng viên và mỗi run tối đa 50 lượt gán, 2.000 yêu cầu, 10.000 cặp và 8 MiB dữ liệu đã chốt. Backend tự tính lại tất cả giới hạn khi xác nhận.

## Luồng từ giao diện tới worker

```mermaid
sequenceDiagram
  actor A as Analyst
  participant F as Next.js
  participant N as NestJS API
  participant P as Supabase PostgreSQL
  participant R as Redis BullMQ
  participant W as NestJS Worker
  A->>F: Chọn checklist và ứng viên theo dòng
  F->>N: POST /analyses/preview
  N->>P: Kiểm quyền, đọc phiên bản và bản hiệu chỉnh
  N-->>F: Số cặp mỗi dòng, giới hạn, previewHash
  F->>N: POST /analyses cùng Idempotency-Key
  N->>P: Commit run, bản chốt, job, khóa và outbox
  N-->>F: ID run và job đang chờ
  W->>P: Relay nhận quyền gửi mục outbox
  W->>R: Gửi jobId, organizationId, attempt
  R->>W: Giao tác vụ
  W->>P: Nhận lease, đọc và xác minh bản chốt
  W->>P: Commit bộ cặp và READY nếu chưa hủy
  N-->>F: SSE báo có thay đổi
  F->>N: GET danh sách, chi tiết hoặc job theo quyền
```

Cùng một repository có Next.js ở `fe/`, backend NestJS ở `be/api/`, worker NestJS ở `be/worker/` và FastAPI ở `ai/`. Hai tiến trình NestJS chạy riêng và chia sẻ kiểu dữ liệu Prisma. FastAPI tiếp tục đọc tài liệu và trích xuất checklist ở bước 06–07. Bước 08 chỉ cần dữ liệu đã có và hoàn thành trong NestJS.

## Cách bản chốt giữ đúng dữ liệu

- `prepareAnalysis` kiểm checklist hoàn tất và thuộc đúng hồ sơ, lot. Nó xác minh ứng viên đang xuất bản trong catalog của tổ chức và tài liệu nguồn đã sẵn sàng, xác nhận quyền sử dụng và qua kiểm tra file hiện hành.
- Bản chốt chứa phiên bản tài liệu, checksum, nguồn trích và locator, yêu cầu gốc và quy tắc hiện hành, ID bản hiệu chỉnh, phiên bản sản phẩm và thông số, chính sách thẩm định và bằng chứng, cùng cấu hình xử lý. Bước 08 lưu `matchingModel: null` vì giai đoạn chuẩn bị cặp chưa chạy model.
- `previewHash` là SHA-256 của JSON đã chuẩn hóa thứ tự key. Nếu người khác hiệu chỉnh checklist hoặc đổi phiên bản khiến dữ liệu khác lúc xem trước, API trả `409` để Analyst kiểm tra lại. Khi mở kết quả cũ, hệ thống đọc snapshot đã lưu kể cả khi catalog có phiên bản mới.
- Cùng một `Idempotency-Key` trong cùng tổ chức và cùng người tạo, gửi lại đầu vào tương đương trả về run cũ. Dùng khóa đó cho dữ liệu khác trả `409`. API dùng khóa advisory theo transaction để hai request đồng thời gặp cùng một bản ghi, có ràng buộc duy nhất tại DB. FE giữ nguyên khóa nếu gửi lại sau lỗi mạng khi hộp xác nhận còn mở.

## Tác dụng của từng phần dữ liệu

| Bảng | Vai trò |
| --- | --- |
| `analysis_runs` | Snapshot, hash, lot, checklist và số cặp đã chốt |
| `analysis_input_documents`, `analysis_candidates` | Khóa ngoại giữ phiên bản nguồn và ứng viên trong đúng tổ chức |
| `analysis_jobs` | Trạng thái, stage, lượt thử, lease, cờ hủy và bộ cặp theo nhóm |
| `analysis_request_keys` | Phạm vi chống ghi trùng theo tổ chức, người tạo, khóa |
| `analysis_outbox` | Việc cần gửi tới Redis, thời điểm gửi và lease của relay |

API ghi sáu phần dữ liệu trên cùng nhật ký thao tác trong một transaction. Run và job chỉ có hiệu lực khi toàn bộ transaction thành công. Relay đọc các mục chưa gửi hoặc cần gửi lại bằng `FOR UPDATE SKIP LOCKED`. Redis nhận định danh và số lượt, còn PostgreSQL giữ dữ liệu nghiệp vụ. Nếu gửi Redis lỗi, relay thử lại. Nếu job bị mất sau khi Redis đã nhận, relay đối chiếu trạng thái PostgreSQL và có thể gửi lại.

## Worker, retry và hủy

1. Worker chỉ nhận job đúng tổ chức, đúng số lượt, đã đến giờ và chưa bị hủy. Nó gắn một token lease rồi xác minh hash của snapshot.
2. Worker tạo bộ cặp theo nhóm. Mỗi nhóm giữ ID dòng, danh sách ID yêu cầu áp dụng và ID phiên bản sản phẩm. Nhân hai tập trong cùng nhóm cho ra các cặp của bước 09.
3. Khi đổi stage hoặc ghi bộ cặp, worker kiểm lại token, hạn lease và cờ hủy. Delivery lặp hoặc worker đã hết lease không thể ghi đè kết quả.
4. Lỗi tạm thời đưa job về hàng đợi, giãn thời gian theo cấp số nhân và cộng jitter, tối đa 3 lượt. Lease hết hạn khi worker dừng cũng được relay phát hiện. Snapshot sai hash đưa job sang `FAILED`.
5. Hủy khi `QUEUED` làm job dừng ngay. Hủy khi `RUNNING` đặt cờ `cancelRequestedAt` và worker chuyển `CANCELLED` ở checkpoint kế tiếp. Snapshot còn nguyên để tra lại.

## Quyền và cập nhật giao diện

- **Analyst** tạo run và có thể hủy run do mình tạo. **Bid Manager** có thể hủy job trong tổ chức để điều phối. Các role khác xem theo membership và quyền dữ liệu. Viewer không thấy run có nguồn đang phân loại `RESTRICTED`.
- Tab **Phân tích** chỉ tải dữ liệu khi mở. Form lưu tạm kết quả tìm catalog trong lúc thiết lập. Màn hình giữ lịch sử đang xem trong lúc cập nhật và tải bản tóm tắt snapshot theo yêu cầu.
- SSE phát tín hiệu khi trạng thái thay đổi. FE đọc lại API bằng session JWT trong cookie. Khi mất stream, FE polling khoảng 3 giây nếu có job đang chạy, khoảng 15 giây nếu đang rảnh. Stream tự nối lại và API xác thực lại phiên.
- Trang **Hoạt động** hiển thị số hồ sơ, số run, đang xử lý, sẵn sàng và lỗi trong đúng tổ chức. Chỉ số **Chờ thẩm định** hiện là 0 vì chưa có trạng thái đưa vào quy trình review.

## Đọc code theo thứ tự

| File | Điểm cần đọc |
| --- | --- |
| [analysis-snapshot.ts](../../be/api/src/modules/analysis/analysis-snapshot.ts) | Xác minh tenant, chốt phiên bản, tính cặp, tạo hash |
| [analysis.service.ts](../../be/api/src/modules/analysis/analysis.service.ts) | `create` và `dashboard` |
| [migration.sql](../../be/database/prisma/migrations/20261125000000_analysis_jobs/migration.sql) | RLS, khóa ngoại ghép, index theo trạng thái và outbox |
| [analysis-outbox.ts](../../be/worker/src/orchestrators/analysis-outbox.ts) | Gửi sau commit và lưu thời điểm gửi lại |
| [analysis-processor.ts](../../be/worker/src/orchestrators/analysis-processor.ts) | Lease, xác minh hash, tạo bộ cặp và checkpoint hủy |
| [realtime.module.ts](../../be/api/src/modules/realtime/realtime.module.ts) | SSE trong phạm vi tổ chức |
| [analysis-setup.tsx](../../fe/src/features/analysis/analysis-setup.tsx) | Gán ứng viên theo dòng và xem trước |
| [analysis-workbench.tsx](../../fe/src/features/analysis/analysis-workbench.tsx) | Lịch sử, tiến độ và theo dõi hủy |

## Chạy và thử

Chạy từ thư mục gốc. Local app dùng cùng một `.env` với Supabase. Redis dùng Docker. PostgreSQL trong Docker chỉ phục vụ tích hợp.

```bash
pnpm -C be infra:up
pnpm -C be db:deploy
pnpm -C be db:generate
pnpm -C be dev:api
```

Mở terminal riêng cho `pnpm -C be dev:worker` và `pnpm -C fe dev`. Chạy thêm `pnpm -C be dev:ai` nếu muốn đọc tài liệu hoặc tạo checklist mới.

1. Dùng **Bid Manager** tạo hồ sơ, lot và dòng hàng. Dùng **Catalog Manager** tạo và xuất bản ít nhất một phiên bản sản phẩm.
2. Dùng **Analyst** mở hồ sơ, liên kết tài liệu và tạo checklist tại **Yêu cầu kỹ thuật**. Sau khi trích xuất hoàn tất và kiểm nguồn, mở **Phân tích → Lần phân tích mới**.
3. Chọn lot và checklist, gán ứng viên, bấm **Kiểm tra số cặp** rồi **Tạo lần phân tích**. Mở **Xem bản chốt** khi tiến độ chuyển **Sẵn sàng đối chiếu**. Mở **Hoạt động** để xem số liệu toàn tổ chức.
4. Dùng **Viewer** mở hồ sơ để kiểm quyền xem. Nếu muốn kiểm hủy khi đang chờ, dừng worker local trước lúc tạo run để job ở hàng đợi.

Tích hợp local dùng `pnpm -C be infra:test-db:up`, `pnpm -C be db:test:deploy` và `pnpm -C be test:db`. Các ca bước 08 tạo fixture trong DB Docker rồi dọn sau test. [Test backend](../../be/api/test/integration/analysis-step8.test.ts) · [Test giao diện](../../fe/tests/analysis-workbench.test.tsx)

## Câu hỏi ôn phỏng vấn

- **Sao không gọi Redis trực tiếp giữa transaction?** Redis có thể nhận trước khi PostgreSQL commit, hoặc PostgreSQL commit trong lúc Redis lỗi. Ghi outbox cùng job giúp có một việc gửi lại bền vững.
- **Idempotency key và snapshot hash giải quyết hai việc gì?** Key nhận diện một lần bấm gửi và các lần gửi lại của nó. Hash phát hiện đầu vào đổi sau lúc xem trước và giúp worker xác minh bản chốt.
- **BullMQ giao trùng thì PostgreSQL giữ đúng kết quả thế nào?** Worker phải nhận được lease đúng lượt. Lệnh ghi cuối kiểm token, hạn lease và cờ hủy trong chính điều kiện update.
- **Sao SSE chỉ gửi tín hiệu?** API đọc dữ liệu vẫn kiểm quyền theo session và tenant. FE có thể reconnect hoặc polling mà vẫn lấy cùng nguồn trạng thái.
