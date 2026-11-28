import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { DocumentDetail } from '../src/features/documents/api'
import type { Requirement, Rule, RunSummary } from '../src/features/tenders/item-mapping/api'
import { ExtractionPanel } from '../src/features/tenders/item-mapping/extraction-panel'

const api = vi.hoisted(() => ({
  createExtraction: vi.fn(),
  getExtraction: vi.fn(),
  listExtractions: vi.fn(),
  previewMapping: vi.fn(),
  getDocumentSources: vi.fn(),
}))
vi.mock('../src/features/tenders/item-mapping/api', () => api)
vi.mock('../src/features/documents/api', () => ({ getDocumentSources: api.getDocumentSources }))

const document = {
  id: 'document-1',
  title: 'Thông số kỹ thuật',
  versions: [{ id: 'version-1', versionLabel: 'v1', status: 'READY', parseStatus: 'READY',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
} as DocumentDetail

const summary: RunSummary = {
  id: 'run-1', lotId: 'lot-1', documentId: 'document-1', documentTitle: document.title,
  versionId: 'version-1', versionLabel: 'v1', status: 'COMPLETED', errorCode: null,
  total: 2, flags: [], createdAt: '2026-11-25T10:00:00Z',
}

function requirement(requirementNo: number, attribute: string, flags: string[], revision: number): Requirement {
  const rule: Rule = {
    logic: 'SINGLE', mandatory: true, flags,
    conditions: [{ attribute, operator: 'GTE', expected: '12', unit: 'kênh', qualifiers: '' }],
  }
  return {
    id: `requirement-${requirementNo}`, requirementNo,
    scope: 'LOT_GLOBAL', itemId: null, itemNo: null, itemName: null, rawText: 'Yêu cầu tối thiểu 12 kênh',
    original: rule, current: rule, revision, sources: [],
  }
}

function openPanel() {
  render(<ExtractionPanel slug="demo" tenderId="tender-1"
    lots={[{ id: 'lot-1', code: 'L01', name: 'Thiết bị', items: [] }]}
    documents={[document]} canWrite onRefresh={() => {}} onImport={() => {}} />)
}

beforeEach(() => {
  vi.resetAllMocks()
  api.listExtractions.mockResolvedValue([])
  api.getDocumentSources.mockResolvedValue({ units: [{ label: 'Kỹ thuật' }] })
})
afterEach(cleanup)

it('filters loaded requirements by their current review flag or revision', async () => {
  api.listExtractions.mockResolvedValue([summary])
  api.getExtraction.mockResolvedValue({
    ...summary,
    requirements: [requirement(1, 'Số kênh ECG', ['NEEDS_REVIEW'], 0), requirement(2, 'Số kênh đo', [], 1)],
    nextAfter: null,
  })
  openPanel()
  await screen.findByText('Yêu cầu 01')
  const filters = within(screen.getByRole('group', { name: 'Lọc yêu cầu đã tải' }))
  fireEvent.click(filters.getByRole('button', { name: 'Cần kiểm tra' }))
  expect(screen.getByText('Yêu cầu 01')).toBeTruthy()
  expect(screen.queryByText('Yêu cầu 02')).toBeNull()
  fireEvent.click(filters.getByRole('button', { name: 'Đã hiệu chỉnh' }))
  expect(screen.queryByText('Yêu cầu 01')).toBeNull()
  expect(screen.getByText('Yêu cầu 02')).toBeTruthy()
  fireEvent.click(filters.getByRole('button', { name: 'Tất cả' }))
  expect(screen.getByText('Yêu cầu 01')).toBeTruthy()
})

it('submits the confirmed workbook mapping from the preview panel', async () => {
  api.previewMapping.mockResolvedValue({
    previewHash: 'confirmed-preview',
    rows: [{ row: 2, itemNo: '02', name: 'Máy theo dõi', quantity: 2, unit: 'cái',
      existing: false, requirement: 'Tối thiểu 12 kênh' }],
  })
  api.createExtraction.mockResolvedValue(summary)
  api.getExtraction.mockResolvedValue({ ...summary, requirements: [], nextAfter: null })
  openPanel()
  fireEvent.change(screen.getByLabelText('Cách gán yêu cầu'), { target: { value: 'MAPPING' } })
  await screen.findByRole('option', { name: 'Kỹ thuật' })
  fireEvent.click(screen.getByRole('button', { name: 'Xem trước ánh xạ' }))
  const preview = await screen.findByRole('region', { name: 'Xem trước dữ liệu Excel' })
  expect(within(preview).getByText('Máy theo dõi')).toBeTruthy()
  expect(api.createExtraction).not.toHaveBeenCalled()
  fireEvent.click(within(preview).getByRole('button', { name: 'Xác nhận nhập và trích xuất' }))
  await waitFor(() => expect(api.createExtraction).toHaveBeenCalledWith('demo', 'tender-1', expect.objectContaining({
    lotId: 'lot-1', versionId: 'version-1', previewHash: 'confirmed-preview',
    mapping: expect.objectContaining({ itemNo: 'A', requirement: 'E' }),
  })))
})
