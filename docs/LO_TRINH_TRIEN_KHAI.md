# Lộ trình code MedTender AI

**Mục tiêu** — Hoàn thành P0 để một tổ chức có thể nhập hồ sơ, đối chiếu từng hạng mục với catalog, kiểm tra bằng chứng, duyệt độc lập và xuất báo cáo nội bộ.

**Kiến trúc** — FE gọi NestJS API qua contract OpenAPI. PostgreSQL là nguồn dữ liệu nghiệp vụ. Node worker điều phối BullMQ, gọi FastAPI theo từng stage và kiểm tra kết quả trước khi ghi. AI trả dữ liệu kèm nguồn. File gốc lưu riêng trong S3.

**Stack hiện có** — Next.js, React Query, Tailwind, NestJS, Prisma, PostgreSQL/pgvector, Redis/BullMQ, FastAPI/Pydantic, pnpm và uv.

**Nguồn** — [Nghiệp vụ §4–14 và §15.1–15.8](02_MedTender_AI_Requirement_Nghiep_vu_v1.1.docx) · [Database §3–16](03_MedTender_AI_Database_Architecture_v1.1.docx) · [Cấu trúc code §2–10](MedTender_AI_File_04_v1_1.docx) · [Vận hành §4–13](MedTender_AI_File_05_v1_1.docx).

Các đường dẫn mã nguồn bên dưới tính từ thư mục gốc. Các tên file, DTO hoặc endpoint chưa được tài liệu chốt được ghi như đề xuất triển khai. Các ô đã đánh dấu phản ánh phần nền và database đã kiểm tra local. Tick các ô còn lại khi có kết quả chạy tương ứng.

## Tài liệu học và ôn phỏng vấn

Lộ trình này dùng để theo dõi việc triển khai. Sau mỗi mốc có luồng nghiệp vụ, quyết định kỹ thuật hoặc xử lý AI quan trọng, cập nhật một bài Markdown riêng trong `docs/hoc-phong-van/` và gắn link tại bước tương ứng.

Bài học bám theo code và test đã có. Giải thích bài toán, luồng đầu vào đến đầu ra, file và hàm cần đọc, lý do chọn cách xử lý, lỗi hoặc trường hợp biên, cách kiểm thử và câu hỏi phỏng vấn có câu trả lời gợi ý. Phân biệt rõ phần đang chạy với phần dự kiến. Với mốc AI, ghi thêm dữ liệu đi qua từng công đoạn, điều kiện từ chối hoặc thiếu bằng chứng và cách đánh giá kết quả.

## Thứ tự thực hiện

| Bước | Phần | Cần xong | Đầu ra để chuyển bước |
| --- | --- | --- | --- |
| 00 | Nền dự án | — | FE, API, worker, AI và hạ tầng local chạy được |
| 01 | Database và tenant | 00 | Migration danh tính và test cách ly hai tổ chức |
| 02 | Đăng nhập và phân quyền | 01 | Đăng nhập, chọn tổ chức và chặn truy cập sai quyền |
| 03 | Tender, lot và item | 02 | Quản lý RFQ/E-HSMT và các dòng hàng hóa đúng lot |
| 04 | Catalog và phiên bản sản phẩm | 02 | Tạo, xuất bản và đọc các phiên bản catalog |
| 05 | Upload và phiên bản tài liệu | 03, 04 | Upload riêng tư, kiểm tra file, ghi nhận policy và phiên bản |
| 06 | Parser và OCR | 05 | PDF, scan, DOCX và XLSX có nội dung kèm vị trí nguồn |
| 07 | Trích xuất yêu cầu | 06 | Checklist theo item hoặc toàn lot, có lịch sử sửa |
| 08 | Analysis run và job | 07 | Snapshot, hạn mức so sánh, outbox, progress, retry và cancel |
| 09 | Matching và bằng chứng | 08 | Ma trận có kết quả và nguồn kiểm chứng được |
| 10 | Review và báo cáo | 09 | Duyệt độc lập, audit và xuất XLSX/PDF |
| 11 | Kiểm thử và triển khai pilot | 10 | Staging chạy hết luồng, kiểm tra bảo mật, backup và restore |

Bước 11 đã chạy diễn tập trên staging local. Mở pilot với dữ liệu thật còn phụ thuộc kết quả GO-01–GO-12. [Runbook pilot](PILOT_RUNBOOK.md)

## Quy tắc dùng chung

- API xác minh session, membership và role trước khi đọc hoặc ghi dữ liệu tổ chức. Bảng theo tenant dùng `organization_id`, khóa ngoại cùng tenant và RLS khi áp dụng. Dùng UUID, bảng `snake_case`, thời gian UTC và cursor cho danh sách.
- Public API dùng `/api/v1`. API nghiệp vụ theo tổ chức dùng `/api/v1/organizations/:orgId`. Khi đổi DTO, cập nhật contract bằng `pnpm -C be contracts:generate` và dùng lại types ở FE.
- Pin các phiên bản tài liệu, catalog, cấu hình, model và policy khi tạo run. Lưu bản sửa yêu cầu và override theo lịch sử. Job đi qua outbox trong cùng transaction với dữ liệu nghiệp vụ.
- External AI mặc định `OFF`. P0 chặn gửi tài liệu `CONFIDENTIAL` và `RESTRICTED`. Fixture dev và staging dùng dữ liệu tổng hợp hoặc được phép sử dụng.
- Hạn mức thử nghiệm P0 theo BRD gồm PDF tối đa 100 MB và 200 trang, DOCX 50 MB, XLSX 50 MB, 20 sheet và 10.000 hàng hữu ích. Mỗi tender tối đa 20 lot, 100 item và 2.000 yêu cầu. Mỗi item có 1–10 ứng viên, mỗi run tối đa 50 ứng viên và 10.000 cặp đủ điều kiện so sánh. Báo lỗi rõ khi vượt hạn mức.
- Mỗi bước bắt đầu bằng ca kiểm thử cần đạt. Sau khi code, chạy test đúng tầng và `pnpm -C be lint`, `pnpm -C be typecheck`, `pnpm -C be build` cho phần có thay đổi. Với DB, chạy `pnpm -C be db:validate` và `pnpm -C be db:test:deploy` trên PostgreSQL Docker kiểm thử riêng. Với queue, chạy `pnpm -C be test:redis` sau khi có Redis local. Xem lệnh cài và chạy ở [hướng dẫn local](README.md).

## Năm ca lỗi cần giữ trong bộ test

| Ca lỗi | Bước sở hữu | Kết quả mong đợi |
| --- | --- | --- |
| Connection pool tái sử dụng kết nối từ A cho B | 01 | Context A hết hiệu lực sau transaction |
| Parser trả OCR kém hoặc locator không mở được | 06, 09 | Gắn quality flag hoặc yêu cầu review |
| DB đã commit nhưng Redis gián đoạn | 08 | Relay phục hồi job từ outbox, giữ duy nhất kết quả nghiệp vụ |
| Policy bị thu hồi trước lúc gọi provider | 09 | 0 request gửi nội dung ra ngoài |
| Reviewer mất role ngay trước khi chốt | 10 | Transaction từ chối duyệt và báo cáo giữ trạng thái phù hợp |

## 00. Nền dự án

[Bài học 00 · Nền dự án và luồng khởi động](hoc-phong-van/00-nen-du-an-va-luong-khoi-dong.md)

- [x] Tạo `fe/`, `be/api/`, `be/worker/`, `ai/`, dependency FE/BE bằng pnpm và môi trường Python khóa phiên bản bằng uv.
- [x] Chạy health checks, FE trang chủ, worker kết nối Redis và sinh OpenAPI/types.
- [x] Kiểm tra PostgreSQL, Redis, S3Mock và migration bật `citext`, `vector`.
- [x] Chạy lại 14 test (10 test nền, 1 test tích hợp Redis và 3 test tích hợp PostgreSQL), lint, typecheck, build và smoke test local.

Phần nền đã được kiểm tra local. Kết nối Supabase cần điền `DATABASE_URL` và kiểm tra riêng bằng `pnpm -C be db:check`.

## 01. Database và cách ly tenant

[Bài học 01 · Database, RLS và cách ly tenant](hoc-phong-van/01-database-va-cach-ly-tenant.md)

**Đặt code tại** `be/database/prisma/schema.prisma`, `be/database/prisma/migrations/`, `be/api/src/database/tenant-transaction.ts` và `be/api/test/integration/tenant-isolation.test.ts`.

- [x] Viết test seed hai tổ chức A/B và hai membership. App role ở A đọc được A, đọc B trả rỗng, ghi với ID tổ chức B bị chặn. Trên cùng một connection, chạy transaction A rồi B rồi một transaction thiếu tenant để kiểm tra context đã được xóa.
- [x] Tạo migration cho `users` (global, email duy nhất không phân biệt hoa thường), `organizations` (slug duy nhất) và `organization_memberships` (duy nhất theo tổ chức và user, có role/status). Tách migration role khỏi runtime role. Runtime role có quyền tối thiểu và không là owner, superuser hoặc có `BYPASSRLS`.
- [x] Cấu hình Prisma Client và runtime `DATABASE_URL` riêng. Viết `withTenantTransaction(context, operation)` để đặt `app.org_id` bằng `set_config(..., true)` và chạy query trên cùng transaction. Dùng `USING` và `WITH CHECK` cho RLS của bảng có tenant. Bảo vệ tra cứu user global qua lớp identity.
- [x] Xác định đường tra membership trước khi có tenant context. Giới hạn truy vấn theo ID người dùng đã xác thực và chỉ cấp tenant context sau khi xác nhận membership còn hiệu lực. Kiểm tra bằng runtime role thật, kể cả lúc một membership bị vô hiệu hóa.
- [x] Chạy migration trên DB trống và trên DB đã có migration bật extension. Chạy bộ test riêng với `pnpm -C be test:db` trên PostgreSQL Docker local. Hoàn tất khi cả đọc, ghi và dùng lại connection đều cách ly đúng.

Đã kiểm tra migration nâng cấp và migration trên DB local mới với schema riêng. Ba test tích hợp xác minh cách ly đọc/ghi, tái sử dụng connection và membership bị thu hồi. Supabase là database mặc định khi phát triển local và cần URL của project để kiểm tra kết nối thật.

## 02. Đăng nhập, session và quyền tổ chức

[Bài học 02 · Đăng nhập, session và quyền tổ chức](hoc-phong-van/02-dang-nhap-session-va-quyen-to-chuc.md)

**Đặt code tại** `be/api/src/modules/identity/`, `be/api/src/modules/organizations/`, `be/api/src/common/http/`, `fe/src/app/(auth)/` và `fe/src/features/auth/`.

- [x] Viết test login đúng/sai, session hết hạn trả `401`, refresh rotation, logout thu hồi session, role thiếu quyền và user A đoán được org ID của B vẫn bị chặn.
- [x] Chọn cơ chế session trước khi viết DTO. Nếu tự quản auth, hash mật khẩu và lưu hash refresh token để rotation/revoke. BRD yêu cầu refresh/logout ở P0, còn DB đánh dấu `auth_sessions` P1. Với phương án tự quản, đưa bảng session tối thiểu vào P0 và ghi lại quyết định đó trong migration.
- [x] Xây login theo `POST /api/v1/auth/login`, đăng ký, refresh/logout và lấy danh sách tổ chức có membership. Gắn session guard và kiểm tra membership, role tại service trước khi thực hiện nghiệp vụ. Việc tạo tổ chức và membership OWNER đầu tiên cần một thao tác nguyên tử với quyền giới hạn.
- [x] Tạo trang đăng nhập/đăng ký, chọn tổ chức và layout `fe/src/app/(workspace)/[orgSlug]/`. UI có trạng thái hết phiên và từ chối quyền. Sinh lại contract và chạy test API/FE. Hoàn tất khi đổi `orgSlug` hoặc org ID thủ công không mở được dữ liệu khác.

- [x] Dùng access JWT trong cookie HttpOnly và refresh token xoay vòng. Tạo, thu hồi và nhận lời mời theo email với quyền OWNER/ADMIN.

[Bài học 02B · JWT và lời mời thành viên](hoc-phong-van/02b-jwt-va-loi-moi-thanh-vien.md)

Đã xác minh migration và luồng browser trên PostgreSQL Docker. Workspace hiển thị danh sách thành viên cho OWNER và ADMIN, với phân quyền kiểm tra tại BE. Supabase cần chuỗi kết nối PostgreSQL hợp lệ và migration tương ứng.

## 03. Tender, lot và item

[Bài học 03 · Tender, lot và dòng hàng hóa](hoc-phong-van/03-tender-lot-va-item.md)

**Đặt code tại** `be/api/src/modules/tenders/`, `be/api/src/modules/tender-items/`, migration DB và `fe/src/features/tenders/`.

- [x] Viết test một lot có nhiều item, hai lot có thể có cùng STT, trùng STT trong một lot bị chặn, FK khác tenant bị chặn và phân trang ổn định khi hai record cùng timestamp.
- [x] Tạo `tenders`, `tender_lots`, `tender_items` với composite FK theo tổ chức. Lưu `procurement_stage` theo `RFQ`, `FORMAL_TENDER`, `INTERNAL`, tách mã lot khỏi STT item.
- [x] Làm API tạo, đọc, sửa theo role, validate số lượng/đơn vị, thêm audit cho thay đổi nhạy cảm. Làm FE danh sách, chi tiết tender, form lot và bảng item. Giao diện mapping từ file nối ở bước 06–07.
- [x] Chạy test DB/API và kiểm tra tay việc tạo một RFQ có hai lot và nhiều item. Hoàn tất khi hiển thị đúng STT, số lượng, đơn vị và phạm vi truy cập theo tổ chức.

## 04. Catalog và phiên bản sản phẩm

[Bài học 04 · Catalog và phiên bản sản phẩm](hoc-phong-van/04-catalog-va-phien-ban-san-pham.md)

**Đặt code tại** `be/api/src/modules/catalog/`, migration DB và `fe/src/features/catalog/`.

- [x] Viết test trùng SKU active trong cùng tổ chức, tạo phiên bản v2 giữ nguyên v1, thông số mâu thuẫn giữ được hai nguồn, người thiếu quyền không xuất bản được phiên bản.
- [x] Tạo `products`, `product_versions`, `product_specifications`. Ghi version, model, fingerprint và nguồn của thông số. Phiên bản đã xuất bản chỉ được tham chiếu hoặc thay bằng một phiên bản mới.
- [x] Làm API tạo product/version và đọc một version theo ID. Làm FE danh sách, chi tiết, form thông số và lịch sử phiên bản. Thêm liên kết tới document version ở bước 05.
- [x] Kiểm tra product v1 và v2 hiển thị đúng giá trị theo từng ID, kể cả sau khi publish v2.

## 05. Upload, tài liệu và chính sách dữ liệu

**Đặt code tại** `be/api/src/modules/documents/`, `be/api/src/modules/ai-policies/`, `be/api/src/modules/legal-notices/`, `be/api/src/integrations/object-storage/`, `be/worker/src/outbox-relay/` và `fe/src/features/documents/`.

- [x] Kiểm tra định dạng, giới hạn upload, mã băm, chính sách nội bộ và việc gọi complete lặp.
- [x] Nối ClamAV và diễn tập cách ly trên staging Docker. Kiểm tra file sạch, file có chữ ký tổng hợp và phản ứng khi scanner dừng. [Bài học 11b](hoc-phong-van/11b-ci-bao-mat-image-va-clamav.md)
- [x] Tạo `file_assets`, `documents`, `document_versions`, liên kết tender/catalog và chính sách AI có version. Dùng bucket private. Cấp presigned URL có TTL theo quyền và object key do BE tạo. Ghi phân loại, xác nhận quyền sử dụng và phiên bản Terms/Privacy/AI notice đã chấp nhận. Hiển thị thông báo và xác nhận quyền xử lý trước khi upload.
- [x] Làm `POST …/documents/upload-intents` và `POST …/documents/:id/versions/complete`. API ghi job parser cùng transaction hoàn tất upload. Worker đọc queue bền vững trong PostgreSQL và chỉ chuyển phiên bản mới sang `READY` sau khi lưu kết quả parse.
- [x] Làm upload wizard có lỗi rõ ràng, trạng thái scan/parse và tải file bằng URL được cấp theo quyền. Hoàn tất khi test chứng minh request complete lặp chỉ tạo một phiên bản và một công việc nghiệp vụ.

## 06. Parser PDF, scan, DOCX và XLSX

[Bài học 06 · Parser, OCR và đối chiếu nguồn](hoc-phong-van/06-parser-ocr-va-doi-chieu-nguon.md)

**Đặt code tại** `ai/app/pipelines/documents/`, `ai/app/providers/ocr/`, `ai/app/api/routes/parse.py`, `be/contracts/json-schema/source-locator.schema.json`, `be/worker/src/stages/parse-document.stage.ts` và `fe/src/features/evidence-viewer/`.

- [x] Viết fixture PDF có text, PDF scan, DOCX có bảng và XLSX có ô gộp. Test cả file đặt mật khẩu, file malformed, OCR kém, sheet quá giới hạn và nội dung chứa prompt injection.
- [x] Thêm contract locator phân loại theo format. PDF có `pageIndex` từ 0 và bbox nếu có. DOCX có đoạn hoặc tọa độ bảng. XLSX có sheet và ô/range. Chỉ hiển thị số trang DOCX/XLSX khi có rendition mapping.
- [x] Làm parser từng format và OCR local. Cài binary Tesseract cùng gói ngôn ngữ cần dùng. Áp dụng giới hạn dung lượng, trang/hàng và tài nguyên giải nén. FastAPI nhận request nội bộ có service auth, trả schema đã validate và quality flags.
- [x] Worker xác minh kết quả, lưu pages/chunks và locator dưới document version đã pin. FE mở đúng trang, đoạn hoặc ô. Chạy `pnpm -C be test:ai` và test integration worker. Hoàn tất khi cả bốn fixture truy được về nguồn gốc.

## 07. Trích xuất yêu cầu và chỉnh sửa

[Bài học 07 · Trích xuất yêu cầu và hiệu chỉnh](hoc-phong-van/07-trich-xuat-yeu-cau-va-hieu-chinh.md)

**Đặt code tại** `be/api/src/modules/extraction/`, `be/worker/src/stages/extract-requirements.stage.ts`, `ai/app/pipelines/requirements/` và `fe/src/features/tenders/item-mapping/`.

- [x] Viết test extraction pin đúng document version, sai item/lot bị từ chối, `LOT_GLOBAL` có item ID rỗng và bản sửa giữ nguyên raw text cùng nguồn.
- [x] Tạo extraction run, requirements, requirement sources và correction history. Chuẩn hóa operator, giá trị, đơn vị, điều kiện AND/OR, cờ mandatory và locator. Cho người dùng xác nhận mapping cột STT/tên/số lượng/đơn vị trước khi lưu item.
- [x] Làm `POST …/extractions` và `GET …/extractions/:id`. Worker gửi input đã pin đến AI, validate schema và scope, rồi ghi kết quả. FE cho xem, sửa kèm lý do và phân biệt bản gốc với revision.
- [x] Hoàn tất khi checklist hiển thị đúng thứ tự item, nguồn mở được và chạy lại cùng đầu vào không sinh kết quả trùng theo policy dedup.

## 08. Tạo analysis run, queue và tiến độ

**Đặt code tại** `be/api/src/modules/analysis/`, `be/api/src/modules/jobs/`, `be/api/src/modules/realtime/`, `be/worker/src/orchestrators/` và `fe/src/features/analysis/`.

- [x] Viết test hai request song song cùng `Idempotency-Key`, key cũ với body khác trả `409`, Redis gián đoạn sau DB commit, worker nhận job lặp, cancel trong lúc chạy stage và phiên bản catalog đổi sau lúc tạo run.
- [x] Tạo `analysis_runs`, input documents, candidates, job state và idempotency records. Pin document/product versions, extraction revision, approval policy, evidence policy và config/model. Đếm trước số cặp theo đúng item và `LOT_GLOBAL`. FE hiển thị số cặp và giới hạn trước khi người dùng gửi.
- [x] Làm `POST …/analyses`, `GET …/analyses/:id` và `GET …/jobs/:id`. Ghi run, snapshot, job và outbox trong một transaction. Relay phát metadata sau commit. Worker đọc lại job đã xác thực, retry tối đa ba lần thử cho lỗi transient theo backoff và jitter, giữ mỗi stage idempotent.
- [x] Nối polling để có tiến độ trước và tạo dashboard theo org với số tender, run, lỗi và mục cần duyệt. Thêm SSE theo org và GET lại trạng thái khi reconnect. Kiểm tra cờ cancel trước/sau stage và trước khi commit. Hoàn tất khi retry hoặc cancel không nhân đôi hay ghi đè kết quả.

[Giải thích từng phần và cách tự thử bước 08](hoc-phong-van/08-tao-lan-phan-tich-va-tien-do.md)

## 09. Matching, kiểm tra bằng chứng và ma trận

**Đặt code tại** `ai/app/pipelines/retrieval/`, `ai/app/pipelines/matching/`, `be/api/src/modules/matching/`, `be/worker/src/stages/` và `fe/src/features/analysis/`.

- [x] Viết fixture cho bốn trạng thái `PASS`, `FAIL`, `UNKNOWN`, `NEEDS_REVIEW`. Bao gồm sai item/model/version, đơn vị không tương thích, locator giả, quote không tồn tại, nguồn mâu thuẫn và policy bị thu hồi giữa lúc job chờ và external call.
- [x] Làm retrieval theo tổ chức, candidate và snapshot. So sánh định lượng bằng code có trace. Áp dụng policy gate trước network call và kiểm tra lại policy hiện hành. Lưu quyết định policy theo run và dùng FastAPI nội bộ. Adapter truyền ra ngoài đang chờ provider và quyền xử lý được phê duyệt.
- [x] Áp dụng evidence policy. `PASS` cần nguồn đúng scope và chứng minh đạt. `FAIL` cần đối chứng trực tiếp. Thiếu chứng cứ là `UNKNOWN`. Xung đột hoặc OCR không chắc là `NEEDS_REVIEW`.
- [x] Worker kiểm tra từng ID, locator, quote và số kết quả dự kiến, ghi một match mỗi cặp hợp lệ rồi chuyển `REVIEW_REQUIRED` khi đủ. Làm `GET …/analyses/:id/matches` có cursor và FE ba vùng yêu cầu, kết quả, nguồn.
- [x] Chạy benchmark với bộ mẫu đã gán nhãn riêng. Kiểm tra false PASS, độ đúng của trích dẫn và các case không khớp chéo item trước khi chuyển bước.

[Giải thích bước 09 và cách tự thử](hoc-phong-van/09-doi-chieu-va-kiem-tra-bang-chung.md)

## 10. Review độc lập và xuất báo cáo

**Đặt code tại** `be/api/src/modules/reviews/`, `be/api/src/modules/reports/`, `be/worker/src/processors/report-export.processor.ts`, `fe/src/features/reviews/` và `fe/src/features/reports/`.

- [x] Viết test người tạo, người gửi và người chỉnh cuối đều không tự duyệt. Role bị thu hồi ngay trước commit phải bị chặn. Hai request duyệt đồng thời chỉ có một lần chuyển trạng thái thành công.
- [x] Làm `POST …/submit-review` và `POST …/reviews`. Kiểm tra trạng thái, snapshot policy, membership và người duyệt trong cùng transaction khóa run. Ghi review, override có lý do/nguồn và audit. Duyệt hoặc yêu cầu sửa theo state machine. Khi sửa đầu vào, tạo run revision mới.
- [x] Làm `POST …/exports`. Export theo snapshot, lưu file private và cấp link tải theo quyền. Bản DRAFT có watermark. Bản APPROVED cần phê duyệt độc lập. Chế độ một tài khoản chỉ xuất DRAFT.
- [x] Xuất PDF đọc và workbook `INTERNAL_COMPLIANCE_V1` theo đúng thứ tự `Summary`, `Compliance_Matrix`, `Evidence_Register`, `Exceptions`, `Audit`. Dùng cột ở BRD §15.6, giữ locator và escape chuỗi có thể bị Excel hiểu là công thức.
- [x] Chạy test workbook, quyền tải, snapshot và luồng review. Hoàn tất khi báo cáo đã duyệt vẫn tái lập được sau khi catalog có phiên bản mới.

[Giải thích bước 10 và cách tự thử](hoc-phong-van/10-tham-dinh-doc-lap-va-xuat-bao-cao.md)

## 11. Kiểm thử toàn luồng và chuẩn bị pilot

[Bài học 11 · Kiểm thử toàn luồng và chuẩn bị pilot](hoc-phong-van/11-kiem-thu-toan-luong-va-chuan-bi-pilot.md)

- [x] Playwright từ đăng nhập đến tải PDF/XLSX. Kiểm tra hai tổ chức, Analyst không tự duyệt, tài liệu CONFIDENTIAL chặn AI ngoài. Test tích hợp retry, cancel, outbox và giao trùng.
- [x] Build riêng FE, API, worker, FastAPI. Chạy migration trên DB trống và nâng cấp 18 → 19. Chạy staging loopback với mạng dữ liệu riêng và readiness.
- [x] Chuẩn bị workflow test/lint/typecheck/build/contract diff và quét dependency/image. Đo PDF 30 trang, XLSX 500 hàng và matching 10.000 cặp. Thêm metrics, cảnh báo mẫu và kiểm tra quyền truy cập metrics local.
- [x] Diễn tập backup PostgreSQL và vault, khôi phục vào project riêng và kiểm tra SHA-256 của file nguồn cùng báo cáo.
- [ ] Chạy workflow trên CI của repo, xử lý phát hiện quét image, diễn tập với hạ tầng pilot đích và ký duyệt GO-01–GO-12. [Runbook pilot](PILOT_RUNBOOK.md)

## Sau P0

| Giai đoạn | Làm khi |
| --- | --- |
| P1 | Có kết quả pilot để chọn việc tiếp theo. Ưu tiên evaluation có version, tìm kiếm hybrid/reranker theo benchmark, quota/cost, retention, quản trị và mapping template khách hàng. |
| P2 | Đã qua cổng rà soát thương mại. Làm billing, SSO, phân quyền nhóm nâng cao, tích hợp nguồn được cấp phép và các tính năng theo hợp đồng. |
