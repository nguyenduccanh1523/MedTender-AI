import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const slug = 'benh-vien-med-tender-demo'
const org = `/api/v1/organizations/${slug}`
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const headers = { 'x-medtender-request': 'web' }

function fixture(command: string, path: string) {
  const python = process.env.PILOT_PYTHON || resolve('../ai/.venv/bin/python')
  const result = spawnSync(python, ['e2e/synthetic-documents.py', command, path], { encoding: 'utf-8' })
  expect(result.status, result.stderr || result.error?.message).toBe(0)
}

async function actor(browser: Browser, role: string) {
  const page = await browser.newPage()
  await page.goto('/login')
  await page.getByLabel('Email', { exact: true }).fill(`${role}@medtender.demo`)
  await page.getByLabel('Mật khẩu', { exact: true }).fill(process.env.PILOT_E2E_PASSWORD!)
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Chọn tổ chức' })).toBeVisible()
  await page.locator(`a[href="/${slug}"]`).first().click()
  await expect(page).toHaveURL(new RegExp(`/${slug}$`))
  return page
}

async function get<T>(client: APIRequestContext, path: string) {
  const response = await client.get(path)
  expect(response.ok(), `GET ${path}: ${response.status()}`).toBeTruthy()
  return await response.json() as T
}

async function post<T>(client: APIRequestContext, path: string, data = {}) {
  const response = await client.post(path, { headers, data })
  expect(response.ok(), `POST ${path}: ${response.status()} ${await response.text()}`).toBeTruthy()
  return await response.json() as T
}

async function consent(page: Page) {
  const path = org + '/documents/policy-consent'
  const status = await get<{ hasConsented: boolean; currentPolicyVersion: string }>(page.request, path)
  if (!status.hasConsented) await post(page.request, path, {
    policyVersion: status.currentPolicyVersion, termsAccepted: true, privacyAccepted: true, aiNoticeAccepted: true,
  })
}

type Document = { id: string; latestVersion: { id: string; parseStatus: string } }
type Run = { id: string; job: { status: string } }

async function parseReady(page: Page, documentId: string) {
  const url = `${org}/documents/${documentId}`
  await expect.poll(async () => (await get<Document>(page.request, url)).latestVersion?.parseStatus, {
    timeout: 55_000, intervals: [500, 1000, 1500],
  }).toBe('READY')
  return (await get<Document>(page.request, url)).latestVersion.id
}

async function createCatalog(page: Page, folder: string, code: string) {
  await consent(page)
  const paths = org + '/catalog/products'
  const product = await post<{ id: string; latestVersion: { id: string } | null }>(page.request, paths, {
    sku: `PILOT-${code}`, name: `Monitor Pilot ${code}`, brand: 'Synthetic', modelCode: 'PILOT-M12',
  })
  const version = product.latestVersion ?? await post<{ id: string }>(page.request, `${paths}/${product.id}/versions`, { modelCode: 'PILOT-M12' })
  const file = await readFile(join(folder, 'catalog.xlsx'))
  const intent = await post<{ documentId: string; uploadUrl: string; uploadToken: string; versionNumber: number }>(page.request, org + '/documents/upload-intents', {
    title: `Brochure tổng hợp ${code}`, originalFilename: 'catalog.xlsx', mimeType: mime,
    classification: 'INTERNAL', documentType: 'CATALOG_EVIDENCE', productId: product.id, sizeBytes: file.length,
    sha256: createHash('sha256').update(file).digest('hex'),
  })
  const sent = await page.request.put(intent.uploadUrl, { data: file, headers: {
    ...headers, 'Content-Type': mime, 'x-upload-token': intent.uploadToken,
  } })
  expect(sent.ok(), await sent.text()).toBeTruthy()
  await post(page.request, `${org}/documents/${intent.documentId}/versions/${intent.versionNumber}/complete`)
  const docVersion = await parseReady(page, intent.documentId)
  const versionPath = `${paths}/${product.id}/versions/${version.id}`
  await post(page.request, versionPath + '/specifications', {
    specKey: 'Điện áp', specValue: '220', unit: 'V', sourceLabel: 'Kỹ thuật!A1',
    sourceQuote: 'Điện áp: 220 V', documentVersionId: docVersion,
  })
  await post(page.request, versionPath + '/publish')
}

test('pilot synthetic tender from sign-in to independent approval and private exports', async ({ browser }) => {
  const folder = await mkdtemp(join(tmpdir(), 'medtender-e2e-'))
  const code = randomUUID().slice(0, 8)
  fixture('create', folder)
  try {
    const manager = await actor(browser, 'bid.manager')
    const title = `Hồ sơ tổng hợp Pilot ${code}`
    await manager.goto(`/${slug}/tenders/new`)
    await manager.getByLabel('Tên hồ sơ').fill(title)
    await manager.getByLabel('Mã tham chiếu').fill(`PILOT-${code}`)
    await manager.getByRole('button', { name: 'Tạo hồ sơ', exact: true }).click()
    await expect(manager.getByRole('heading', { name: title })).toBeVisible()
    const tenderPath = new URL(manager.url()).pathname
    const tenderId = tenderPath.split('/').at(-1)!
    const tender = `${org}/tenders/${tenderId}`
    await manager.getByRole('button', { name: /Thêm lot/ }).click()
    await manager.getByPlaceholder('Ví dụ: LOT-01').fill('LOT-01')
    await manager.getByPlaceholder('Ví dụ: Thiết bị theo dõi').fill('Máy theo dõi Pilot')
    await manager.getByRole('button', { name: 'Lưu lot' }).click()
    await manager.getByRole('button', { name: /Thêm dòng hàng hóa/ }).click()
    await manager.getByLabel('STT', { exact: true }).fill('01')
    await manager.getByLabel('Tên hàng hóa').fill('Monitor thử nghiệm')
    await manager.getByLabel('Số lượng').fill('1')
    await manager.getByLabel('Đơn vị').fill('cái')
    await manager.getByRole('button', { name: 'Lưu dòng hàng hóa' }).click()
    await expect(manager.getByText('Monitor thử nghiệm', { exact: true })).toBeVisible()
    await consent(manager)
    await manager.getByRole('tab', { name: /Tài liệu & E-HSMT/ }).click()
    await manager.getByRole('button', { name: /Tải tài liệu/ }).click()
    await manager.locator('input[type="file"]').setInputFiles({ name: 'tender.xlsx', mimeType: mime,
      buffer: await readFile(join(folder, 'tender.xlsx')) })
    await manager.locator('select').filter({ has: manager.locator('option[value="CONFIDENTIAL"]') }).selectOption('CONFIDENTIAL')
    const completed = manager.waitForResponse(response => response.url().includes('/versions/1/complete') && response.ok())
    await manager.getByRole('button', { name: /Bắt đầu tải lên/ }).click()
    const document = await (await completed).json() as Document
    const version = await parseReady(manager, document.id)

    const catalog = await actor(browser, 'catalog.manager')
    await createCatalog(catalog, folder, code)
    const analyst = await actor(browser, 'analyst')
    await analyst.goto(tenderPath)
    await analyst.getByRole('tab', { name: 'Yêu cầu kỹ thuật' }).click()
    await expect(analyst.getByLabel('Phiên bản tài liệu')).toHaveValue(version)
    await analyst.getByRole('button', { name: 'Trích xuất yêu cầu', exact: true }).click()
    await analyst.getByText('Câu gốc', { exact: true }).click()
    await expect(analyst.getByText('Bắt buộc Điện áp tối thiểu 200 V', { exact: true })).toBeVisible({ timeout: 55_000 })
    await analyst.getByRole('tab', { name: 'Phân tích', exact: true }).click()
    await analyst.getByRole('button', { name: /Lần phân tích mới/ }).click()
    const checklist = analyst.getByLabel('Checklist yêu cầu')
    await expect(checklist.locator('option')).toHaveCount(2)
    await checklist.selectOption({ index: 1 })
    await analyst.getByRole('checkbox', { name: new RegExp(`Monitor Pilot ${code}`) }).check()
    await analyst.getByRole('button', { name: 'Kiểm tra số cặp' }).click()
    await expect(analyst.getByRole('heading', { name: 'Xác nhận đầu vào' })).toBeVisible()
    await analyst.getByRole('button', { name: 'Tạo lần phân tích' }).click()
    let completedRun: Run[]
    await expect.poll(async () => {
      completedRun = await get<Run[]>(analyst.request, tender + '/analyses')
      return completedRun[0]?.job.status
    }, { timeout: 55_000 }).toBe('REVIEW_REQUIRED')
    const runId = completedRun![0].id
    const analysis = `${tender}/analyses/${runId}`
    const result = await get<{ summary: { PASS: number; externalPolicy: string } }>(analyst.request, analysis + '/matches')
    expect(result.summary).toMatchObject({ PASS: 1, externalPolicy: 'POLICY_BLOCKED_EXTERNAL_AI' })
    await analyst.getByRole('button', { name: 'Gửi thẩm định' }).click()
    await analyst.getByRole('button', { name: 'Xác nhận', exact: true }).click()
    await expect(analyst.getByText('Đang chờ quyết định của Reviewer.', { exact: true })).toBeVisible()
    expect((await analyst.request.post(analysis + '/reviews', { headers, data: { reviewRevision: 1, decision: 'APPROVE' } })).status()).toBe(403)

    const reviewer = await actor(browser, 'reviewer')
    await reviewer.getByRole('link', { name: 'Thẩm định', exact: true }).click()
    await reviewer.getByRole('listitem').filter({ hasText: title }).getByRole('link', { name: 'Mở bản thẩm định' }).click()
    await expect(reviewer.getByText('220 ≥ 200 V', { exact: true })).toBeVisible()
    await reviewer.getByRole('button', { name: 'Phê duyệt', exact: true }).click()
    await reviewer.getByRole('button', { name: 'Xác nhận', exact: true }).click()
    await expect(reviewer.getByRole('region', { name: 'Thẩm định độc lập' }).getByText('Đã phê duyệt').first()).toBeVisible()

    await manager.goto(`${tenderPath}?run=${runId}`)
    const panel = manager.getByRole('region', { name: 'Báo cáo xuất' })
    await expect(panel.getByRole('option', { name: 'Bản đã phê duyệt' })).toHaveCount(1)
    await panel.getByLabel('Loại báo cáo').selectOption('APPROVED')
    for (const format of ['PDF', 'XLSX'] as const) {
      await panel.getByLabel('Định dạng').selectOption(format)
      await panel.getByRole('button', { name: 'Tạo báo cáo' }).click()
      const link = panel.getByRole('link', { name: `Tải ${format}` })
      await expect(link).toBeVisible({ timeout: 50_000 })
      const ready = manager.waitForEvent('download')
      await link.click()
      const download = await ready
      const path = join(folder, download.suggestedFilename())
      await download.saveAs(path)
      if (format === 'PDF') expect((await readFile(path)).subarray(0, 5).toString()).toBe('%PDF-')
      else fixture('validate', path)
      const url = (await link.getAttribute('href'))!
      expect((await reviewer.request.get(url)).status()).toBe(404)
    }

    // The separate workspace has an active membership for this account but no tenant access to the tender.
    expect((await manager.request.get(analysis.replace(slug, 'pilot-isolation'))).status()).toBe(404)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
