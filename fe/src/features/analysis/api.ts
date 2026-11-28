import type { components } from '@medtender/contracts/api'
import { api } from '../../lib/api/client'

type Schema = components['schemas']
export type AnalysisInput = Schema['AnalysisInputDto']
export type AnalysisPreview = Schema['AnalysisPreviewDto']
export type AnalysisOptions = Schema['AnalysisOptionsDto']
export type CatalogOption = Schema['CatalogVersionOptionDto']
export type AnalysisRun = Schema['AnalysisRunDto']
export type AnalysisDetail = Schema['AnalysisDetailDto']
export type AnalysisJob = Schema['AnalysisJobDto']
export type AnalysisDashboard = Schema['AnalysisDashboardDto']

const workspace = (slug: string) => `/organizations/${encodeURIComponent(slug)}`
const path = (slug: string, tenderId: string) => `${workspace(slug)}/tenders/${tenderId}/analyses`
const json = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) })

export const listAnalyses = (slug: string, tenderId: string) => api<AnalysisRun[]>(path(slug, tenderId))
export const getAnalysis = (slug: string, tenderId: string, runId: string) =>
  api<AnalysisDetail>(`${path(slug, tenderId)}/${runId}`)
export const getAnalysisOptions = (slug: string, tenderId: string, lotId: string, q: string, signal: AbortSignal) =>
  api<AnalysisOptions>(`${path(slug, tenderId)}/options?${new URLSearchParams({ lotId, q })}`, { signal })
export const previewAnalysis = (slug: string, tenderId: string, input: AnalysisInput) =>
  api<AnalysisPreview>(`${path(slug, tenderId)}/preview`, json(input))
export const createAnalysis = (slug: string, tenderId: string, input: Schema['CreateAnalysisDto'], key: string) =>
  api<AnalysisRun>(path(slug, tenderId), { ...json(input), headers: { 'Idempotency-Key': key } })
export const cancelAnalysis = (slug: string, jobId: string) =>
  api<AnalysisJob>(`${workspace(slug)}/jobs/${jobId}/cancel`, { method: 'POST' })
export const getAnalysisDashboard = (slug: string) => api<AnalysisDashboard>(`${workspace(slug)}/analysis-dashboard`)
export const analysisEventsUrl = (slug: string) => `/api/v1${workspace(slug)}/analysis-events`

export type MatchRow = Schema['MatchRowDto']
export type MatchStatus = MatchRow['status']
export type MatchPage = Schema['MatchPageDto']
export type MatchEvidence = Schema['EvidenceReferenceDto']
export const listMatches = (slug: string, tenderId: string, runId: string, filters: {
  status: MatchStatus | ''; itemId: string; productVersionId: string; after: number
}, signal: AbortSignal) => {
  const query = new URLSearchParams({ after: String(filters.after) })
  if (filters.status) query.set('status', filters.status)
  if (filters.itemId) query.set('itemId', filters.itemId)
  if (filters.productVersionId) query.set('productVersionId', filters.productVersionId)
  return api<MatchPage>(`${path(slug, tenderId)}/${runId}/matches?${query}`, { signal })
}
