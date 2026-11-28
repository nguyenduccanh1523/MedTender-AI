import { isIP } from 'node:net'
import { isRecord } from '../../../api/src/integrations/requirement-extractor/contract'
import {
  MATCH_ENGINE, matchReasons, matchStatuses, type MatchBatch, type MatchEvaluation, type MatchReason, type MatchStatus,
} from '../../../api/src/modules/matching/matching-domain'

export class MatchingError extends Error {
  constructor(readonly code: string, readonly transient = false) { super(code) }
}

export function internalOrigin(value: string) {
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new MatchingError('INVALID_MATCHER_ORIGIN')
  }
  const { hostname } = url
  const ip = isIP(hostname) === 4 ? hostname.split('.').map(Number) : []
  const isPrivateIp = ip[0] === 127 || ip[0] === 10 || (ip[0] === 192 && ip[1] === 168) ||
    (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31)
  if (!isPrivateIp && !['localhost', '[::1]', 'ai'].includes(hostname) && !hostname.endsWith('.svc.cluster.local')) {
    throw new MatchingError('INVALID_MATCHER_ORIGIN')
  }
  return url
}

function isStatus(value: unknown): value is MatchStatus {
  return typeof value === 'string' && matchStatuses.includes(value as MatchStatus)
}

function isReason(value: unknown): value is MatchReason {
  return typeof value === 'string' && matchReasons.includes(value as MatchReason)
}

function requiredStatus(reason: MatchReason) {
  if (reason === 'RULE_MET') return 'PASS'
  if (reason === 'RULE_NOT_MET') return 'FAIL'
  return ['LOW_OCR', 'CONFLICTING_EVIDENCE', 'MANUAL_RULE', 'MANUAL_SOURCE_TYPE', 'RESULT_EVIDENCE_UNVERIFIED'].includes(reason)
    ? 'NEEDS_REVIEW' : 'UNKNOWN'
}

export function validateMatchBatch(body: unknown, input: MatchBatch): MatchEvaluation[] {
  if (!isRecord(body) || body.engine !== MATCH_ENGINE || !Array.isArray(body.results) ||
      body.results.length !== input.pairs.length) throw new MatchingError('INVALID_MATCH_RESULT')
  const expected = new Map(input.pairs.map(pair => [pair.position, pair]))
  const sources = new Map(input.candidates.map(candidate => [candidate.id,
    new Map(candidate.specs.map(spec => [spec.id, spec]))]))
  const checked: MatchEvaluation[] = []
  for (const result of body.results as unknown[]) {
    if (!isRecord(result) || typeof result.position !== 'number' || !isStatus(result.status) ||
      !isReason(result.reason) || requiredStatus(result.reason) !== result.status || !Array.isArray(result.trace)) {
      throw new MatchingError('INVALID_MATCH_RESULT')
    }
    const pair = expected.get(result.position)
    if (!pair || !expected.delete(result.position)) throw new MatchingError('INVALID_MATCH_SCOPE')
    const rule = isRecord(pair.rule) ? pair.rule : undefined
    const conditionCount = Array.isArray(rule?.conditions) ? rule.conditions.length : 0
    if ((result.trace.length && result.trace.length !== conditionCount) || result.trace.length > 12) {
      throw new MatchingError('INVALID_MATCH_TRACE')
    }
    const permitted = sources.get(pair.candidate)
    let unverifiable = false
    const trace = result.trace.map((step: unknown, index) => {
      if (!isRecord(step) || step.index !== index || !isStatus(step.status) || !isReason(step.reason) ||
          requiredStatus(step.reason) !== step.status ||
          !(step.comparison === null || typeof step.comparison === 'string' && step.comparison.length <= 1200) ||
          !Array.isArray(step.specIds) || step.specIds.length > 5 ||
          new Set(step.specIds).size !== step.specIds.length ||
          !step.specIds.every((id: unknown): id is string => typeof id === 'string')) {
        throw new MatchingError('INVALID_MATCH_TRACE')
      }
      if (step.specIds.some(id => !permitted?.has(id)) ||
        ((step.status === 'PASS' || step.status === 'FAIL') &&
          (!step.comparison || !step.specIds.length || !step.specIds.every(id => permitted?.get(id)?.sourceState === 'VERIFIED')))) {
        unverifiable = true
      }
      return { index, status: step.status, reason: step.reason, comparison: step.comparison, specIds: step.specIds }
    })
    if (unverifiable || ((result.status === 'PASS' || result.status === 'FAIL') &&
        (!pair.requirementGrounded || pair.requirementLowOcr))) {
      checked.push({ position: result.position, status: 'NEEDS_REVIEW', reason: 'RESULT_EVIDENCE_UNVERIFIED', trace: [] })
      continue
    }
    if (result.status === 'PASS' || result.status === 'FAIL') {
      if (!trace.length || rule?.logic === 'REVIEW' || (Array.isArray(rule?.flags) && rule.flags.length) ||
        trace.some(step => step.status === 'NEEDS_REVIEW')) throw new MatchingError('UNVERIFIED_MATCH_EVIDENCE')
      const decisive = rule?.logic === 'OR' ? result.status === 'PASS' : result.status === 'FAIL'
      if (!(decisive ? trace.some(step => step.status === result.status) : trace.every(step => step.status === result.status))) {
        throw new MatchingError('INVALID_MATCH_TRACE')
      }
    }
    checked.push({ position: result.position, status: result.status, reason: result.reason, trace })
  }
  return checked
}

export async function evaluateMatches(input: MatchBatch) {
  const token = process.env.DOCUMENT_PARSER_TOKEN
  if (!token || token.length < 32) throw new MatchingError('MATCHER_UNAVAILABLE', true)
  const origin = internalOrigin(process.env.DOCUMENT_PARSER_ORIGIN || 'http://127.0.0.1:8000')
  const response = await fetch(new URL('/internal/v1/matching/evaluate', origin), {
    method: 'POST', body: JSON.stringify(input), redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  }).catch(() => { throw new MatchingError('MATCHER_UNAVAILABLE', true) })
  if (!response.ok) {
    if (response.status >= 500 || [401, 403, 404, 429].includes(response.status)) {
      throw new MatchingError('MATCHER_UNAVAILABLE', true)
    }
    throw new MatchingError('INVALID_MATCH_INPUT')
  }
  const output: unknown = await response.json().catch(() => { throw new MatchingError('INVALID_MATCH_RESULT') })
  return validateMatchBatch(output, input)
}
