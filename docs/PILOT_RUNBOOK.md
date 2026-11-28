# MedTender AI · Runbook bước 11

Bước 11 hiện có môi trường staging local dành cho dữ liệu tổng hợp. Kết quả được dùng để chuẩn bị quyết định GO/NO-GO trước khi nhận hồ sơ thật. Quy trình được đối chiếu với mục GO-01–GO-12 trong tài liệu vận hành của dự án. [Tài liệu vận hành](MedTender_AI_File_05_v1_1.docx)

## Chạy staging local

Docker Compose build FE, API, worker và FastAPI thành bốn image riêng. Image migration chỉ chạy khi cần cập nhật schema. FE nhận kết nối tại loopback. API vào được mạng frontend và mạng dữ liệu. PostgreSQL, Redis, worker và FastAPI nằm trong mạng dữ liệu. API và worker đọc cùng kho tệp local của stack.

Chạy từ thư mục gốc sau khi cài Docker, Node 24, pnpm, môi trường Python của dự án và Chromium cho Playwright.

```bash
pilot_dir=$(mktemp -d)
bash be/infra/staging/make-env.sh "$pilot_dir/staging.env" 3300 pilot-local
docker compose -p medtender-pilot-local --env-file "$pilot_dir/staging.env" \
  -f be/infra/compose.staging.yaml up --build -d --wait --wait-timeout 120
```

Mở [staging local](http://127.0.0.1:3300). Dữ liệu và file thuộc các volume của project Docker đã chọn. Dùng lại đúng file môi trường khi khởi động bằng các volume đó. Các script diễn tập chỉ nhận tên project bắt đầu bằng `medtender-pilot-`. Dùng tên khác nếu cần tạo bộ volume mới. Môi trường dev đọc `.env` ở gốc theo hướng dẫn hiện có. [Cấu hình local](README.md)

### Kiểm thử browser và job

```bash
pnpm -C fe exec playwright install chromium
(
  set -a
  source "$pilot_dir/staging.env"
  set +a
  export PILOT_E2E_ORIGIN="$APP_ORIGIN"
  bash be/infra/staging/seed-fixtures.sh medtender-pilot-local "$pilot_dir/staging.env"
  pnpm -C fe test:e2e
)
bash be/infra/staging/build-checks.sh
pnpm -C be test:db
pnpm -C be test:redis
(cd ai && PYTHONPATH=. .venv/bin/python ../be/infra/staging/benchmark.py)
```

Test DB và Redis dùng hạ tầng kiểm thử local theo README. Playwright dùng bốn tài khoản tổng hợp và hai tổ chức trong PostgreSQL của Compose. Test bắt đầu ở màn hình đăng nhập và đọc nội dung thật của file báo cáo đã tải. Tài liệu hồ sơ mang nhãn `CONFIDENTIAL`. Test khẳng định kết quả của policy là `POLICY_BLOCKED_EXTERNAL_AI`, người phân tích bị từ chối duyệt và tổ chức thứ hai bị từ chối đọc kết quả. Test tích hợp DB kiểm tra retry, cancel tại điểm commit, giao lại job trùng và phục hồi khi Redis tạm lỗi.

## Migration, backup, restore, rollback

```bash
bash be/infra/staging/make-env.sh "$pilot_dir/recovery.env" 3301 pilot-local
bash be/infra/staging/upgrade-drill.sh medtender-pilot-upgrade "$pilot_dir/recovery.env"
bash be/infra/staging/backup-restore.sh \
  medtender-pilot-local "$pilot_dir/staging.env" \
  medtender-pilot-restore "$pilot_dir/recovery.env"
```

Upgrade bắt đầu ở schema bước 10 (18 migrations), tạo một tổ chức tổng hợp, áp dụng migration mới và kiểm tra lại tổ chức, pgvector, quyền của runtime role và FORCE RLS. Restore cần project đích mới. Script dừng các tiến trình ghi ở nguồn, chụp PostgreSQL và vault cùng một cửa sổ, xác nhận checksum của bộ backup rồi khởi động lại nguồn. Đích khôi phục vào volume riêng. Mỗi file đã sạch và mỗi báo cáo sẵn sàng được đối chiếu kích thước và SHA-256 với dòng tương ứng trong DB. Redis được khởi tạo mới. Dữ liệu job bền vững và outbox nằm ở PostgreSQL.

Để rollback, chốt tag hoặc digest của bộ FE/API/worker/AI đã kiểm thử với schema hiện tại. Đưa staging vào thời gian bảo trì, chuyển bốn image về cùng release đã kiểm thử, giữ nguyên DB và vault. Chạy smoke đăng nhập, mở kết quả đã duyệt, tải báo cáo, theo dõi backlog và readiness. Script diễn tập chỉ thao tác với Docker local.

```bash
bash be/infra/staging/rollback.sh medtender-pilot-restore "$pilot_dir/recovery.env" <previous-image-tag>
```

Nếu schema mới làm phiên bản trước mất tương thích, xử lý theo kế hoạch chuyển đổi hoặc khôi phục DB và kho file cùng một mốc đã chốt. Cần ghi thời gian, dữ liệu có nguy cơ mất và người phê duyệt trước khi chọn khôi phục. Với pilot thật, diễn tập trên database, object store có versioning và máy chủ dự kiến. Đo RPO ≤24 giờ và RTO ≤4 giờ bằng dữ liệu của môi trường đó.

## Vận hành và cổng chất lượng

- `/health/live` xác nhận API còn phản hồi. `/health/ready` kiểm tra khóa JWT, DB, Redis, kho tệp, dịch vụ AI nội bộ và ClamAV khi bật yêu cầu quét. Worker có probe riêng. Không đưa các endpoint nội bộ qua rewrite của FE.
- Prometheus thu từ `api:3001/internal/metrics` trong mạng riêng. Dùng job `medtender-api` và secret chứa `OPERATIONS_TOKEN` cho bearer auth. Endpoint trả 404 khi thiếu quyền. Gắn cấu hình [cảnh báo](../be/infra/staging/observability/pilot-alerts.yml) vào Prometheus và gửi thử một cảnh báo tới người trực trước khi chốt GO-10.
- Metrics có histogram độ trễ API, bộ đếm theo nhóm mã HTTP, độ dài hàng chờ analysis và tổng trạng thái job phân tích, parse, trích xuất, xuất báo cáo. Các nhãn dùng nhóm thao tác và trạng thái. Khi bật pilot, chi phí external AI là 0 vì policy chặn gọi provider ngoài.
- Workflow [Pilot checks](../.github/workflows/pilot-checks.yml) gồm build và test, so sánh contract sinh lại, quét dependency và Trivy. Chạy quét local bằng `bash be/infra/staging/scan-images.sh pilot-local`. Finding HIGH/CRITICAL làm quét trả lỗi. Rà soát kết quả theo từng image và base image trước khi đánh dấu release đạt.
- Tài liệu thật cần secret riêng qua secret manager, kho private, TLS tại ingress và ClamAV reachable qua mạng riêng. Với `MEDTENDER_PILOT=1` và `CLAMAV_HOST` đang hoạt động, upload chỉ chuyển sang `CLEAN` khi scanner xác nhận. Nếu scanner tạm lỗi, API trả 503 để người dùng thử hoàn tất lại. Cần đặt giới hạn INSTREAM tương ứng với kích thước hồ sơ được phép và kiểm tra scanner có định nghĩa cập nhật.

## Diễn tập ClamAV và HTTPS

Tạo project staging mới bằng `make-env.sh` và dùng overlay `compose.clamav.yaml`. ClamAV nằm trên mạng scanner nội bộ với cổng 3310 chỉ dùng giữa các container. Mạng cập nhật riêng cho phép FreshClam tải chữ ký. Volume chữ ký được giữ qua lần khởi động. [ClamAV Docker](https://docs.clamav.net/manual/Installing/Docker.html)

```bash
pilot_dir=$(mktemp -d)
bash be/infra/staging/make-env.sh "$pilot_dir/staging.env" 3302 pilot-scanner
stack=(docker compose -p medtender-pilot-scanner --env-file "$pilot_dir/staging.env"
  -f be/infra/compose.staging.yaml -f be/infra/compose.clamav.yaml)
node be/infra/staging/clamav-drill.mjs signature > "$pilot_dir/canary.hdb"
"${stack[@]}" create clamav
"${stack[@]}" cp "$pilot_dir/canary.hdb" clamav:/var/lib/clamav/medtender-canary.hdb
"${stack[@]}" up --build -d --wait --wait-timeout 240
(
  set -a
  source "$pilot_dir/staging.env"
  set +a
  export PILOT_E2E_ORIGIN="$APP_ORIGIN"
  bash be/infra/staging/seed-fixtures.sh medtender-pilot-scanner "$pilot_dir/staging.env"
  node be/infra/staging/clamav-drill.mjs
  pnpm -C fe test:e2e
)
```

Ca kiểm thử nhận một PDF sạch và cách ly một PDF lành tính có chữ ký thử. Chạy chế độ `outage` của script khi dừng ClamAV trong chính project diễn tập để xác nhận API trả 503 và trạng thái file vẫn là `PENDING`. Sau test khởi động lại ClamAV và đợi readiness. Chữ ký thử chỉ dùng với dữ liệu tổng hợp.

Để kiểm thử HTTPS local sau khi kết thúc kiểm thử HTTP, thêm overlay TLS vào cùng project. Caddy dùng CA local, chuyển HTTP 3380 sang HTTPS 3343 và giữ FE/API trong mạng riêng. Dùng CA vừa tạo cho lệnh curl. [Caddy HTTPS local](https://caddyserver.com/docs/automatic-https#local-https)

```bash
"${stack[@]}" -f be/infra/compose.tls-rehearsal.yaml up -d --wait
"${stack[@]}" -f be/infra/compose.tls-rehearsal.yaml \
  cp ingress:/data/caddy/pki/authorities/local/root.crt "$pilot_dir/localhost-ca.crt"
curl --cacert "$pilot_dir/localhost-ca.crt" https://localhost:3343/login
curl -I http://localhost:3380/login
```

Với pilot thật cần tên miền và máy chủ đích, project Supabase riêng, kho private và người nhận cảnh báo. Kiểm tra lại migration, RLS, đường upload/download, chính sách email và runbook khôi phục trên chính môi trường đó.

## GO/NO-GO cho pilot thật

| Cổng | Kết quả hiện có | Điều kiện chốt ở môi trường pilot |
| --- | --- | --- |
| GO-01 TLS | Staging loopback dùng HTTP | HTTPS, chuyển hướng, tự gia hạn và kiểm tra chứng chỉ |
| GO-02 Mạng | DB, Redis, worker và AI nằm trong mạng Compose riêng | Rà firewall, ingress và quyền quản trị trên máy chủ đích |
| GO-03 Secrets và build | Secret staging tách riêng, audit BE/FE qua ngưỡng HIGH sau khi nâng Next.js, Multer và Effect | Xử lý phát hiện HIGH/CRITICAL còn lại của image, cấp key riêng và kiểm tra log |
| GO-04 DB | DB trống và nâng cấp 18 → 19 đã chạy, kiểm tra pgvector và RLS | Xác nhận vai trò, migration status và RLS trên DB pilot |
| GO-05 File | ClamAV thật đã kiểm tra PDF sạch, cách ly chữ ký thử, chặn tải và trả 503 khi scanner dừng | Xác nhận chữ ký cập nhật và kiểm tra kho private trên hạ tầng đích |
| GO-06 AI và bằng chứng | Kiểm thử instruction trong tài liệu, schema, kiểm tra nguồn và bộ matching có nhãn | Duyệt nguồn dữ liệu pilot, chạy lại fixture, giữ external AI OFF |
| GO-07 E2E | Chromium chạy hết luồng đến XLSX/PDF | Chạy lại trên ingress nội bộ và tài khoản thử nghiệm của pilot |
| GO-08 Job | Test outbox, giao trùng, retry và cancel đã chạy | Kiểm tra giới hạn và phản ứng khi worker mất kết nối ở môi trường đích |
| GO-09 Khôi phục | Khôi phục riêng PostgreSQL và vault, đối chiếu checksum | Diễn tập với kho đích có versioning, lịch backup và bằng chứng RPO/RTO |
| GO-10 Quan sát | Metrics đã kiểm tra quyền và có rules mẫu | Thu thập metrics, log, tracing và kiểm tra cảnh báo đến người trực |
| GO-11 Tài nguyên và chi phí | Matcher giới hạn cặp, worker phân tích chạy tối đa hai job song song mỗi process, AI ngoài tắt | Chạy tải đồng thời và chốt quota trên cấu hình thật. Provider 429 chỉ cần diễn tập trước khi bật external AI |
| GO-12 Rollback | Chuyển về bộ image staging trước trên DB đã restore, đăng nhập và tải lại PDF đã duyệt thành công | Ghi nhận bộ image trước đã được phê duyệt và test tương thích trên staging của release |

**Kết luận** — Staging local đã dùng được để kiểm thử tổng hợp. Pilot thật đang ở trạng thái NO-GO cho đến khi xác nhận các cổng còn mở.

Lần kiểm tra local có 106 test API/worker/FE/AI và 20 test tích hợp PostgreSQL/Redis đạt. Playwright trên bản image cuối đi hết luồng trong 33,4 giây. OpenAPI sinh lại trùng bản lưu. Promtool xác thực cả 5 rules. Trivy quét được cả 5 image và còn phát hiện HIGH/CRITICAL ở image hệ điều hành và một số dependency đi kèm.

Trong lần diễn tập local, snapshot mất 17 giây và restore mất 38 giây. Bản khôi phục có hai tổ chức và 7 object đã đối chiếu đúng SHA-256 và kích thước trong DB. Các số đo này sử dụng bộ dữ liệu tổng hợp trên một máy.
