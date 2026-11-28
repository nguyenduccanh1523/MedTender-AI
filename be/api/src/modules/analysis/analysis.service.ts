import { ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { MembershipRole, Prisma } from '../../database/generated/client'
import { OrganizationsService } from '../organizations/application/organizations.service'
import { analysisHash, assertCanStart, canCancelAnalysis, readCreateInput, readRunInput, runAccess } from './analysis-domain'
import type { AnalysisDetailDto, AnalysisJobDto } from './analysis.dto'
import { prepareAnalysis } from './analysis-snapshot'

const reader = {
  id: true, tenderId: true, lotId: true, parentRunId: true, extractionRunId: true, pairCount: true, createdAt: true, createdByUserId: true,
  lot: { select: { code: true, name: true } },
  _count: { select: { candidates: true, inputDocuments: true } },
  job: { select: { id: true, runId: true, status: true, stage: true, attempts: true,
    cancelRequestedAt: true, errorCode: true, updatedAt: true, completedPairs: true } },
} satisfies Prisma.AnalysisRunSelect

type RunRecord = Prisma.AnalysisRunGetPayload<{ select: typeof reader }>
type JobRecord = NonNullable<RunRecord['job']>

export function jobDto(job: JobRecord): AnalysisJobDto {
  return { id: job.id, runId: job.runId, status: job.status, stage: job.stage, attempts: job.attempts,
    errorCode: job.errorCode, completedPairs: job.completedPairs, updatedAt: job.updatedAt,
    cancelRequested: job.cancelRequestedAt !== null && job.status === 'RUNNING' }
}

function runDto(run: RunRecord, actor: string, role: MembershipRole) {
  if (!run.job) throw new ConflictException('Lần phân tích chưa có tác vụ.')
  return {
    id: run.id, tenderId: run.tenderId, lotId: run.lotId, lotCode: run.lot.code, lotName: run.lot.name,
    extractionRunId: run.extractionRunId, pairCount: run.pairCount, candidateCount: run._count.candidates,
    canCancel: canCancelAnalysis(role, actor, run.createdByUserId) && !run.job.cancelRequestedAt &&
      ['QUEUED', 'RUNNING'].includes(run.job.status),
    createdAt: run.createdAt, parentRunId: run.parentRunId, job: jobDto(run.job),
  }
}

@Injectable()
export class AnalysisService {
  constructor(private readonly organizations: OrganizationsService) {}

  options(userId: string, slug: string, tenderId: string, lotId?: string, q = '') {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      assertCanStart(role)
      const tender = await tx.tender.findFirst({ where: { id: tenderId, organizationId }, select: { id: true } })
      if (!tender) throw new NotFoundException('Không tìm thấy hồ sơ thầu.')
      const runs = await tx.extractionRun.findMany({
        where: { organizationId, tenderId, lotId, status: 'COMPLETED', requirements: { some: {} },
          parseJob: { status: 'READY', version: { status: 'READY', rightsConfirmed: true, fileAsset: { scanStatus: 'CLEAN' } } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
        select: { id: true, lotId: true, _count: { select: { requirements: true } },
          parseJob: { select: { version: { select: { versionLabel: true, document: { select: { title: true } } } } } } },
      })
      const query = q.trim().slice(0, 100)
      const versions = await tx.productVersion.findMany({
        where: { organizationId, status: 'PUBLISHED', product: { status: 'ACTIVE' },
          ...(query ? { OR: [
            { product: { name: { contains: query, mode: 'insensitive' } } },
            { product: { sku: { contains: query, mode: 'insensitive' } } },
            { modelCode: { contains: query, mode: 'insensitive' } },
          ] } : {}) },
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }], take: 40,
        select: { id: true, versionLabel: true, modelCode: true, product: { select: { name: true, sku: true } } },
      })
      return {
        checklists: runs.map(run => ({ id: run.id, lotId: run.lotId, total: run._count.requirements,
          documentTitle: run.parseJob.version.document.title, versionLabel: run.parseJob.version.versionLabel })),
        versions: versions.map(({ product, ...version }) => ({ ...version, productName: product.name, sku: product.sku })),
      }
    })
  }

  preview(userId: string, slug: string, tenderId: string, body: unknown) {
    const input = readRunInput(body)
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      assertCanStart(role)
      return (await prepareAnalysis(tx, organizationId, tenderId, input)).preview
    })
  }

  create(userId: string, slug: string, tenderId: string, body: unknown, header: unknown) {
    const { input, previewHash, key } = readCreateInput(body, header)
    const requestHash = analysisHash({ tenderId, input, previewHash })
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      assertCanStart(role)
      const scope = `analysis:${organizationId}:${userId}:${key}`
      await tx.$queryRaw`SELECT 1::int AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))) AS request_lock`
      const existing = await tx.analysisRequestKey.findUnique({
        where: { organizationId_actorUserId_requestKey: { organizationId, actorUserId: userId, requestKey: key } },
        include: { run: { select: reader } },
      })
      if (existing) {
        if (existing.requestHash !== requestHash) throw new ConflictException('Idempotency-Key đã dùng cho đầu vào khác.')
        return runDto(existing.run, userId, role)
      }
      const { snapshot, preview, versionIds } = await prepareAnalysis(tx, organizationId, tenderId, input)
      if (preview.previewHash !== previewHash) {
        throw new ConflictException('Đầu vào hoặc chính sách vừa thay đổi. Kiểm tra lại trước khi chạy.')
      }
      const id = randomUUID()
      const jobId = randomUUID()
      await tx.analysisRun.create({ data: {
        id, organizationId, tenderId, lotId: input.lotId, extractionRunId: input.extractionRunId,
        parentRunId: input.parentRunId, snapshot, snapshotHash: previewHash, pairCount: preview.pairCount, createdByUserId: userId,
      } })
      await tx.analysisInputDocument.createMany({ data: versionIds.map(versionId => ({ runId: id, organizationId, versionId })) })
      await tx.analysisCandidate.createMany({ data: input.candidates.map(candidate => ({
        ...candidate, runId: id, lotId: input.lotId, organizationId,
      })) })
      await tx.analysisJob.create({ data: { id: jobId, runId: id, organizationId } })
      await tx.analysisOutbox.create({ data: { jobId, organizationId } })
      await tx.analysisRequestKey.create({ data: {
        organizationId, actorUserId: userId, requestKey: key, requestHash, runId: id,
      } })
      await tx.tenderAuditLog.create({ data: {
        organizationId, tenderId, lotId: input.lotId, actorUserId: userId, actorRole: role,
        action: 'ANALYSIS_CREATED', summary: 'Tạo lần phân tích và chốt đầu vào.',
        details: { runId: id, jobId, parentRunId: input.parentRunId ?? null, pairCount: preview.pairCount },
      } })
      return runDto(await tx.analysisRun.findUniqueOrThrow({ where: { id }, select: reader }), userId, role)
    })
  }

  list(userId: string, slug: string, tenderId: string) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      const exists = await tx.tender.count({ where: { organizationId, id: tenderId } })
      if (!exists) throw new NotFoundException('Không tìm thấy hồ sơ thầu.')
      const runs = await tx.analysisRun.findMany({
        where: { ...runAccess(organizationId, role), tenderId }, select: reader,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
      })
      return runs.map(run => runDto(run, userId, role))
    })
  }

  detail(userId: string, slug: string, tenderId: string, runId: string): Promise<AnalysisDetailDto> {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      const run = await tx.analysisRun.findFirst({
        where: { ...runAccess(organizationId, role), tenderId, id: runId }, select: { ...reader, snapshot: true },
      })
      if (!run) throw new NotFoundException('Không tìm thấy lần phân tích.')
      const snapshot = run.snapshot as unknown as Awaited<ReturnType<typeof prepareAnalysis>>['snapshot']
      return { ...runDto(run, userId, role), documentTitle: snapshot.extraction.documentTitle,
        versionLabel: snapshot.extraction.versionLabel, items: snapshot.items, documentCount: run._count.inputDocuments }
    })
  }

  dashboard(userId: string, slug: string) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      const tenders = await tx.tender.count({ where: { organizationId } })
      const jobs = await tx.analysisJob.groupBy({
        by: ['status'], where: { organizationId, run: runAccess(organizationId, role) },
        _count: true, _max: { updatedAt: true },
      })
      const pendingReview = await tx.analysisReviewEvent.count({
        where: { organizationId, action: 'SUBMITTED',
          run: { ...runAccess(organizationId, role), job: { status: 'REVIEW_REQUIRED' } } },
      })
      const latest = Math.max(0, ...jobs.map(job => job._max.updatedAt?.getTime() ?? 0))
      const counts = new Map(jobs.map(job => [job.status, job._count]))
      return {
        tenders, runs: jobs.reduce((total, job) => total + job._count, 0),
        active: (counts.get('QUEUED') ?? 0) + (counts.get('RUNNING') ?? 0),
        failed: counts.get('FAILED') ?? 0, ready: counts.get('READY') ?? 0,
        pendingReview, lastActivity: latest ? new Date(latest).toISOString() : null,
      }
    })
  }
}
