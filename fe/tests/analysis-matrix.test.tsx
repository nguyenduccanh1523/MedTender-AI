import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AnalysisMatrix } from '../src/features/analysis/analysis-matrix'
import type { MatchPage, MatchRow } from '../src/features/analysis/api'

const mocks = vi.hoisted(() => ({
  getAnalysis: vi.fn(),
  listMatches: vi.fn(),
  getDocumentDetail: vi.fn(),
  viewer: vi.fn(),
}))
vi.mock('../src/features/analysis/api', () => ({ getAnalysis: mocks.getAnalysis, listMatches: mocks.listMatches }))
vi.mock('../src/features/documents/api', () => ({ getDocumentDetail: mocks.getDocumentDetail }))
vi.mock('../src/features/evidence-viewer/evidence-viewer', () => ({
  EvidenceViewer: (props: { initialSource: { ordinal: number } }) => {
    mocks.viewer(props)
    return <div role="dialog">Nguồn {props.initialSource.ordinal}</div>
  },
}))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const row: MatchRow = {
  position: 1, itemId: 'item-1', itemNo: '01', itemName: 'Máy theo dõi', requirementId: 'req-1',
  requirementNo: 1, requirementRevision: 0, requirementText: 'Điện áp tối thiểu 200 V',
  productVersionId: 'prod-v1', productName: 'Monitor M12', productVersionLabel: 'v1', sku: 'MON-12',
  modelCode: 'M12', status: 'PASS', reason: 'RULE_MET',
  trace: [{ index: 0, attribute: 'Điện áp', status: 'PASS', reason: 'RULE_MET', comparison: '220 ≥ 200 V', specIds: ['s1'] }],
  requirementEvidence: [],
  productEvidence: [{ documentId: 'doc-1', versionId: 'ver1', title: 'Tài liệu kỹ thuật', versionLabel: 'v1',
    ordinal: 17, unitIndex: 2, locator: { kind: 'xlsx', sheet: 'Thông số', range: 'C9' }, quote: 'Điện áp: 220 V', specId: 's1' }],
}
const page: MatchPage = {
  total: 28, nextCursor: 25,
  summary: { engine: 'deterministic-v1', PASS: 1, FAIL: 1, UNKNOWN: 24, NEEDS_REVIEW: 2,
    externalPolicy: 'POLICY_BLOCKED_EXTERNAL_AI' },
  rows: [row],
}

it('shows the requirement, comparison and exact source and refetches after filtering', async () => {
  mocks.getAnalysis.mockResolvedValue({ items: [{ itemId: 'item-1', itemNo: '01', itemName: 'Máy theo dõi', candidateVersions: [{
    id: 'prod-v1', productName: 'Monitor M12', sku: 'MON-12', modelCode: 'M12', versionLabel: 'v1',
  }] }] })
  mocks.listMatches.mockResolvedValue(page)
  mocks.getDocumentDetail.mockResolvedValue({ id: 'doc-1', versions: [{ id: 'ver1', status: 'READY', parseStatus: 'READY' }] })
  render(<AnalysisMatrix slug="demo" tenderId="tender-1" runId="run-1" />)

  const results = await screen.findByRole('region', { name: 'Kết quả so sánh' })
  expect(within(results).getByText('220 ≥ 200 V')).toBeTruthy()
  expect(screen.getByText('v1 · Thông số · C9')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^Mở nguồn$/ }))
  await screen.findByRole('dialog')
  expect(mocks.viewer).toHaveBeenCalledWith(expect.objectContaining({
    initialSource: expect.objectContaining({ versionId: 'ver1', unitIndex: 2, ordinal: 17 }),
  }))

  const filters = screen.getByRole('group', { name: 'Lọc theo kết quả' })
  fireEvent.click(within(filters).getByRole('button', { name: /Thiếu bằng chứng/ }))
  await waitFor(() => expect(mocks.listMatches).toHaveBeenCalledWith('demo', 'tender-1', 'run-1',
    expect.objectContaining({ status: 'UNKNOWN', after: 0 }), expect.any(AbortSignal)))
  await screen.findByRole('region', { name: 'Danh sách yêu cầu' })
  fireEvent.click(screen.getByRole('button', { name: 'Sau' }))
  await waitFor(() => expect(mocks.listMatches).toHaveBeenCalledWith('demo', 'tender-1', 'run-1',
    expect.objectContaining({ status: 'UNKNOWN', after: 25 }), expect.any(AbortSignal)))
})
