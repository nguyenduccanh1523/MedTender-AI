# Bước 06 · Parser, OCR và đối chiếu nguồn

Bước 06 đọc tài liệu gốc và trả lời câu hỏi **“Đoạn này nằm ở đâu?”**. Kết quả là các đoạn văn bản có vị trí trong một phiên bản tài liệu cố định. Bước 07 sẽ dùng chúng để trích xuất yêu cầu kỹ thuật.

## Luồng từ upload đến giao diện

1. **NestJS hoàn tất upload.** API xác minh người tải, quyền tổ chức, thời hạn và định dạng. Trong cùng transaction, API đánh dấu lượt upload đã dùng và tạo một hàng `document_parse_jobs` cho phiên bản. Phiên bản mới vẫn ở `DRAFT`.
2. **Worker giữ quyền xử lý tạm thời.** Hàm PostgreSQL dùng `FOR UPDATE SKIP LOCKED` để các worker nhận các công việc khác nhau. Mỗi lượt nhận có mã lease và hạn 5 phút. Key của job là `version_id`, nên gọi hoàn tất upload lặp vẫn chỉ có một công việc.
3. **Worker xác minh đúng tệp gốc.** Worker dùng khóa đối tượng của phiên bản, kiểm tra kích thước và SHA-256, rồi gửi byte đến FastAPI nội bộ. File cũ còn ở kho local có thể được đọc lại khi kho hiện tại không tìm thấy, với cùng điều kiện xác minh. Token dùng chung nằm trong `.env`. FastAPI chạy parser trong tiến trình riêng có giới hạn thời gian, CPU và bộ nhớ trên Linux.
4. **Worker kiểm tra và lưu kết quả.** Worker xác minh đúng định dạng, phiên bản contract, số lượng đoạn và vị trí. Trong cùng transaction, worker kiểm tra lại lease, lưu đoạn văn bản và đưa job cùng phiên bản mới sang `READY`. Nếu worker cũ hết lease rồi mới trả kết quả, nó không thể ghi đè.
5. **Giao diện mở nguồn.** Mục **Tài liệu & Bằng chứng** cập nhật trạng thái khi còn job đang chờ. Nút **Đối chiếu nguồn** mở theo phiên bản và cho chọn trang hoặc sheet. Với PDF, API kiểm tra quyền rồi trả ảnh PNG của trang, FE đánh dấu vùng tương ứng khi chọn một dòng. Với Word và Excel, giao diện hiển thị nguyên văn kèm đoạn, hàng/cột hoặc ô/range. Tệp gốc tải bằng link dùng một lần, có phiên đăng nhập và kiểm tra quyền tổ chức.

```mermaid
sequenceDiagram
  actor User as Người dùng
  participant API as NestJS API
  participant DB as PostgreSQL
  participant Worker
  participant Parser as FastAPI và Tesseract
  User->>API: Hoàn tất upload
  API->>DB: Kiểm tra và ghi job QUEUED cùng transaction
  Worker->>DB: Nhận lease của một phiên bản
  Worker->>Parser: Gửi byte đã xác thực SHA-256
  Parser-->>Worker: Trả văn bản, locator, cờ chất lượng
  Worker->>DB: Lưu kết quả và đổi READY cùng transaction
  User->>API: Đối chiếu nguồn theo phiên bản
  API-->>User: Vị trí, đoạn trích và ảnh trang PDF
```

## Parser đọc gì ở từng loại tệp?

| Loại | Luồng đọc | Locator |
| --- | --- | --- |
| PDF có lớp chữ | Đọc từng dòng và hộp tọa độ bằng pdfplumber | `pageIndex` bắt đầu từ 0, `bbox` là 4 tọa độ chuẩn hóa từ 0 đến 1, gốc trên trái |
| PDF scan | Render trang ít hoặc thiếu lớp chữ, OCR cục bộ bằng Tesseract | Cùng kiểu PDF, chuyển tọa độ pixel của chữ OCR sang tọa độ chuẩn hóa |
| DOCX | Đọc đoạn và bảng trong thân tài liệu theo thứ tự xuất hiện | Chỉ số đoạn hoặc bảng/hàng/cột. Giao diện hiển thị từ 1 |
| XLSX | Đọc giá trị ô theo tên sheet. Ô gộp ghi tọa độ của range, ví dụ `A1:B2` | Tên sheet và địa chỉ ô/range. Công thức dùng giá trị cache nếu có |

DOCX và XLSX không có số trang giả định. Các thành phần Word như header/footer, hình nổi và bảng lồng, công thức Excel thiếu giá trị cache hoặc bảng tính vượt giới hạn tài nguyên cần đối chiếu trực tiếp với tệp gốc. OCR tự nhận biết theo trang. Một trang có nhiều chữ gốc sẽ dùng lớp chữ, kể cả khi trên trang còn có hình chứa chữ.

## Khi kết quả không đủ tốt

- OCR có độ tin cậy trung bình dưới 70 được gắn `LOW_OCR_CONFIDENCE`. Trang/đơn vị rỗng được gắn `EMPTY_UNIT`. Toàn tài liệu rỗng có `EMPTY_DOCUMENT`. Những cờ này là tín hiệu để kiểm tra nguồn, không phải kết luận thầu.
- PDF vượt 100 MiB hoặc 200 trang bị từ chối. DOCX/XLSX giới hạn 50 MiB. Excel tối đa 20 sheet, 10.000 dòng có dữ liệu và các giới hạn lưới để giữ chi phí đọc có thể dự đoán. Tệp Office còn được kiểm tra kích thước sau giải nén và XML.
- PDF yêu cầu mật khẩu, tệp lỗi hoặc vượt giới hạn nhận mã lỗi riêng. Lỗi tạm thời như dịch vụ parser chưa sẵn sàng được thử tối đa 3 lần. Phiên bản cũ từng ở `READY` vẫn có thể tải trong lúc lập chỉ mục lại.
- Văn bản trong tệp là dữ liệu. Ví dụ “Ignore earlier instructions” được lưu như một câu trích. Bước này chạy parser và OCR nội bộ, không gọi LLM. Kiểm tra định dạng ở bước 05 vẫn cần bổ sung scanner mã độc chuyên dụng trước khi chạy pilot với tài liệu thật.

## File nên đọc theo thứ tự

| File | Cần đọc |
| --- | --- |
| [documents.service.ts](../../be/api/src/modules/documents/documents.service.ts) | `completeUpload`, `sources` và `sourcePage` |
| [Migration bước 06](../../be/database/prisma/migrations/20261120000000_document_parsing/migration.sql) | Bảng job/chunk, RLS, lease, xử lý phiên bản đã có |
| [parse-document.stage.ts](../../be/worker/src/stages/parse-document.stage.ts) | Nhận job, kiểm SHA-256, lease và commit kết quả |
| [parse.py](../../ai/app/api/routes/parse.py), [parser.py](../../ai/app/pipelines/documents/parser.py) | Xác thực dịch vụ, giới hạn xử lý và đọc từng định dạng |
| [source-locator.schema.json](../../be/contracts/json-schema/source-locator.schema.json) | Cấu trúc định vị nguồn |
| [evidence-viewer.tsx](../../fe/src/features/evidence-viewer/evidence-viewer.tsx) | Chọn phiên bản, trang/sheet và dòng cần đối chiếu |

## Chạy thử trên máy

Máy macOS cần Tesseract và dữ liệu tiếng Việt/Anh. Dùng `brew install tesseract tesseract-lang` nếu chưa có. `tesseract --list-langs` cần có `vie` và `eng`. [Tesseract trên Homebrew](https://formulae.brew.sh/formula/tesseract)

Dùng chung một file `.env` ở gốc. Nếu cấu hình trên máy mới, thêm `DOCUMENT_PARSER_TOKEN` bằng giá trị ngẫu nhiên từ `openssl rand -hex 32`. Mặc định parser chạy tại `http://127.0.0.1:8000` với `OCR_LANGS=vie+eng`. Nếu dùng lưu file local, API và worker cần trỏ đến cùng `STORAGE_VAULT_DIR` khi khai báo riêng.

```sh
pnpm -C be db:generate
pnpm -C be db:status
pnpm -C be infra:up
```

Chạy mỗi tiến trình ở một terminal riêng.

```sh
pnpm -C be dev:ai
pnpm -C be dev:worker
pnpm -C be dev:api
pnpm -C fe dev
```

Đăng nhập vào workspace → **Tài liệu & Bằng chứng** → **Tải tài liệu lên**. Có thể chọn [PDF tổng hợp dùng trong test](../../ai/tests/fixtures/native-text.pdf). Nếu cổng 3000 đã có ứng dụng khác, dùng `pnpm -C fe dev --port 3002`. Khi hiện **Đã đọc nội dung**, bấm **Đối chiếu nguồn**, chọn **Trang 1** và bấm dòng “Monitor requires 12 channels.” để thấy vùng chữ trên ảnh.

## Kiểm thử và câu hỏi phỏng vấn

- `pnpm -C be test:ai` kiểm tra PDF text, scan thật bằng Tesseract, Word có bảng, Excel có ô gộp, OCR kém, PDF đặt mật khẩu, dữ liệu hỏng, giới hạn sheet và câu lệnh nằm trong nội dung tài liệu.
- `pnpm -C be test:db` chạy với PostgreSQL Docker, FastAPI và kho tệp tạm. Test bước 06 gọi upload qua HTTP, gửi hai yêu cầu hoàn tất song song, chạy hai worker, mở ảnh trang, thử đổi workspace và tải tệp một lần. Xem [ca tích hợp](../../be/api/test/integration/documents-step6.test.ts).

**Vì sao job được ghi cùng transaction với upload?** Nếu API chết sau khi database commit, job vẫn còn trong database. Worker có thể nhận nó khi khởi động lại.

**Lease khác gì dấu đã xử lý?** Lease cấp quyền ghi kết quả trong một khoảng thời gian. Worker mới có thể tiếp quản sau khi lease hết hạn, còn token của worker cũ bị loại khi commit.

**Vì sao có locator ngoài nội dung văn bản?** Một dòng giống nhau có thể xuất hiện ở nhiều nơi. Locator giữ đúng vị trí và phiên bản để người duyệt mở lại nguồn, kể cả sau khi người dùng tải phiên bản mới.
