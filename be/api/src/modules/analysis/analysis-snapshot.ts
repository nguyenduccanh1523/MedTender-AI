import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import type { Prisma } from '../../database/generated/client'
import { MATCH_ENGINE } from '../matching/matching-domain'
import { parseGovernanceSettings } from '../organizations/application/organizations.service'
import { analysisHash, analysisLimits, buildPairGroups, type RunInput } from './analysis-domain'

const versionMeta = {
  id: true, documentId: true, versionLabel: true, status: true, rightsConfirmed: true,
  fileAsset: { select: { sha256: true, scanStatus: true } },
  document: { select: { title: true, classification: true, productId: true, documentType: true } },
} satisfies Prisma.DocumentVersionSelect

export async function prepareAnalysis(tx: Prisma.TransactionClient, organizationId: string, tenderId: string, input: RunInput) {
  const extraction = await tx.extractionRun.findFirst({
    where: { id: input.extractionRunId, organizationId, lotId: input.lotId, tenderId, status: 'COMPLETED' },
    select: {
      id: true, versionId: true, fingerprint: true, input: true,
      lot: { select: { id: true, code: true, name: true, items: {
        where: { id: { in: input.candidates.map(row => row.itemId) } },
        select: { id: true, itemNo: true, name: true, unit: true, quantity: true },
        orderBy: [{ itemNo: 'asc' }, { id: 'asc' }],
      } } },
      parseJob: { select: { status: true, parserVersion: true, version: { select: versionMeta } } },
    },
  })
  if (!extraction) throw new NotFoundException('Checklist hoàn tất phải thuộc đúng hồ sơ và lot.')
  if (extraction.parseJob.status !== 'READY') throw new ConflictException('Nguồn checklist chưa sẵn sàng.')
  const { lot } = extraction
  const tender = await tx.tender.findFirstOrThrow({
    where: { id: tenderId, organizationId }, select: { id: true, title: true, reference: true, procurementStage: true },
  })
  const parent = input.parentRunId ? await tx.analysisRun.findFirst({
    where: { organizationId, id: input.parentRunId, tenderId, lotId: input.lotId, job: { status: 'CHANGES_REQUESTED' } },
    select: { id: true, snapshot: true },
  }) : null
  if (input.parentRunId && !parent) throw new ConflictException('Chỉ tạo bản sửa từ lần phân tích cùng lot đã được yêu cầu chỉnh sửa.')
  const itemById = new Map(lot.items.map(item => [item.id, item]))
  if (input.candidates.some(candidate => !itemById.has(candidate.itemId))) {
    throw new BadRequestException('Ứng viên phải được gán cho dòng hàng trong đúng lot.')
  }

  const versions = await tx.productVersion.findMany({
    where: { organizationId, id: { in: input.candidates.map(row => row.productVersionId) },
      status: 'PUBLISHED', product: { status: 'ACTIVE' } },
    select: {
      id: true, versionLabel: true, modelCode: true, fingerprint: true,
      product: { select: { id: true, name: true, sku: true } },
      specifications: { orderBy: { id: 'asc' }, select: {
        id: true, specKey: true, specValue: true, unit: true,
        sourceLabel: true, sourceQuote: true, documentVersionId: true,
      } },
    },
  })
  const versionById = new Map(versions.map(version => [version.id, version]))
  if (input.candidates.some(candidate => !versionById.has(candidate.productVersionId))) {
    throw new ConflictException('Một phiên bản ứng viên không còn được xuất bản trong tổ chức này.')
  }

  const selectedItems = [...itemById.keys()]
  const requirements = await tx.requirement.findMany({
    where: { organizationId, extractionRunId: extraction.id,
      OR: [{ scope: 'LOT_GLOBAL' }, { scope: 'ITEM', tenderItemId: { in: selectedItems } }] },
    orderBy: { requirementNo: 'asc' }, take: analysisLimits.requirements + 1,
    select: {
      id: true, tenderItemId: true, requirementNo: true, rawText: true, rule: true,
      corrections: { take: 1, orderBy: { revision: 'desc' }, select: { id: true, revision: true, rule: true } },
      sources: { orderBy: [{ versionId: 'asc' }, { ordinal: 'asc' }], select: {
        versionId: true, ordinal: true, chunk: { select: { unitIndex: true, locator: true } },
      } },
    },
  })
  if (requirements.length > analysisLimits.requirements) throw new BadRequestException('Vượt giới hạn 2.000 yêu cầu đã chốt.')
  const selectedRequirements = requirements.map(row => ({
    id: row.id, itemId: row.tenderItemId, requirementNo: row.requirementNo, rawText: row.rawText,
    revision: row.corrections[0]?.revision ?? 0, correctionId: row.corrections[0]?.id ?? null,
    rule: row.corrections[0]?.rule ?? row.rule,
    sources: row.sources.map(source => ({ versionId: source.versionId, ordinal: source.ordinal, ...source.chunk })),
  }))
  const groups = buildPairGroups(selectedRequirements, input.candidates)
  if (groups.items.some(group => group.pairCount === 0)) throw new BadRequestException('Mỗi dòng được chọn phải có yêu cầu áp dụng.')
  if (groups.pairCount > analysisLimits.pairs) {
    throw new BadRequestException(`Có ${groups.pairCount} cặp so sánh, vượt giới hạn ${analysisLimits.pairs}.`)
  }

  const source = extraction.parseJob.version
  const versionIds = [...new Set([
    source.id, ...selectedRequirements.flatMap(row => row.sources.map(ref => ref.versionId)),
    ...versions.flatMap(version => version.specifications.flatMap(spec => spec.documentVersionId ?? [])),
  ])].sort()
  const documents = await tx.documentVersion.findMany({
    where: { organizationId, id: { in: versionIds } }, select: versionMeta, orderBy: { id: 'asc' },
  })
  if (documents.length !== versionIds.length || documents.some(doc => doc.status !== 'READY' ||
    !doc.rightsConfirmed || doc.fileAsset.scanStatus !== 'CLEAN')) {
    throw new ConflictException('Một tài liệu nguồn chưa sẵn sàng hoặc đã bị cách ly.')
  }
  const organization = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } })
  const governance = parseGovernanceSettings(organization.settings)
  const orgPolicy = governance.externalAiPolicy
  const externalEligible = orgPolicy === 'INTERNAL_ONLY' && documents.every(doc => doc.document.classification === 'INTERNAL')
  const items = groups.items.map(group => {
    const item = itemById.get(group.itemId)!
    return {
      itemId: item.id, itemNo: item.itemNo, itemName: item.name, quantity: item.quantity.toString(), unit: item.unit,
      pairCount: group.pairCount, requirementCount: group.requirementIds.length, candidateCount: group.productVersionIds.length,
      candidateVersions: group.productVersionIds.map(id => {
        const version = versionById.get(id)!
        return {
          id, productName: version.product.name, sku: version.product.sku, modelCode: version.modelCode,
          versionLabel: version.versionLabel,
        }
      }),
    }
  }).sort((a, b) => a.itemNo.localeCompare(b.itemNo, 'vi', { numeric: true }) || a.itemId.localeCompare(b.itemId))

  const snapshot = {
    schemaVersion: 1, tender, lot: { id: lot.id, code: lot.code, name: lot.name }, items,
    extraction: {
      id: extraction.id, fingerprint: extraction.fingerprint,
      versionId: source.id, documentTitle: source.document.title, versionLabel: source.versionLabel,
      parserVersion: extraction.parseJob.parserVersion, config: extraction.input,
    },
    documents: documents.map(doc => ({
      id: doc.documentId, versionId: doc.id, versionLabel: doc.versionLabel, title: doc.document.title,
      classification: doc.document.classification, sha256: doc.fileAsset.sha256,
      productId: doc.document.productId, documentType: doc.document.documentType,
    })),
    requirements: selectedRequirements, candidates: input.candidates,
    products: versions.sort((a, b) => a.id.localeCompare(b.id)),
    policies: {
      approval: { version: 'independent-review-v1', required: governance.requireIndependentReviewer },
      evidence: { version: 'evidence-v1', missingEvidence: 'UNKNOWN', conflictingEvidence: 'NEEDS_REVIEW' },
      ai: { version: 'external-ai-v1', configuredPolicy: orgPolicy, eligibility: externalEligible ? 'INTERNAL_ONLY' : 'OFF' },
    },
    configuration: { engine: 'prepare-pairs-v1', matchingModel: MATCH_ENGINE, externalCalls: false, limits: analysisLimits },
  }
  if (parent) {
    const inputs = ['requirements', 'products', 'candidates', 'documents'] as const
    const old = parent.snapshot as Partial<typeof snapshot>
    if (inputs.every(key => analysisHash(old[key] ?? null) === analysisHash(snapshot[key]))) {
      throw new ConflictException('Cập nhật checklist hoặc ứng viên trước khi tạo bản sửa.')
    }
  }
  if (Buffer.byteLength(JSON.stringify(snapshot)) > 8 * 1024 ** 2) {
    throw new BadRequestException('Đầu vào quá lớn để chốt trong một lần. Hãy tách các dòng hàng hoặc ứng viên.')
  }
  const preview = {
    previewHash: analysisHash(snapshot), pairCount: groups.pairCount, commonCount: groups.commonCount,
    candidateCount: input.candidates.length, documentTitle: source.document.title, versionLabel: source.versionLabel,
    items, limits: analysisLimits,
  }
  return { snapshot, preview, versionIds }
}
