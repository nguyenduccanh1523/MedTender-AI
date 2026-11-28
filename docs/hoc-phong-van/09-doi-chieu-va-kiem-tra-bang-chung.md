# Bước 09 · Đối chiếu, xác minh nguồn và ma trận kết quả

Ở bước 08, bản chốt xác định dòng hàng, checklist và phiên bản catalog sẽ đem so. Bước 09 chạy từng cặp đã chốt và lưu kết quả sơ bộ. Khi đủ cặp, run chuyển sang **Chờ thẩm định**. Việc gửi duyệt, quyết định của Reviewer và xuất báo cáo thuộc bước 10.

## Ví dụ chạy từ đầu đến cuối

Giả sử yêu cầu trong hồ sơ là **Điện áp tối thiểu 200 V**. Analyst gán hai ứng viên cho cùng một dòng hàng.

| Nguồn catalog đã xác minh | Cách kiểm tra | Kết quả |
| --- | --- | --- |
| `Model: M12-A \\| Điện áp: 220 V` | 220 ≥ 200 V | **Đáp ứng** (`PASS`) |
| `Model: M12-B \\| Điện áp: 180 V` | 180 ≥ 200 V là sai | **Không đáp ứng** (`FAIL`) |
| Chỉ nhập 220 V vào catalog, chưa có câu trích đúng nguồn | Chưa đủ để xác minh | **Thiếu bằng chứng** (`UNKNOWN`) |
| Hai đoạn đã xác minh của cùng model ghi 220 V và 230 V | Giá trị nguồn khác nhau | **Cần kiểm tra** (`NEEDS_REVIEW`) |

Cùng một mã model ở hai phiên bản catalog có thể trỏ hai tài liệu khác nhau. Hệ thống đối chiếu từng phiên bản với đúng nguồn đã chốt. Một yêu cầu chung áp dụng cho từng ứng viên được gán trong lot. Yêu cầu riêng của một dòng chỉ áp dụng cho ứng viên của chính dòng đó.

## Tự thử bằng tay

1. Vào **Catalog thiết bị** với quyền Catalog Manager. Mở một sản phẩm và tải brochure của đúng sản phẩm. Dùng dữ liệu được phép thử. Với mẫu tự tạo, một đoạn Word hoặc một ô Excel có thể ghi `Model: M12-A | Điện áp: 220 V`.
2. Chờ hệ thống đọc xong tài liệu. Trong phiên bản catalog nháp mã model **M12-A**, thêm thông số với tên **Điện áp**, giá trị **220** và đơn vị **V**. Chọn **Phiên bản tài liệu nguồn**. Trường vị trí có thể là **Đoạn 1** hoặc **Thông số · C9** theo file thật. Trích dẫn nhập đúng **Điện áp: 220 V**. Xuất bản phiên bản.
3. Tạo checklist trong hồ sơ có yêu cầu **Điện áp tối thiểu 200 V**. Dùng Analyst mở **Phân tích → Lần phân tích mới**, chọn lot, checklist và đúng phiên bản M12-A. Bấm **Kiểm tra số cặp** rồi **Tạo lần phân tích**.
4. Khi run ở **Chờ thẩm định**, bấm **Mở ma trận**. Chọn cặp cần xem, lọc theo trạng thái, dòng, phiên bản, rồi bấm **Mở nguồn** để mở đúng trang, ô Excel hoặc đoạn Word.

Catalog hoặc checklist cũ thiếu liên kết tài liệu vẫn có thể chạy. Các cặp thiếu nguồn xác minh sẽ được đánh dấu để xử lý. Nếu cần bổ sung nguồn cho một phiên bản catalog đã xuất bản, tạo phiên bản mới và chọn phiên bản đó khi tạo run mới.

## Đi qua từng lớp

```mermaid
sequenceDiagram
  actor A as Analyst
  participant FE as Next.js
  participant API as NestJS API
  participant DB as Supabase PostgreSQL
  participant Q as Redis BullMQ
  participant W as NestJS Worker
  participant AI as FastAPI nội bộ
  A->>FE: Xác nhận lần phân tích
  FE->>API: POST analyses
  API->>DB: Chốt đầu vào và ghi outbox
  W->>Q: Relay gửi định danh job
  Q->>W: Giao job
  W->>DB: Kiểm lease, bản chốt và tài liệu nguồn
  W->>W: Xác minh quote, vị trí, model và phạm vi
  W->>AI: Gửi từng nhóm tối đa 32 cặp
  AI-->>W: Trạng thái, phép so sánh và ID thông số
  W->>DB: Kiểm đủ cặp, lưu và chuyển REVIEW_REQUIRED cùng transaction
  FE->>API: GET matches theo cursor và bộ lọc
  API-->>FE: Kết quả và bằng chứng trong tổ chức
```

### 1. Tìm và xác minh nguồn

Worker chỉ tìm đoạn chứa nguyên văn trích dẫn trong đúng phiên bản tài liệu đã chốt. Cache, tài liệu của người khác và bản mới của catalog không đi vào lần đối chiếu cũ. Worker kiểm checksum, trạng thái file, quyền sử dụng tài liệu và cấu trúc locator bằng cùng bộ kiểm tra mà parser dùng.

Một nguồn catalog tự động phải thuộc đúng sản phẩm, có dấu hiệu khai báo đúng mã model và chứa đúng trường thông số có giá trị đã nhập. Các dấu hiệu đó cần cùng một đoạn hoặc ô được parser ghi nhận. Khi nguồn có phân nhãn trang, đoạn hay ô chuẩn, worker kiểm lại nhãn với locator. Quy tắc này ưu tiên tránh PASS sai. Các brochure đa model, bảng trải nhiều ô hoặc chứng chỉ chưa xác nhận có thể cần người đọc xác minh.

### 2. Tính và giải thích

FastAPI lập chỉ mục tên thông số theo từng phiên bản ứng viên và chuẩn hóa một nhóm tên đồng nghĩa cố định. Bộ quy tắc dùng `Decimal` khi so số, có quy đổi chọn lọc như cm sang mm và kHz sang Hz. Mỗi điều kiện giữ biểu thức thực tế để người dùng kiểm lại. `AND` cần đủ các nhánh đúng để PASS. `OR` cần một nhánh chứng minh được. Điều kiện văn bản phức tạp, thời hạn, bảo hành và chứng chỉ cần kiểm tra thủ công. Bộ quy tắc xử lý `IN` và `CONTAINS` cho các lựa chọn rõ ràng, ví dụ các cổng kết nối được liệt kê cụ thể.

`UNKNOWN` dùng khi thiếu dữ liệu, trích dẫn không xác minh được hoặc đơn vị không tương thích. Xung đột nguồn, OCR yếu và điều kiện cần diễn giải dẫn đến `NEEDS_REVIEW`. FastAPI trả ID thông số và phép so, còn worker dựng bằng chứng từ đoạn đã xác minh. Tham chiếu sai ứng viên hoặc tham chiếu giả bị bỏ và cặp được đánh dấu **Cần kiểm tra**.

### 3. Giữ hàng đợi và dữ liệu nhất quán

Worker chỉ nhận đúng lượt với một lease còn hiệu lực. Khi đang đối chiếu, nó cập nhật số cặp thực tế đã xử lý. Kết quả cuối được ghi vào `analysis_matches` cùng trạng thái `REVIEW_REQUIRED` trong một transaction. Khóa nghiệp vụ là run, dòng hàng, phiên bản sản phẩm và yêu cầu. Một cặp không xuất hiện hai lần dù Redis giao job lặp. Nếu hủy trước commit, job dừng và không để lại ma trận dở dang.

Migration đưa các job `READY` từ bước 08 trở lại hàng đợi để dùng bản chốt gốc. Bộ lọc API chỉ chạy trong workspace hiện tại. Viewer chỉ thấy run trong phạm vi đã cấp. Quyền mở bản nguồn được kiểm lại khi người dùng bấm vào nguồn.

### 4. Chính sách AI

Worker đọc lại chính sách tổ chức và tình trạng nguồn lúc job bắt đầu. Nếu chính sách đã tắt, nguồn không phù hợp hoặc quyền xử lý không đạt, summary lưu mã `POLICY_BLOCKED_EXTERNAL_AI`. Với dữ liệu đủ điều kiện nội bộ nhưng chưa có provider phê duyệt, summary lưu `NO_APPROVED_PROVIDER`. Bản này dùng FastAPI nội bộ qua token. Giải thuật chạy theo quy tắc, không gọi LLM hay truyền nội dung cho dịch vụ bên ngoài.

## File code chính

| File | Điểm bắt đầu |
| --- | --- |
| [matching-evidence.ts](../../be/worker/src/stages/matching-evidence.ts) | So quote, locator, phiên bản và model |
| [matching.stage.ts](../../be/worker/src/stages/matching.stage.ts) | Phạm vi cặp, đọc policy và chia nhóm |
| [matching-client.ts](../../be/worker/src/stages/matching-client.ts) | Gọi FastAPI nội bộ và xác thực kết quả trả về |
| [engine.py](../../ai/app/pipelines/matching/engine.py) | So số, đơn vị và kết hợp điều kiện |
| [matching.controller.ts](../../be/api/src/modules/matching/matching.controller.ts) | API ma trận và phân trang |
| [analysis-matrix.tsx](../../fe/src/features/analysis/analysis-matrix.tsx) | Ba vùng yêu cầu, kết quả và nguồn |
| [migration.sql](../../be/database/prisma/migrations/20261126000000_analysis_matching/migration.sql) | Khóa nghiệp vụ, index và RLS |

## Kiểm thử và ôn phỏng vấn

- Bộ mẫu gán nhãn riêng gồm 16 tình huống cho bốn trạng thái, gồm quy đổi đơn vị, trích dẫn sai, nhầm model và OCR yếu. Không có ca false PASS trong bộ mẫu này. [Dữ liệu benchmark](../../ai/tests/fixtures/matching_gold.json)
- Test tích hợp chạy 28 cặp qua Redis, NestJS, FastAPI và PostgreSQL. Kiểm tra số lượng, vị trí bằng chứng, bộ lọc, con trỏ phân trang, hủy khi đang chạy và thay đổi policy sau lúc xếp hàng. [Test tích hợp](../../be/api/test/integration/analysis-step8.test.ts)
- **Vì sao truy xuất và kết luận là hai bước?** Truy xuất tìm thông số liên quan, còn kết luận cần xác minh nguồn và chạy công thức trên thông số đã xác minh.
- **Vì sao lưu phiên bản và vị trí nguồn?** Reviewer có thể mở lại chính đoạn đã dùng, kể cả khi sản phẩm hiện tại đã chuyển sang catalog khác.
- **Vì sao dùng `Decimal`?** Phép so ngưỡng và đổi đơn vị cần kết quả lặp lại được. Việc dùng số thập phân giảm sai lệch biểu diễn khi giá trị nằm sát ngưỡng.
