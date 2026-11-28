# Bước 10 · Thẩm định độc lập và xuất báo cáo

Sau khi bước 09 lập xong ma trận, Analyst tạo run hoặc Bid Manager gửi run thẩm định. Reviewer mở hồ sơ từ **Thẩm định**, kiểm phép so và tài liệu nguồn, rồi phê duyệt hoặc trả về yêu cầu chỉnh sửa. Bid Manager xuất báo cáo Approved sau khi có quyết định độc lập. Bản nháp luôn có nhãn **DRAFT - NOT INDEPENDENTLY REVIEWED**.

## Tự thử trên workspace demo

1. Đăng nhập Analyst và mở một run đã đối chiếu xong. Vào **Phân tích → Thẩm định độc lập → Gửi thẩm định**. Có thể xuất PDF hoặc XLSX bản nháp ngay sau khi đối chiếu xong.
2. Đăng nhập **Reviewer** ở một phiên khác, vào **Thẩm định → Mở bản thẩm định**. Giao diện mở đúng run và ma trận. Dùng bộ lọc để ưu tiên **Không đáp ứng**, **Thiếu bằng chứng** và **Cần kiểm tra**.
3. Chọn **Phê duyệt** hoặc **Yêu cầu chỉnh sửa**. Yêu cầu chỉnh sửa cần lý do. Analyst có thể cập nhật checklist hoặc chọn phiên bản catalog khác rồi bấm **Tạo bản sửa**. Bản mới liên kết với bản gốc và có lịch sử riêng.
4. Nếu điều chỉnh một kết quả, bấm **Hiệu chỉnh kết quả** ngay tại cặp cần sửa, chọn bằng chứng đã xác minh và ghi lý do. Một Reviewer khác ra quyết định sau lần hiệu chỉnh. Với workspace chỉ có một Reviewer, có thể thử luồng phê duyệt bằng một run chưa hiệu chỉnh hoặc tiếp tục ở bản DRAFT.
5. Sau khi run được duyệt, vào cùng run bằng **Bid Manager**. Chọn **Bản đã phê duyệt** và định dạng PDF hoặc XLSX. Khi hệ thống hiện **Sẵn sàng tải**, bấm **Tải PDF** hoặc **Tải XLSX**.

## Quyền theo hành động

| Hành động | Điều kiện |
| --- | --- |
| Gửi thẩm định | Analyst đã tạo run, hoặc Bid Manager trong cùng tổ chức |
| Hiệu chỉnh sau khi gửi | Reviewer khác người tạo và người gửi. Chọn nguồn của chính cặp và nhập lý do |
| Phê duyệt / Yêu cầu chỉnh sửa | Reviewer khác người tạo, người gửi và người hiệu chỉnh cuối |
| Tạo DRAFT | Analyst, Bid Manager, Owner hoặc Admin và run đã đối chiếu xong |
| Tạo APPROVED | Bid Manager, có sự kiện phê duyệt độc lập của chính run |
| Tải tệp | Owner, Admin, Bid Manager trong tổ chức, hoặc Analyst tải bản nháp do mình yêu cầu |

Việc hiệu chỉnh ghi một sự kiện mới và giữ nguyên kết quả máy. Với PASS/FAIL hiệu chỉnh, API yêu cầu nguồn catalog và nguồn yêu cầu đã xác minh. Người dùng cần thêm nguồn mới ngoài bản chốt thì tạo run mới sau khi cập nhật đầu vào.

## Vì sao phải khóa và kiểm tra lại vai trò?

```mermaid
sequenceDiagram
  actor A as Analyst / Bid Manager
  actor R as Reviewer
  participant API as NestJS
  participant DB as Supabase PostgreSQL
  participant W as Worker xuất báo cáo
  participant F as FastAPI nội bộ
  A->>API: Gửi run thẩm định
  API->>DB: Khóa run và ghi SUBMITTED
  R->>API: Quyết định cùng số phiên bản thẩm định
  API->>DB: Khóa run, khóa membership và kiểm tra độc lập
  API->>DB: Ghi quyết định và trạng thái cùng transaction
  A->>API: Yêu cầu xuất PDF / XLSX
  API->>DB: Chốt snapshot xuất và xếp hàng
  W->>DB: Nhận lease, đọc kết quả và sự kiện tới bản đã chốt
  W->>F: Render định dạng báo cáo
  W->>DB: Ghi khóa file riêng, hash và READY
  A->>API: Tải qua đường dẫn phiên đăng nhập
```

- **Khóa run** bằng advisory lock cùng một khóa cho gửi, quyết định, hiệu chỉnh và yêu cầu báo cáo. Hai Reviewer gửi quyết định đồng thời thì request thứ hai đọc trạng thái mới và nhận `409`.
- **Khóa membership** bằng `FOR SHARE` sau khi lấy khóa run. Nếu người dùng đã bị đổi role trong thời gian chờ, API đọc role mới và từ chối. Nếu quyết định đang có khóa, giao dịch đổi role sẽ đợi kết thúc.
- **Số bản thẩm định** tăng mỗi khi có sự kiện. FE gửi số bản đang xem khi quyết định. Nếu có hiệu chỉnh mới, Reviewer phải đọc lại bản mới.
- **Người chỉnh cuối** lấy từ hiệu chỉnh kết quả mới nhất, hoặc từ bản hiệu chỉnh checklist đã chốt. Điều này ngăn một người đổi vai trò rồi duyệt chính đầu vào hoặc kết quả mình vừa chỉnh.
- **Bản sửa** là một `analysis_run` mới có `parentRunId`. Lần cũ giữ nguyên kết quả và nhật ký. Bản sửa cần thay đổi đầu vào nội dung, phiên bản hoặc ánh xạ ứng viên.

## Báo cáo được chốt thế nào?

Khi ghi yêu cầu xuất, API chốt mã run, hash snapshot, bản thẩm định, phạm vi hồ sơ, người gửi, người duyệt và thời điểm. Worker dùng kết quả đã lưu cùng sự kiện hiệu chỉnh đến đúng bản đó. Phiên bản catalog xuất bản sau không sửa dữ liệu trong báo cáo cũ.

Một job báo cáo có lease và tối đa ba lượt cho lỗi tạm thời. Worker cất tệp theo khóa riêng và lưu SHA-256 cùng kích thước sau khi upload. API kiểm session, tổ chức, quyền tải và trạng thái nguồn, rồi xác minh hash trước khi trả bytes. Trình duyệt nhận liên kết API có quyền, tách khỏi đường dẫn kho lưu trữ.

- **PDF** là bản đọc, gồm phạm vi, thống kê, thông tin thẩm định và tối đa 36 ngoại lệ ưu tiên. DRAFT có watermark trên mọi trang.
- **Excel** theo mẫu `INTERNAL_COMPLIANCE_V1`. Thứ tự sheet là `Summary`, `Compliance_Matrix`, `Evidence_Register`, `Exceptions`, `Audit`. Ma trận giữ kết quả sơ bộ, ghi chú hiệu chỉnh và mã nguồn. Sổ bằng chứng giữ phiên bản, câu trích và vị trí PDF/Word/Excel. Dữ liệu có tiền tố Excel dễ hiểu thành công thức được xuất dưới dạng văn bản.
- Cho các run cũ chưa chốt tiêu đề và giai đoạn hồ sơ, mỗi yêu cầu xuất mới chốt thông tin hồ sơ hiện có tại thời điểm tạo yêu cầu. Kết quả và phiên bản catalog vẫn lấy từ bản chốt cũ.

## Đọc code theo thứ tự

| File | Điểm cần đọc |
| --- | --- |
| [reviews.service.ts](../../be/api/src/modules/reviews/reviews.service.ts) | `mutate`, `workflow` và ghi nhật ký |
| [migration.sql](../../be/database/prisma/migrations/20261127000000_analysis_review_exports/migration.sql) | RLS, khóa membership và lease report |
| [reports.service.ts](../../be/api/src/modules/reports/reports.service.ts) | Phân quyền, chốt yêu cầu xuất, tải có xác thực |
| [report-data.ts](../../be/worker/src/processors/report-data.ts) | Dựng dữ liệu báo cáo từ snapshot, match và lịch sử |
| [report-export.processor.ts](../../be/worker/src/processors/report-export.processor.ts) | Nhận lease, render, upload và lưu checksum |
| [pdf_report.py](../../ai/app/reporting/pdf_report.py) | Bố cục PDF và watermark |
| [spreadsheet.py](../../ai/app/reporting/spreadsheet.py) | Mẫu 5 sheet và xử lý chuỗi công thức |
| [review-panel.tsx](../../fe/src/features/reviews/review-panel.tsx) | Thao tác gửi và quyết định |
| [report-panel.tsx](../../fe/src/features/reports/report-panel.tsx) | Trạng thái xuất và tải tệp |

PDF nhúng DejaVu Sans để hiển thị tiếng Việt nhất quán giữa local và máy chủ. [Giấy phép phông chữ](../../ai/app/reporting/fonts/LICENSE-DejaVu.txt)

## Ôn phỏng vấn

- **Tại sao không chỉ kiểm role trong guard?** Role có thể đổi sau guard. Kiểm lại bằng khóa membership đặt quyết định và phiên bản quyền trong cùng transaction.
- **Tại sao tách trạng thái máy và hiệu chỉnh?** Cần biết phép so ban đầu, người sửa, lý do và bằng chứng. Bản xuất Approved có thể tái lập từ đúng số bản thẩm định.
- **Tại sao kiểm hash khi tải?** Metadata trong DB còn đúng ngay cả khi đối tượng lưu trữ bị lỗi hoặc thay thế. Hash xác nhận người dùng nhận đúng tệp worker đã ghi.

Test local chạy bằng `pnpm -C be test:db` và `pnpm -C be test:ai`. Tích hợp kiểm tra thu hồi role lúc chờ khóa, race hai quyết định, quyền tải, tạo bản sửa và báo cáo giữ phiên bản catalog cũ.
