# Bước 07 · Trích xuất yêu cầu và hiệu chỉnh

Bước 06 đọc văn bản và biết chính xác đoạn đó nằm ở đâu. Bước 07 biến các đoạn liên quan thành một checklist có phạm vi, điều kiện kiểm tra và nguồn mở lại được. Việc đối chiếu với thông số sản phẩm nằm ở các bước sau.

## Một ví dụ từ đầu đến cuối

Giả sử ô E3 của file Excel phiên bản v1 ghi: **“Bắt buộc điện áp từ 100 đến 240 V và tần số ít nhất 50 Hz”**.

1. Bạn chọn lot và xác nhận ô E3 thuộc dòng hàng có STT 2.
2. Hệ thống giữ nguyên câu ở E3. Bản chuẩn hóa có hai điều kiện kết hợp bằng `AND`: điện áp `RANGE 100..240 V`, tần số `GTE 50 Hz`. Mức bắt buộc được lấy từ chữ “Bắt buộc”.
3. Khi bấm **Mở nguồn**, trình xem chọn đúng v1, đúng sheet và vị trí E3. Nếu đã tải v2 lên sau đó, lần trích xuất cũ vẫn trỏ v1.
4. Nếu cần sửa điều kiện, bạn nhập lý do và lưu **Bản sửa 1**. Checklist dùng bản sửa mới nhất, còn bản đầu, câu gốc và vị trí nguồn vẫn truy lại được.

Nếu điều kiện áp dụng chung, chọn **Áp dụng toàn lot**. Database lưu `scope=LOT_GLOBAL` với item rỗng, để bước so sánh sau có thể dùng chung mà không nhân bản thành nhiều yêu cầu.

## Luồng kỹ thuật

```mermaid
sequenceDiagram
  actor U as Người dùng
  participant FE as Hồ sơ thầu
  participant API as NestJS
  participant DB as PostgreSQL
  participant W as Worker
  participant P as FastAPI nội bộ
  U->>FE: Chọn lot, phiên bản và phạm vi
  FE->>API: POST /extractions
  API->>DB: Kiểm quyền, chốt nguồn và ghi QUEUED
  W->>DB: Nhận lease, đọc các đoạn đã chốt
  W->>P: Gửi câu và số thứ tự đoạn
  P-->>W: Trả quy tắc và số thứ tự đoạn
  W->>DB: Kiểm contract, lưu checklist và nguồn
  FE->>API: GET /extractions/:id
  API-->>FE: Checklist, vị trí nguồn và bản sửa mới nhất
```

- **API chọn phạm vi.** NestJS kiểm membership, role, tài liệu thuộc hồ sơ và item thuộc lot. FastAPI chỉ nhận văn bản và số thứ tự đoạn. Worker gắn kết quả về lot/item theo snapshot đã chốt từ đầu.
- **Database giữ nguồn.** `extraction_runs` giữ phiên bản, fingerprint, trạng thái và lease. `requirements` lưu câu gốc và quy tắc đầu tiên. `requirement_sources` tham chiếu đoạn đã đọc ở bước 06. `requirement_corrections` chỉ thêm bản sửa mới. Khóa ngoại ghép bảo vệ tổ chức, lot, item và phiên bản.
- **Chống tạo trùng.** Fingerprint dùng hồ sơ, lot, phiên bản tài liệu, phiên bản parser, bộ quy tắc và ánh xạ đoạn → item. Cùng đầu vào trả cùng ID. Hai worker có thể chạy song song, nhưng worker chỉ ghi kết quả khi còn lease hợp lệ. Lỗi tạm thời thử tối đa ba lần mỗi lượt chạy. Gửi lại đầu vào cũ sau khi sửa lỗi dịch vụ có thể xếp hàng lại lần đã lỗi.
- **Hiệu chỉnh có kiểm tra đồng thời.** FE gửi số bản sửa lúc bắt đầu sửa. Nếu người khác đã lưu trước, API trả `409`. Mỗi bản sửa có lý do, thời gian và người thực hiện; dữ liệu gốc được giữ để đối chiếu.
- **Excel có bước xác nhận.** API đọc ô dựa trên locator đã lưu, kiểm STT, tên, số lượng và đơn vị. Xem trước trả hash của dữ liệu và cấu hình ánh xạ. Khi xác nhận, API đối chiếu hash rồi thêm dòng và tạo lần trích xuất trong cùng transaction. STT khớp cả tên/số lượng/đơn vị thì dùng dòng có sẵn; mâu thuẫn cần xử lý trước. Cột yêu cầu được gán đúng dòng tương ứng.

## Giới hạn của bộ quy tắc hiện tại

- Bộ quy tắc chạy nội bộ và nhận các cách diễn đạt phổ biến như “ít nhất”, “không quá”, dấu `≥`, dấu `≤` và khoảng “từ … đến …”. Đơn vị chỉ chuẩn hóa khi có ánh xạ rõ. Điều kiện đi kèm được giữ trong quy tắc và câu gốc.
- Các câu có nhiều kiểu kết hợp lồng nhau, số như `2.000`, dữ liệu thiếu đơn vị hoặc mức bắt buộc chưa rõ sẽ được đánh dấu **Cần kiểm tra**. Nếu các phần trong câu khó tách, giữ nguyên nội dung trong mục cần kiểm tra để người dùng hiệu chỉnh.
- PDF/Word có bố cục phức tạp có thể tách một yêu cầu thành nhiều đoạn nguồn ở bước 06. Hãy chọn đúng trang/phạm vi và kiểm nguồn. Excel có thể xác định dòng rõ hơn thông qua cột đã xác nhận.
- Mỗi lần trích xuất tối đa 2.000 đoạn nguồn. Hồ sơ có tối đa 100 dòng hàng. Tài liệu đang được một lần trích xuất tham chiếu sẽ được bảo vệ khi thao tác xóa.
- Bộ quy tắc chọn các câu có tín hiệu kỹ thuật, kể cả khi đó là tiêu đề hoặc mô tả. Checklist cần được người dùng rà trước khi dùng cho bước đánh giá. Quy trình này không gọi LLM bên ngoài.

## Đọc code theo thứ tự

| File | Điểm cần đọc |
| --- | --- |
| [extraction.service.ts](../../be/api/src/modules/extraction/extraction.service.ts) | `source`, `create`, `correct` |
| [item-mapping.ts](../../be/api/src/modules/extraction/item-mapping.ts) | Đổi locator Excel thành dòng và cột, kiểm STT |
| [extract-requirements.stage.ts](../../be/worker/src/stages/extract-requirements.stage.ts) | Nhận job, kiểm phiên bản và lưu kết quả cùng nguồn |
| [extract.py](../../ai/app/pipelines/requirements/extract.py) | Cách phân tích toán tử, khoảng, AND/OR và trường hợp mơ hồ |
| [migration.sql](../../be/database/prisma/migrations/20261123000000_requirement_extraction/migration.sql) | Bốn bảng, khóa ngoại ghép và phạm vi tenant |
| [extraction-panel.tsx](../../fe/src/features/tenders/item-mapping/extraction-panel.tsx) | Form chọn nguồn, xem trước Excel và checklist |

## Tự thử trên giao diện

1. Dùng OWNER, ADMIN, BID_MANAGER hoặc ANALYST. Vào **Hồ sơ thầu → mở một hồ sơ có lot → Yêu cầu kỹ thuật**.
2. Chọn tài liệu đã được liên kết với hồ sơ và đã đọc thành công. Chọn một lot, rồi chọn **Áp dụng toàn lot** hoặc một STT.
3. Bấm **Trích xuất yêu cầu**. Khi checklist hiện, bấm **Mở nguồn** rồi thử **Hiệu chỉnh** với một lý do.
4. Với Excel, tạo một sheet có tiêu đề dòng 1 gồm `STT, Tên hàng hóa, Số lượng, Đơn vị, Yêu cầu`. Dòng 2 có thể dùng `02, Máy theo dõi, 2, cái, Bắt buộc điện áp từ 100 đến 240 V và tần số ít nhất 50 Hz`. Tải tệp, chờ đọc, chọn **Nhập dòng theo cột Excel**, chọn A–E, xem trước rồi xác nhận.

Chạy kiểm thử bộ quy tắc bằng `pnpm -C be test:ai`. Sau khi khởi động DB Docker dành cho test và áp dụng migration local, dùng `pnpm -C be test:db` để chạy luồng API → worker → FastAPI → PostgreSQL. [Ca tích hợp bước 07](../../be/api/test/integration/extraction-step7.test.ts)

## Câu hỏi ôn phỏng vấn

- **Vì sao không cho FastAPI quyết định requirement thuộc item nào?** Vì lot/item là dữ liệu nghiệp vụ có quyền truy cập và ràng buộc theo tenant. API xác nhận phạm vi trước khi đưa việc cho worker.
- **Vì sao luồng Excel cần xem trước và xác nhận?** Cột hoặc dòng bắt đầu nhập sai có thể tạo item sai hàng loạt. Xem trước cho người dùng kiểm STT, số lượng và cột yêu cầu trước khi ghi thật.
- **Làm sao kiểm tra lại kết quả sau khi người dùng sửa?** Mở bản sửa hiện hành, bản trích xuất ban đầu và locator của phiên bản nguồn. Câu gốc không bị ghi đè khi thêm bản sửa.
