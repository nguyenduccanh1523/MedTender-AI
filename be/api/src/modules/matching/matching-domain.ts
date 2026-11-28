import type { Prisma } from '../../database/generated/client'
import type { SourceLocator } from '../../integrations/document-parser/parse-contract'

export const MATCH_ENGINE = 'deterministic-v1'
export const matchStatuses = ['PASS', 'FAIL', 'UNKNOWN', 'NEEDS_REVIEW'] as const
export type MatchStatus = typeof matchStatuses[number]
export const matchReasons = [
  'RULE_MET', 'RULE_NOT_MET', 'NO_EVIDENCE', 'REQUIREMENT_UNVERIFIED', 'QUOTE_UNVERIFIED', 'WRONG_SCOPE',
  'RESULT_EVIDENCE_UNVERIFIED', 'UNIT_MISMATCH', 'CONFLICTING_EVIDENCE', 'LOW_OCR', 'MANUAL_RULE', 'MANUAL_SOURCE_TYPE',
] as const
export type MatchReason = typeof matchReasons[number]
export type SourceState = 'VERIFIED' | 'LOW_OCR' | 'UNSUPPORTED_TYPE' | 'WRONG_SCOPE' | 'INVALID_QUOTE' | 'UNAVAILABLE'
export type EvidenceReference = {
  documentId: string
  versionId: string
  title: string
  versionLabel: string
  ordinal: number
  unitIndex: number
  locator: SourceLocator
  quote: string
}
export type MatchTrace = {
  index: number
  status: MatchStatus
  reason: MatchReason
  comparison: string | null
  specIds: string[]
}
export type MatchEvaluation = { position: number; status: MatchStatus; reason: MatchReason; trace: MatchTrace[] }
export type MatchSpec = { id: string; key: string; value: string; unit: string; sourceState: SourceState }
export type MatchBatch = {
  candidates: { id: string; specs: MatchSpec[] }[]
  pairs: {
    position: number; candidate: string; rule: Prisma.JsonValue
    requirementGrounded: boolean; requirementLowOcr: boolean
  }[]
}
export type MatchSummary = Record<MatchStatus, number> & {
  engine: typeof MATCH_ENGINE
  externalPolicy: 'POLICY_BLOCKED_EXTERNAL_AI' | 'NO_APPROVED_PROVIDER'
}
export type MatchPayload = {
  itemNo: string
  itemName: string
  requirementNo: number
  requirementRevision: number
  requirementText: string
  rule: Prisma.JsonValue
  productName: string
  sku: string
  modelCode: string
  productVersionLabel: string
  reason: MatchReason
  trace: (MatchTrace & { attribute?: string })[]
  requirementEvidence: EvidenceReference[]
  productEvidence: (EvidenceReference & { specId: string })[]
}

export function externalPolicyDecision(pinnedEligible: boolean, stillAllowed: boolean, allSourcesAttested: boolean):
  MatchSummary['externalPolicy'] {
  return pinnedEligible && stillAllowed && allSourcesAttested ? 'NO_APPROVED_PROVIDER' : 'POLICY_BLOCKED_EXTERNAL_AI'
}
