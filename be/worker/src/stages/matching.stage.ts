import type { Prisma } from '../../../api/src/database/generated/client'
import { isRecord } from '../../../api/src/integrations/requirement-extractor/contract'
import { analysisHash, type CandidateInput } from '../../../api/src/modules/analysis/analysis-domain'
import {
  externalPolicyDecision, MATCH_ENGINE, type EvidenceReference, type MatchBatch, type MatchEvaluation,
  type MatchPayload, type MatchSummary,
} from '../../../api/src/modules/matching/matching-domain'
import { parseGovernanceSettings } from '../../../api/src/modules/organizations/application/organizations.service'
import { AnalysisStore } from '../orchestrators/analysis-store'
import { evaluateMatches, MatchingError } from './matching-client'
import {
  quoteText, sourceHasRights, verifySource, verifySpec, type LiveDocument, type PinnedDocument,
  type PinnedProduct, type PinnedRequirement, type SourceChunk, type SpecEvidence,
} from './matching-evidence'

export type MatchingSnapshot = {
  items: { itemId: string; itemNo: string; itemName: string }[]
  candidates: CandidateInput[]
  requirements: PinnedRequirement[]
  documents: PinnedDocument[]
  extraction: { id: string }
  products: PinnedProduct[]
  policies: { ai: { eligibility: string } }
}

export type PairManifest = {
  pairCount: number
  itemGroups: { itemId: string; requirementIds: string[]; productVersionIds: string[] }[]
}
type Pair = { position: number; itemId: string; requirement: PinnedRequirement; product: PinnedProduct }
type RequestedRun = { id: string; organizationId: string; snapshot: MatchingSnapshot; manifest: PairManifest }
type AssessedRequirement = { sources: EvidenceReference[]; lowOcr: boolean }

const chunkKey = (versionId: string, ordinal: number) => `${versionId}:${ordinal}`

function batches<T>(rows: T[], size: number) {
  const groups = []
  for (let index = 0; index < rows.length; index += size) groups.push(rows.slice(index, index + size))
  return groups
}

function assemblePairs(snapshot: MatchingSnapshot, manifest: PairManifest) {
  const requirements = new Map(snapshot.requirements.map(row => [row.id, row]))
  const products = new Map(snapshot.products.map(row => [row.id, row]))
  const candidateKeys = new Set(snapshot.candidates.map(row => `${row.itemId}:${row.productVersionId}`))
  const touched = new Set<string>()
  const pairs: Pair[] = []
  for (const group of manifest.itemGroups) {
    for (const productId of group.productVersionIds) {
      const product = products.get(productId)
      if (!product || !candidateKeys.has(`${group.itemId}:${productId}`)) throw new MatchingError('INVALID_MATCH_SCOPE')
      for (const requirementId of group.requirementIds) {
        const key = `${group.itemId}:${productId}:${requirementId}`
        const requirement = requirements.get(requirementId)
        if (!requirement || (requirement.itemId && requirement.itemId !== group.itemId) || touched.has(key)) {
          throw new MatchingError('INVALID_MATCH_SCOPE')
        }
        touched.add(key)
        pairs.push({ position: pairs.length + 1, itemId: group.itemId, requirement, product })
      }
    }
  }
  if (pairs.length !== manifest.pairCount) throw new MatchingError('INVALID_MATCH_SCOPE')
  return pairs
}

function requirementsWithSources(requirements: PinnedRequirement[], pins: Map<string, PinnedDocument>,
  live: Map<string, LiveDocument>, chunks: Map<string, SourceChunk>) {
  return new Map(requirements.map(requirement => {
    const matches = requirement.sources.flatMap(source => {
      const pin = pins.get(source.versionId)
      const chunk = chunks.get(chunkKey(source.versionId, source.ordinal))
      if (!pin || !chunk || source.unitIndex !== chunk.unitIndex ||
          analysisHash(chunk.locator) !== analysisHash(source.locator)) return []
      const proof = verifySource(pin, live.get(pin.versionId), chunk, requirement.rawText)
      return proof ? [proof] : []
    })
    return [requirement.id, {
      sources: matches.map(source => source.reference).slice(0, 2),
      lowOcr: matches.some(source => source.lowOcr),
    }] as const
  }))
}

export class MatchingStage {
  constructor(private readonly store: AnalysisStore, private readonly evaluate = evaluateMatches) {}

  async run(run: RequestedRun, progress: (completed: number) => Promise<boolean>) {
    const { snapshot, manifest, organizationId } = run
    const pairs = assemblePairs(snapshot, manifest)
    const pins = new Map(snapshot.documents.map(doc => [doc.versionId, doc]))
    const { documents, settings, chunks } = await this.loadSources(run)
    const live: Map<string, LiveDocument> = new Map(documents.map(doc => [doc.id, doc]))
    const policy = parseGovernanceSettings(settings)
    const summary: MatchSummary = {
      engine: MATCH_ENGINE, PASS: 0, FAIL: 0, UNKNOWN: 0, NEEDS_REVIEW: 0,
      externalPolicy: externalPolicyDecision(snapshot.policies.ai.eligibility === 'INTERNAL_ONLY',
        policy.externalAiPolicy === 'INTERNAL_ONLY' && snapshot.documents.every(pin =>
          pin.classification === 'INTERNAL' && live.get(pin.versionId)?.document.classification === 'INTERNAL'),
        snapshot.documents.every(pin => {
          const document = live.get(pin.versionId)
          return sourceHasRights(pin, document) && !!document.rightsConfirmedAt && !!document.acceptedAiNoticeVersion
        })),
    }
    const requirementEvidence = requirementsWithSources(snapshot.requirements, pins, live, chunks)
    const specEvidence = new Map<string, SpecEvidence>()
    for (const product of snapshot.products) {
      const queries = product.specifications.flatMap(spec => {
        const versionId = spec.documentVersionId
        const pin = versionId ? pins.get(versionId) : undefined
        if (!pin || !versionId || !sourceHasRights(pin, live.get(versionId)) || !spec.sourceQuote?.trim()) return []
        return [{ id: spec.id, versionId, quote: quoteText(spec.sourceQuote) }]
      })
      const found = new Map<string, SourceChunk[]>()
      for (const block of batches(queries, 32)) {
        if (!await progress(0)) return null
        const rows = await this.store.inTenant(organizationId,
          tx => this.store.findQuotes(tx, organizationId, block), 20_000)
        for (const chunk of rows) {
          const list = found.get(chunk.id) ?? []
          list.push(chunk)
          found.set(chunk.id, list)
        }
      }
      for (const spec of product.specifications) {
        const pin = spec.documentVersionId ? pins.get(spec.documentVersionId) : undefined
        const state = verifySpec(spec, product, pin, pin ? live.get(pin.versionId) : undefined, found.get(spec.id) ?? [])
        specEvidence.set(spec.id, state)
      }
    }
    if (!await progress(0)) return null
    const inputs = new Map(snapshot.products.map(product => [product.id, {
      id: product.id,
      specs: product.specifications.map(spec => ({
        id: spec.id, key: spec.specKey, value: spec.specValue, unit: spec.unit ?? '',
        sourceState: specEvidence.get(spec.id)!.state,
      })),
    }]))
    const itemInfo = new Map(snapshot.items.map(item => [item.itemId, item]))
    const rows: Prisma.AnalysisMatchCreateManyInput[] = []
    for (const block of batches(pairs, 32)) {
      const input: MatchBatch = {
        candidates: [...new Set(block.map(pair => pair.product.id))].map(id => inputs.get(id)!),
        pairs: block.map(pair => {
          const evidence = requirementEvidence.get(pair.requirement.id)!
          return { position: pair.position, candidate: pair.product.id, rule: pair.requirement.rule,
            requirementGrounded: evidence.sources.length > 0, requirementLowOcr: evidence.lowOcr }
        }),
      }
      const evaluated = await this.evaluate(input)
      const positionMap = new Map(block.map(pair => [pair.position, pair]))
      for (const result of evaluated) {
        const pair = positionMap.get(result.position)
        if (!pair || !positionMap.delete(result.position)) throw new MatchingError('INVALID_MATCH_SCOPE')
        const item = itemInfo.get(pair.itemId)
        if (!item) throw new MatchingError('INVALID_MATCH_SCOPE')
        const payload = this.payload(pair, result, item, requirementEvidence.get(pair.requirement.id)!, specEvidence)
        rows.push({ runId: run.id, organizationId, extractionRunId: snapshot.extraction.id,
          itemId: pair.itemId, productVersionId: pair.product.id, requirementId: pair.requirement.id,
          status: result.status, position: pair.position, payload })
        summary[result.status]++
      }
      if (positionMap.size) throw new MatchingError('INVALID_MATCH_SCOPE')
      if ((rows.length % 128 === 0 || rows.length === pairs.length) && !await progress(rows.length)) return null
    }
    return { rows, summary }
  }

  private async loadSources({ organizationId, id, snapshot }: RequestedRun) {
    const documents = await this.store.inTenant(organizationId, tx => tx.documentVersion.findMany({
      where: { organizationId, analysisInputs: { some: { runId: id, organizationId } } },
      select: { id: true, status: true, rightsConfirmed: true, rightsConfirmedAt: true, acceptedAiNoticeVersion: true,
        document: { select: { id: true, productId: true, documentType: true, classification: true } },
        fileAsset: { select: { sha256: true, scanStatus: true, mimeType: true } },
        parseJob: { select: { status: true, units: true } },
      },
    }))
    const organization = await this.store.inTenant(organizationId, tx => tx.organization.findUniqueOrThrow({
      where: { id: organizationId }, select: { settings: true },
    }))
    const chunks = new Map<string, SourceChunk>()
    for (const versionId of new Set(documents.map(doc => doc.id))) {
      const ordinals = [...new Set(snapshot.requirements.flatMap(row =>
        row.sources.filter(source => source.versionId === versionId).map(source => source.ordinal)))]
      if (!ordinals.length) continue
      const result = await this.store.inTenant(organizationId, tx => tx.documentParseChunk.findMany({
        where: { organizationId, versionId, ordinal: { in: ordinals } },
        select: { versionId: true, ordinal: true, unitIndex: true, text: true, locator: true },
      }), 20_000)
      for (const chunk of result) chunks.set(chunkKey(chunk.versionId, chunk.ordinal), chunk)
    }
    return { documents, settings: organization.settings, chunks }
  }

  private payload(pair: Pair, result: MatchEvaluation, item: MatchingSnapshot['items'][number],
    requirements: AssessedRequirement, specs: Map<string, SpecEvidence>): Prisma.InputJsonValue {
    const requirement = pair.requirement
    const specIds = [...new Set(result.trace.flatMap(step => step.specIds))]
    const productEvidence = specIds.flatMap(specId =>
      (specs.get(specId)?.sources ?? []).map(source => ({ ...source, specId })))
    const conditions = isRecord(requirement.rule) && Array.isArray(requirement.rule.conditions) ? requirement.rule.conditions : []
    const trace = result.trace.map(step => {
      const condition: unknown = conditions[step.index]
      const attribute = isRecord(condition) && typeof condition.attribute === 'string' ? condition.attribute : undefined
      return { ...step, ...(attribute ? { attribute } : {}) }
    })
    const payload: MatchPayload = {
      itemNo: item.itemNo, itemName: item.itemName, requirementNo: requirement.requirementNo,
      requirementRevision: requirement.revision, requirementText: requirement.rawText, rule: requirement.rule,
      productName: pair.product.product.name, sku: pair.product.product.sku,
      modelCode: pair.product.modelCode, productVersionLabel: pair.product.versionLabel,
      reason: result.reason, trace, requirementEvidence: requirements.sources, productEvidence,
    }
    return payload as Prisma.InputJsonValue
  }
}
