import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ReportPanel } from '../src/features/reports/report-panel'
import { ReviewPanel } from '../src/features/reviews/review-panel'
import type { ReviewState } from '../src/features/reviews/api'

const mocks = vi.hoisted(() => ({
  submitReview: vi.fn(), decideReview: vi.fn(), listReports: vi.fn(), createReport: vi.fn(),
}))
vi.mock('../src/features/reviews/api', () => ({ submitReview: mocks.submitReview, decideReview: mocks.decideReview }))
vi.mock('../src/features/reports/api', () => ({ listReports: mocks.listReports, createReport: mocks.createReport }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
const scope = { slug: 'demo', tenderId: 'tender', runId: 'run' }

it('supplies the current review revision and requires a reason when requesting changes', async () => {
  const state: ReviewState = { submitted: true, canSubmit: false, canDecide: true, canOverride: true, events: [],
    reviewRevision: 3, decisionBlock: null }
  mocks.decideReview.mockResolvedValue({ ...state, reviewRevision: 4, canDecide: false })
  const changed = vi.fn()
  render(<ReviewPanel scope={scope} state={state} status="REVIEW_REQUIRED" onChange={changed} />)
  fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu chỉnh sửa' }))
  expect((screen.getByRole('button', { name: 'Xác nhận' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Lý do yêu cầu chỉnh sửa'), { target: { value: 'Kiểm tra và bổ sung bằng chứng.' } })
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }))
  await waitFor(() => expect(mocks.decideReview).toHaveBeenCalledWith(scope, {
    decision: 'REQUEST_CHANGES', reviewRevision: 3, reason: 'Kiểm tra và bổ sung bằng chứng.',
  }))
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ reviewRevision: 4 }))
})

it('offers Approved only when the API grants it and builds the report download list', async () => {
  const exportRow = { id: 'report', format: 'XLSX', kind: 'APPROVED', status: 'READY', reviewRevision: 3,
    createdAt: '2026-11-25T10:00:00Z', downloadUrl: '/api/v1/reports/report/download', errorCode: null }
  mocks.listReports.mockResolvedValueOnce({ canDraft: true, canApproved: true, exports: [] })
    .mockResolvedValue({ canDraft: true, canApproved: true, exports: [exportRow] })
  mocks.createReport.mockResolvedValue(exportRow)
  render(<ReportPanel scope={scope} reviewRevision={3} approved />)
  const panel = screen.getByRole('region', { name: 'Báo cáo xuất' })
  const action = await within(panel).findByRole('button', { name: 'Tạo báo cáo' })
  fireEvent.change(within(panel).getByLabelText('Loại báo cáo'), { target: { value: 'APPROVED' } })
  fireEvent.change(within(panel).getByLabelText('Định dạng'), { target: { value: 'XLSX' } })
  fireEvent.click(action)
  await waitFor(() => expect(mocks.createReport).toHaveBeenCalledWith(scope, { format: 'XLSX', kind: 'APPROVED' }))
  expect((await within(panel).findByRole('link', { name: 'Tải XLSX' })).getAttribute('href')).toBe(exportRow.downloadUrl)
})
