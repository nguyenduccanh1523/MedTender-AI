import type { components } from '@medtender/contracts/api'
import { api } from '../../lib/api/client'

type Schema = components['schemas']
export type ReviewState = Schema['ReviewStateDto']
export type ReviewDecision = Schema['ReviewDecisionDto']
export type ReviewOverride = Schema['ReviewOverrideDto']
export type ReviewQueueEntry = Schema['ReviewQueueEntryDto']
export type RunScope = { slug: string; tenderId: string; runId: string }

export const runPath = ({ slug, tenderId, runId }: RunScope) =>
  `/organizations/${encodeURIComponent(slug)}/tenders/${tenderId}/analyses/${runId}`
const json = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) })

export const getReview = (scope: RunScope, signal?: AbortSignal) => api<ReviewState>(`${runPath(scope)}/reviews`, { signal })
export const submitReview = (scope: RunScope, reason?: string) => api<ReviewState>(`${runPath(scope)}/submit-review`, json({ reason }))
export const decideReview = (scope: RunScope, input: ReviewDecision) => api<ReviewState>(`${runPath(scope)}/reviews`, json(input))
export const recordOverride = (scope: RunScope, input: ReviewOverride) => api<ReviewState>(`${runPath(scope)}/review-overrides`, json(input))
export const getReviewQueue = (slug: string) => api<ReviewQueueEntry[]>(`/organizations/${encodeURIComponent(slug)}/review-queue`)
