import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AnalysisPreview, AnalysisRun } from '../src/features/analysis/api'
import { AnalysisWorkbench } from '../src/features/analysis/analysis-workbench'

const api = vi.hoisted(() => ({
  analysisEventsUrl: () => '/test-events',
  getAnalysisOptions: vi.fn(), previewAnalysis: vi.fn(), createAnalysis: vi.fn(),
  listAnalyses: vi.fn(), getAnalysis: vi.fn(), cancelAnalysis: vi.fn(),
}))
vi.mock('../src/features/analysis/api', () => api)

const run: AnalysisRun = {
  id: 'run-1', tenderId: 'tender-1', lotId: 'lot-1', lotCode: 'L01', lotName: 'Thiết bị',
  extractionRunId: 'checklist-1', pairCount: 2, candidateCount: 1, canCancel: false,
  createdAt: '2026-11-25T11:00:00Z',
  job: { id: 'job-1', runId: 'run-1', status: 'READY', stage: 'READY', attempts: 1, completedPairs: 0, cancelRequested: false,
    errorCode: null, updatedAt: '2026-11-25T11:01:00Z' },
}

const preview: AnalysisPreview = {
  previewHash: 'sha256-preview', pairCount: 2, commonCount: 1, candidateCount: 1,
  documentTitle: 'Tài liệu kỹ thuật', versionLabel: 'v1',
  items: [{ itemId: 'item-1', itemNo: '1', itemName: 'Monitor', pairCount: 2, candidateCount: 1, requirementCount: 2,
    candidateVersions: [{ id: 'version-1', productName: 'Compact Monitor', sku: 'MON-12', modelCode: 'M12', versionLabel: 'v1' }] }],
  limits: { perItem: 10, candidates: 50, pairs: 10000, requirements: 2000 },
}

function open(canStart: boolean) {
  render(<AnalysisWorkbench slug="demo" tenderId="tender-1" canStart={canStart}
    lots={[{ id: 'lot-1', code: 'L01', name: 'Thiết bị', items: [
      { id: 'item-1', itemNo: '1', name: 'Monitor', quantity: '1', unit: 'cái', description: null },
    ] }]} />)
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('EventSource', undefined)
  api.listAnalyses.mockResolvedValue([])
  api.getAnalysisOptions.mockResolvedValue({
    checklists: [{ id: 'checklist-1', lotId: 'lot-1', documentTitle: 'Tài liệu kỹ thuật', versionLabel: 'v1', total: 2 }],
    versions: [{ id: 'version-1', productName: 'Compact Monitor', sku: 'MON-12', modelCode: 'M12', versionLabel: 'v1' }],
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('previews the selected item and reuses the request key after a failed delivery', async () => {
  api.previewAnalysis.mockResolvedValue(preview)
  api.createAnalysis.mockRejectedValueOnce(new Error('Mạng tạm thời gián đoạn')).mockImplementationOnce(async () => {
    api.listAnalyses.mockResolvedValue([run])
    return run
  })
  open(true)
  fireEvent.click(screen.getByRole('button', { name: 'Lần phân tích mới' }))
  await screen.findByRole('option', { name: /Tài liệu kỹ thuật/ })
  fireEvent.change(screen.getByLabelText('Checklist yêu cầu'), { target: { value: 'checklist-1' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /Compact Monitor/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra số cặp' }))
  await screen.findByRole('heading', { name: 'Xác nhận đầu vào' })
  expect(screen.getByText('2 yêu cầu × 1 ứng viên')).toBeTruthy()
  expect(api.createAnalysis).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Tạo lần phân tích' }))
  await screen.findByText('Mạng tạm thời gián đoạn')
  fireEvent.click(screen.getByRole('button', { name: 'Tạo lần phân tích' }))
  await screen.findByRole('region', { name: 'Tiến độ lần phân tích' })
  expect(api.createAnalysis.mock.calls[0]).toEqual(api.createAnalysis.mock.calls[1])
  expect(api.createAnalysis).toHaveBeenCalledWith('demo', 'tender-1', {
    lotId: 'lot-1', extractionRunId: 'checklist-1', candidates: [{ itemId: 'item-1', productVersionId: 'version-1' }],
    previewHash: 'sha256-preview',
  }, expect.any(String))
})

it('summarizes progress in read-only mode and loads the snapshot summary on demand', async () => {
  api.listAnalyses.mockResolvedValue([run])
  api.getAnalysis.mockResolvedValue({ ...run, documentTitle: preview.documentTitle, versionLabel: 'v1',
    documentCount: 1, items: preview.items })
  open(false)
  await screen.findByRole('region', { name: 'Tiến độ lần phân tích' })
  expect(screen.queryByRole('button', { name: 'Lần phân tích mới' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Hủy tác vụ' })).toBeNull()
  expect(api.getAnalysis).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Xem bản chốt' }))
  await waitFor(() => expect(screen.getByText('Tài liệu kỹ thuật')).toBeTruthy())
})
