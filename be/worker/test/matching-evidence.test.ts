import { externalPolicyDecision, MATCH_ENGINE, type MatchBatch } from '../../api/src/modules/matching/matching-domain'
import { validateMatchBatch } from '../src/stages/matching-client'
import { verifySpec, type LiveDocument, type PinnedDocument, type PinnedProduct, type SourceChunk } from '../src/stages/matching-evidence'

const product: PinnedProduct = {
  id: 'pv-1', versionLabel: 'v1', modelCode: 'N12', product: { id: 'p-1', name: 'Monitor', sku: 'N12' },
  specifications: [],
}
const pinned: PinnedDocument = {
  id: 'doc-1', versionId: 'v-1', title: 'Monitor', versionLabel: 'v1', classification: 'INTERNAL',
  sha256: 'safe-digest', productId: product.product.id, documentType: 'CATALOG_EVIDENCE',
}
const live: LiveDocument = {
  id: pinned.versionId, status: 'READY', rightsConfirmed: true, rightsConfirmedAt: new Date(), acceptedAiNoticeVersion: 'v1',
  document: { id: 'doc-1', productId: product.product.id, documentType: 'CATALOG_EVIDENCE', classification: 'INTERNAL' },
  fileAsset: { mimeType: 'application/pdf', scanStatus: 'CLEAN', sha256: pinned.sha256 },
  parseJob: { status: 'READY', units: [{ label: 'Trang 1', flags: [] }] },
}
const chunk: SourceChunk = {
  versionId: pinned.versionId, unitIndex: 0, ordinal: 9, text: 'Model: N12 | Điện áp: 220 V',
  locator: { kind: 'pdf', pageIndex: 0, bbox: [0, 0, 1, 1] },
}
const spec = {
  id: 'spec-1', specKey: 'Điện áp', specValue: '220', unit: 'V',
  documentVersionId: pinned.versionId, sourceLabel: 'Trang 1', sourceQuote: 'Điện áp: 220 V',
}

it('preserves the parsed locator and rejects invented quotes, pages, models and versions', () => {
  expect(verifySpec(spec, product, pinned, live, [chunk])).toMatchObject({
    state: 'VERIFIED', sources: [{ versionId: pinned.versionId, ordinal: 9, unitIndex: 0, locator: chunk.locator }],
  })
  expect(verifySpec({ ...spec, sourceLabel: 'Trang 999' }, product, pinned, live, [chunk]).state).toBe('INVALID_QUOTE')
  expect(verifySpec({ ...spec, specValue: '22', sourceQuote: 'Điện áp: 22 V' }, product, pinned, live, [chunk]).state).toBe('INVALID_QUOTE')
  expect(verifySpec(spec, { ...product, modelCode: 'N1' }, pinned, live, [chunk]).state).toBe('WRONG_SCOPE')
  expect(verifySpec({ ...spec, documentVersionId: 'v2' }, product, pinned, live, [chunk]).state).toBe('WRONG_SCOPE')
  expect(verifySpec(spec, product, pinned, live, [{ ...chunk, versionId: 'v2' }]).sources).toEqual([])
  expect(verifySpec(spec, product, pinned, live, [{ ...chunk, text: 'Model: N12 | Model: N13 | Điện áp: 220 V' }]).state)
    .toBe('WRONG_SCOPE')
})

it('flags low quality evidence and rechecks current policy after a queued grant is revoked', () => {
  const lowQuality = { ...live, parseJob: { status: 'READY', units: [{ label: 'Trang 1', flags: ['LOW_OCR_CONFIDENCE'] }] } }
  expect(verifySpec(spec, product, pinned, lowQuality, [chunk]).state).toBe('LOW_OCR')
  expect(externalPolicyDecision(true, true, true)).toBe('NO_APPROVED_PROVIDER')
  expect(externalPolicyDecision(true, false, true)).toBe('POLICY_BLOCKED_EXTERNAL_AI')
  expect(externalPolicyDecision(true, true, false)).toBe('POLICY_BLOCKED_EXTERNAL_AI')
})

it('drops fabricated or cross-candidate citations without allowing false PASS', () => {
  const input: MatchBatch = {
    candidates: [{ id: 'v1', specs: [{ id: 's1', key: 'Điện áp', value: '220', unit: 'V', sourceState: 'VERIFIED' }] },
      { id: 'v2', specs: [{ id: 's2', key: 'Điện áp', value: '220', unit: 'V', sourceState: 'VERIFIED' }] }],
    pairs: [{ position: 1, candidate: 'v1', rule: { logic: 'SINGLE', conditions: [{}] },
      requirementGrounded: true, requirementLowOcr: false }],
  }
  const result = { position: 1, status: 'PASS', reason: 'RULE_MET',
    trace: [{ index: 0, status: 'PASS', reason: 'RULE_MET', comparison: '220 ≥ 200 V', specIds: ['s2'] }] }
  expect(validateMatchBatch({ engine: MATCH_ENGINE, results: [result] }, input)).toEqual(
    [{ position: 1, status: 'NEEDS_REVIEW', reason: 'RESULT_EVIDENCE_UNVERIFIED', trace: [] }],
  )
  expect(() => validateMatchBatch({ engine: MATCH_ENGINE, results: [{ ...result, position: 2 }] }, input))
    .toThrow('INVALID_MATCH_SCOPE')
})
