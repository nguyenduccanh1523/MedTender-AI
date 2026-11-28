import type { components } from '@medtender/contracts/api'
import { api } from '../../../lib/api/client'

type Schemas = components['schemas']
export type ExtractionInput = Schemas['ExtractionInputDto']
export type ColumnMapping = Schemas['ColumnMappingDto']
export type RunSummary = Schemas['RunSummaryDto']
export type RunDetail = Schemas['RunDetailDto']
export type Requirement = Schemas['RequirementDto']
export type Rule = Schemas['RuleDto']
export type Correction = Schemas['CorrectionDto']
export type Change = Schemas['CorrectionInputDto']
export type Preview = Schemas['MappingPreviewDto']

function endpoint(slug: string, tenderId: string, suffix = '') {
  return `/organizations/${encodeURIComponent(slug)}/tenders/${tenderId}/extractions${suffix}`
}

const json = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) })

export const listExtractions = (slug: string, tenderId: string, lotId: string, signal?: AbortSignal) =>
  api<RunSummary[]>(endpoint(slug, tenderId, `?lotId=${lotId}`), { signal })

export const getExtraction = (slug: string, tenderId: string, runId: string, after = 0, signal?: AbortSignal) =>
  api<RunDetail>(endpoint(slug, tenderId, `/${runId}?after=${after}`), { signal })

export const createExtraction = (slug: string, tenderId: string, body: ExtractionInput) =>
  api<RunSummary>(endpoint(slug, tenderId), json(body))

export const previewMapping = (slug: string, tenderId: string, body: ExtractionInput) =>
  api<Preview>(endpoint(slug, tenderId, '/mapping-preview'), json(body))

export const saveCorrection = (slug: string, tenderId: string, runId: string, id: string, body: Change) =>
  api<Correction>(endpoint(slug, tenderId, `/${runId}/requirements/${id}/corrections`), json(body))

export const listCorrections = (slug: string, tenderId: string, runId: string, id: string) =>
  api<Correction[]>(endpoint(slug, tenderId, `/${runId}/requirements/${id}/corrections`))
