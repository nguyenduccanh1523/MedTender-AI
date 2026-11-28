import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { Prisma, type MembershipRole } from '../../database/generated/client'
import { EXTRACTION_ENGINE, MAX_EXTRACTION_SOURCES, readRule } from '../../integrations/requirement-extractor/contract'
import { CacheService } from '../cache/cache.service'
import { OrganizationsService } from '../organizations/application/organizations.service'
import { lockTenderItems } from '../tenders/tender-lock'
import { TENDER_MAX_ITEMS } from '../tenders/tenders.dto'
import { correctionOf, inputOf, type ColumnMappingDto } from './extraction.dto'
import { fingerprint, mapRows } from './item-mapping'

const writers = new Set<MembershipRole>(['OWNER', 'ADMIN', 'BID_MANAGER', 'ANALYST'])
const summaryInclude = {
  parseJob: { select: { version: { select: {
    documentId: true, versionLabel: true, document: { select: { title: true } },
  } } } },
  _count: { select: { requirements: true } },
} satisfies Prisma.ExtractionRunInclude

function summarize(run: Prisma.ExtractionRunGetPayload<{ include: typeof summaryInclude }>) {
  const { documentId, document, versionLabel } = run.parseJob.version
  return {
    id: run.id, lotId: run.lotId, versionId: run.versionId, documentId, documentTitle: document.title,
    versionLabel, status: run.status, errorCode: run.errorCode, flags: run.flags,
    createdAt: run.createdAt, total: run._count.requirements,
  }
}

@Injectable()
export class ExtractionService {
  constructor(private readonly organizations: OrganizationsService, private readonly cache: CacheService) {}

  private writable(role: MembershipRole) {
    if (!writers.has(role)) throw new ForbiddenException('Bạn không có quyền chỉnh sửa yêu cầu.')
  }

  private filter(role: MembershipRole, organizationId: string, tenderId: string): Prisma.ExtractionRunWhereInput {
    return {
      organizationId, tenderId,
      ...(role === 'VIEWER' ? { parseJob: { version: { document: { classification: { not: 'RESTRICTED' } } } } } : {}),
    }
  }

  private async source(tx: Prisma.TransactionClient, organizationId: string, tenderId: string,
    input: ReturnType<typeof inputOf>,
  ) {
    const lot = await tx.tenderLot.findFirst({ where: { id: input.lotId, tenderId, organizationId }, select: { id: true } })
    if (!lot) throw new NotFoundException('Lot không thuộc hồ sơ này.')
    const version = await tx.documentVersion.findFirst({
      where: { id: input.versionId, organizationId, document: { tenderId } },
      select: { id: true, status: true, rightsConfirmed: true, fileAsset: { select: { mimeType: true, scanStatus: true } },
        parseJob: { select: { status: true, parserVersion: true, units: true } } },
    })
    if (!version) throw new NotFoundException('Phiên bản không thuộc hồ sơ này.')
    if (version.status !== 'READY' || !version.rightsConfirmed || version.fileAsset.scanStatus !== 'CLEAN' ||
      version.parseJob?.status !== 'READY' || !version.parseJob.parserVersion) {
      throw new ConflictException('Phiên bản nguồn chưa sẵn sàng.')
    }
    return version
  }

  private async mapped(tx: Prisma.TransactionClient, lotId: string, versionId: string, mapping: ColumnMappingDto) {
    const chunks = await tx.documentParseChunk.findMany({
      where: { versionId, unitIndex: mapping.unitIndex },
      select: { locator: true, text: true, ordinal: true }, orderBy: { ordinal: 'asc' },
    })
    const rows = mapRows(chunks, mapping)
    const existing = await tx.tenderItem.findMany({
      where: { lotId, itemNo: { in: rows.map(row => row.item.itemNo) } },
      select: { id: true, itemNo: true, name: true, quantity: true, unit: true },
    })
    const byNumber = new Map(existing.map(item => [item.itemNo, item]))
    for (const row of rows) {
      const stored = byNumber.get(row.item.itemNo)
      if (stored && (stored.name !== row.item.name || stored.unit !== row.item.unit ||
        !stored.quantity.equals(row.item.quantity))) {
        throw new ConflictException(`Dòng ${row.row}: STT ${row.item.itemNo} đã có thông tin khác trong lot.`)
      }
    }
    return { rows, byNumber, previewHash: fingerprint({ lotId, versionId, mapping, rows }) }
  }

  async preview(userId: string, slug: string, tenderId: string, body: unknown) {
    const input = inputOf(body)
    if (!input.mapping) throw new BadRequestException('Cần ánh xạ cột Excel.')
    const mapping = input.mapping
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      this.writable(role)
      const version = await this.source(tx, organizationId, tenderId, input)
      if (!version.fileAsset.mimeType.includes('spreadsheet')) throw new BadRequestException('Chỉ ánh xạ cột cho Excel.')
      const { rows, byNumber, previewHash } = await this.mapped(tx, input.lotId, version.id, mapping)
      return { previewHash, rows: rows.map(({ row, item, requirement }) => ({
        ...item, row, requirement, existing: byNumber.has(item.itemNo),
      })) }
    })
  }

  async create(userId: string, slug: string, tenderId: string, body: unknown) {
    const input = inputOf(body)
    const result = await this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      this.writable(role)
      const version = await this.source(tx, organizationId, tenderId, input)
      let assignments: { ordinal: number; itemId: string | null; itemNo: string | null }[]
      let importedCount = 0
      if (input.mapping) {
        if (!version.fileAsset.mimeType.includes('spreadsheet')) throw new BadRequestException('Chỉ ánh xạ cột cho Excel.')
        // Serializes mapping imports to the same tender and follows the lock order of manual item creation.
        await lockTenderItems(tx, organizationId, tenderId)
        const { rows, byNumber, previewHash } = await this.mapped(tx, input.lotId, version.id, input.mapping)
        if (previewHash !== input.previewHash) throw new ConflictException('Xem trước và xác nhận lại ánh xạ.')
        const missing = rows.filter(({ item }) => !byNumber.has(item.itemNo))
        const total = await tx.tenderItem.count({ where: { lot: { tenderId }, organizationId } })
        if (total + missing.length > TENDER_MAX_ITEMS) throw new BadRequestException('Hồ sơ vượt giới hạn 100 dòng hàng hóa.')
        const ids = new Map([...byNumber].map(([number, item]) => [number, item.id]))
        const inserts = missing.map(({ item }) => ({ ...item, id: randomUUID(), organizationId, lotId: input.lotId }))
        if (inserts.length) await tx.tenderItem.createMany({ data: inserts })
        for (const item of inserts) ids.set(item.itemNo, item.id)
        importedCount = inserts.length
        assignments = rows.flatMap(row => row.ordinals.map(ordinal => ({
          ordinal, itemId: ids.get(row.item.itemNo)!, itemNo: row.item.itemNo,
        })))
      } else {
        const item = input.itemId && await tx.tenderItem.findFirst({
          where: { id: input.itemId, lotId: input.lotId, organizationId }, select: { id: true, itemNo: true },
        })
        if (input.itemId && !item) throw new BadRequestException('Dòng hàng hóa không thuộc lot đã chọn.')
        const chunks = await tx.documentParseChunk.findMany({
          where: { versionId: version.id, unitIndex: input.unitIndex }, select: { ordinal: true },
          orderBy: { ordinal: 'asc' }, take: MAX_EXTRACTION_SOURCES + 1,
        })
        assignments = chunks.map(({ ordinal }) => ({ ordinal, itemId: item ? item.id : null, itemNo: item ? item.itemNo : null }))
      }
      if (!assignments.length) throw new BadRequestException('Không có đoạn nguồn để trích xuất. Kiểm tra cột yêu cầu hoặc vị trí đã chọn.')
      if (assignments.length > MAX_EXTRACTION_SOURCES) throw new BadRequestException('Nguồn vượt 2.000 đoạn. Chọn một trang hoặc sheet nhỏ hơn.')
      const snapshot = {
        engine: EXTRACTION_ENGINE, parserVersion: version.parseJob!.parserVersion!,
        explicit: Boolean(input.mapping), assignments,
      }
      // Item labels are for ordering and can be edited later. Identity stays pinned to item IDs.
      const digest = fingerprint({
        tenderId, lotId: input.lotId, versionId: version.id,
        engine: snapshot.engine, parserVersion: snapshot.parserVersion, explicit: snapshot.explicit,
        assignments: assignments.map(({ ordinal, itemId }) => ({ ordinal, itemId })),
      })
      const created = await tx.extractionRun.createMany({ data: {
        organizationId, tenderId, lotId: input.lotId, versionId: version.id,
        fingerprint: digest, input: snapshot, createdByUserId: userId,
      }, skipDuplicates: true })
      let run = await tx.extractionRun.findUniqueOrThrow({
        where: { organizationId_fingerprint: { organizationId, fingerprint: digest } }, include: summaryInclude,
      })
      if (run.status === 'FAILED' && ['EXTRACTOR_UNAVAILABLE', 'TEMPORARY_FAILURE', 'LEASE_EXPIRED'].includes(run.errorCode ?? '')) {
        await tx.extractionRun.updateMany({
          where: { id: run.id, status: 'FAILED' },
          data: { status: 'QUEUED', attempts: 0, availableAt: new Date(), errorCode: null },
        })
        run = await tx.extractionRun.findUniqueOrThrow({ where: { id: run.id }, include: summaryInclude })
      }
      if (created.count || importedCount) await tx.tenderAuditLog.create({ data: {
        organizationId, tenderId, lotId: input.lotId, actorUserId: userId, actorRole: role,
        action: 'EXTRACTION_QUEUED', summary: 'Tạo lần trích xuất yêu cầu.',
        details: { runId: run.id, versionId: version.id, importedCount },
      } })
      return { run: summarize(run), importedCount }
    })
    if (result.importedCount) await this.cache.invalidatePrefix(`tenders:${slug}:`)
    return result.run
  }

  async list(userId: string, slug: string, tenderId: string, lotId?: string) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      const runs = await tx.extractionRun.findMany({
        where: { ...this.filter(role, organizationId, tenderId), lotId }, include: summaryInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
      })
      return runs.map(summarize)
    })
  }

  async detail(userId: string, slug: string, tenderId: string, id: string, after: number) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      const run = await tx.extractionRun.findFirst({
        where: { ...this.filter(role, organizationId, tenderId), id }, include: summaryInclude,
      })
      if (!run) throw new NotFoundException('Không tìm thấy lần trích xuất.')
      const checklist = await tx.requirement.findMany({
        where: { extractionRunId: id, requirementNo: { gt: after } },
        orderBy: { requirementNo: 'asc' }, take: 101,
        include: { item: { select: { itemNo: true, name: true } },
          corrections: { orderBy: { revision: 'desc' }, take: 1 },
          sources: { include: { chunk: { select: { unitIndex: true, locator: true } } } } },
      })
      const requirements = checklist.slice(0, 100).map(requirement => {
        const correction = requirement.corrections[0]
        const original = readRule(requirement.rule)
        return {
          id: requirement.id, requirementNo: requirement.requirementNo, scope: requirement.scope,
          itemId: requirement.tenderItemId, itemNo: requirement.item?.itemNo ?? null, itemName: requirement.item?.name ?? null,
          rawText: requirement.rawText, original, current: correction ? readRule(correction.rule) : original,
          revision: correction?.revision ?? 0,
          sources: requirement.sources.map(source => ({
            versionId: source.versionId, ordinal: source.ordinal, unitIndex: source.chunk.unitIndex,
            locator: source.chunk.locator,
          })),
        }
      })
      return { ...summarize(run), requirements, nextAfter: checklist.length > 100 ? requirements[99].requirementNo : null }
    })
  }

  async correct(userId: string, slug: string, tenderId: string, runId: string, requirementId: string, body: unknown) {
    const { baseRevision, reason, rule } = correctionOf(body)
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      this.writable(role)
      const requirement = await tx.requirement.findFirst({
        where: { id: requirementId, extractionRunId: runId,
          run: { ...this.filter(role, organizationId, tenderId), status: 'COMPLETED' } },
        select: { lotId: true, tenderItemId: true, corrections: {
          orderBy: { revision: 'desc' }, take: 1, select: { revision: true },
        } },
      })
      if (!requirement) throw new NotFoundException('Không tìm thấy yêu cầu có thể chỉnh sửa.')
      if ((requirement.corrections[0]?.revision ?? 0) !== baseRevision) {
        throw new ConflictException('Yêu cầu đã thay đổi. Tải lại trước khi sửa.')
      }
      const revision = baseRevision + 1
      const result = await tx.requirementCorrection.createMany({ data: {
        organizationId, requirementId, revision, rule, reason, actorUserId: userId,
      }, skipDuplicates: true })
      if (!result.count) throw new ConflictException('Yêu cầu vừa được sửa. Tải lại trước khi sửa.')
      await tx.tenderAuditLog.create({ data: {
        organizationId, tenderId, lotId: requirement.lotId, itemId: requirement.tenderItemId,
        actorUserId: userId, actorRole: role, action: 'REQUIREMENT_CORRECTED',
        summary: 'Hiệu chỉnh yêu cầu kỹ thuật.',
        details: { runId, requirementId, revision },
      } })
      return tx.requirementCorrection.findUniqueOrThrow({
        where: { requirementId_revision: { requirementId, revision } },
        select: { revision: true, reason: true, rule: true, createdAt: true },
      })
    })
  }

  async history(userId: string, slug: string, tenderId: string, runId: string, requirementId: string) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      const exists = await tx.requirement.findFirst({
        where: { id: requirementId, extractionRunId: runId, run: this.filter(role, organizationId, tenderId) },
        select: { id: true },
      })
      if (!exists) throw new NotFoundException('Không tìm thấy yêu cầu.')
      return tx.requirementCorrection.findMany({ where: { requirementId },
        select: { revision: true, reason: true, rule: true, createdAt: true }, orderBy: { revision: 'desc' } })
    })
  }
}
