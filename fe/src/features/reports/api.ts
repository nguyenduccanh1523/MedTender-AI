import type { components } from '@medtender/contracts/api'
import { api } from '../../lib/api/client'
import { runPath, type RunScope } from '../reviews/api'

type Schema = components['schemas']
export type ExportInput = Schema['ExportInputDto']
export type ReportExport = Schema['ReportExportDto']
export type ReportState = Schema['ReportsDto']

export const listReports = (scope: RunScope, signal?: AbortSignal) => api<ReportState>(`${runPath(scope)}/exports`, { signal })
export const createReport = (scope: RunScope, input: ExportInput) => api<ReportExport>(`${runPath(scope)}/exports`, {
  method: 'POST', body: JSON.stringify(input),
})
