import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { MembershipRole, Prisma } from '../../database/generated/client'
import { ObjectStorageService } from '../../integrations/object-storage/object-storage.service'
import { isRecord } from '../../integrations/requirement-extractor/contract'
import { runAccess } from '../analysis/analysis-domain'
import type { AuthenticatedIdentity } from '../identity/application/identity.service'
import { MATCH_ENGINE } from '../matching/matching-domain'
import { OrganizationsService } from '../organizations/application/organizations.service'
import { assertAnalysisSourcesAvailable, freshMembershipRole, lockAnalysisRun, matchReadyStatuses } from '../reviews/review-domain'
import {
  canReadReport, canRequestReport, reportDownloadName, reportFormats, reportKinds, reportMimes, reportTemplate,
  type ReportExportSnapshot, type ReportFormat, type ReportKind, type ReportScope,
} from './report-domain'

const publicFields = {
  id: true, format: true, kind: true, status: true, reviewRevision: true, createdAt: true, errorCode: true,
} satisfies Prisma.ReportExportSelect

type ReportRow = Prisma.ReportExportGetPayload<{ select: typeof publicFields }>

function reportDto(report: ReportRow, scope: ReportScope) {
  const downloadUrl = report.status === 'READY' ? `/api/v1/organizations/${encodeURIComponent(scope.slug)}/tenders/${scope.tenderId}/analyses/${scope.runId}/exports/${report.id}/download` : null
  return { ...report, downloadUrl }
}

@Injectable()
export class ReportsService {
  constructor(private readonly organizations: OrganizationsService, private readonly storage: ObjectStorageService) {}

  list(userId: string, scope: ReportScope) {
    return this.organizations.withWorkspace(userId, scope.slug, async (tx, organizationId, role) => {
      const run = await this.findRun(tx, organizationId, scope, role)
      const allowed = role === 'ANALYST' || ['OWNER', 'ADMIN', 'BID_MANAGER'].includes(role)
      const exports = allowed ? await tx.reportExport.findMany({
        where: { organizationId, runId: run.id, ...(role === 'ANALYST' ? { requestedByUserId: userId } : {}) },
        select: publicFields, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 25,
      }) : []
      return { exports: exports.map(report => reportDto(report, scope)),
        canDraft: matchReadyStatuses.some(status => status === run.job?.status) && canRequestReport(role, 'DRAFT'),
        canApproved: run.job?.status === 'APPROVED' && canRequestReport(role, 'APPROVED') }
    })
  }

  create(user: AuthenticatedIdentity, scope: ReportScope, body: unknown) {
    if (!isRecord(body) || !reportFormats.includes(body.format as ReportFormat) ||
      !reportKinds.includes(body.kind as ReportKind)) throw new BadRequestException('Định dạng hoặc loại báo cáo không hợp lệ.')
    const format = body.format as ReportFormat
    const kind = body.kind as ReportKind
    return this.organizations.withWorkspace(user.id, scope.slug, async (tx, organizationId) => {
      await lockAnalysisRun(tx, organizationId, scope.runId)
      const role = await freshMembershipRole(tx)
      if (!role || !canRequestReport(role, kind)) throw new ForbiddenException('Vai trò hiện tại không được yêu cầu loại báo cáo này.')
      const run = await this.findRun(tx, organizationId, scope, role)
      if (!run.job?.matchingSummary || !matchReadyStatuses.some(status => status === run.job?.status)) {
        throw new ConflictException('Chờ đối chiếu xong trước khi xuất báo cáo.')
      }
      await assertAnalysisSourcesAvailable(tx, organizationId, run.id)
      const submitted = await tx.analysisReviewEvent.findFirst({
        where: { organizationId, runId: run.id, action: 'SUBMITTED' },
        select: { actorName: true, actorUserId: true },
      })
      const approved = kind === 'APPROVED' ? await tx.analysisReviewEvent.findFirst({
        where: { organizationId, runId: run.id, action: 'APPROVED', actorRole: 'REVIEWER',
          revision: run.job.reviewRevision },
        select: { actorName: true, actorUserId: true, createdAt: true },
      }) : null
      if (kind === 'APPROVED' && (run.job.status !== 'APPROVED' || !approved || !submitted ||
        [run.createdByUserId, submitted.actorUserId].includes(approved.actorUserId))) {
        throw new ConflictException('Báo cáo Approved cần quyết định của Reviewer độc lập.')
      }
      const key = { runId: run.id, requestedByUserId: user.id, format, kind, reviewRevision: run.job.reviewRevision }
      const existing = await tx.reportExport.findUnique({
        where: { runId_requestedByUserId_format_kind_reviewRevision: key }, select: publicFields,
      })
      if (existing && existing.status !== 'FAILED') return reportDto(existing, scope)
      if (existing) {
        const retry = await tx.reportExport.update({ where: { id: existing.id }, select: publicFields,
          data: { status: 'QUEUED', availableAt: new Date(), attempts: 0, errorCode: null } })
        return reportDto(retry, scope)
      }
      const organization = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } })
      const stored = await tx.analysisRun.findUniqueOrThrow({ where: { id: run.id }, select: { snapshot: true } })
      const pinned = isRecord(stored.snapshot) ? stored.snapshot : {}
      const tender = isRecord(pinned.tender) && typeof pinned.tender.title === 'string' &&
        typeof pinned.tender.procurementStage === 'string' ? {
          title: pinned.tender.title, reference: typeof pinned.tender.reference === 'string' ? pinned.tender.reference : null,
          procurementStage: pinned.tender.procurementStage,
        } : run.lot.tender
      const lot = isRecord(pinned.lot) && typeof pinned.lot.name === 'string' && typeof pinned.lot.code === 'string'
        ? { name: pinned.lot.name, code: pinned.lot.code } : { name: run.lot.name, code: run.lot.code }
      const state = isRecord(pinned.policies) ? pinned.policies : {}
      const at = new Date()
      const snapshot: ReportExportSnapshot = {
        template: reportTemplate, kind, organizationName: organization.name, tender, lot, runId: run.id,
        parentRunId: run.parentRunId, runCreatedAt: run.createdAt.toISOString(), requestedAt: at.toISOString(),
        requestedBy: user.name, reviewRevision: key.reviewRevision, submitter: submitted?.actorName ?? null,
        reviewer: approved?.actorName ?? null, approvedAt: approved?.createdAt.toISOString() ?? null,
        snapshotHash: run.snapshotHash, engine: MATCH_ENGINE,
        approvalPolicy: isRecord(state.approval) && typeof state.approval.version === 'string' ? state.approval.version : '',
        evidencePolicy: isRecord(state.evidence) && typeof state.evidence.version === 'string' ? state.evidence.version : '',
      }
      const exportRow = await tx.reportExport.create({
        data: { ...key, id: randomUUID(), organizationId, snapshot, createdAt: at }, select: publicFields,
      })
      await tx.tenderAuditLog.create({ data: {
        organizationId, tenderId: scope.tenderId, lotId: run.lotId, actorUserId: user.id, actorRole: role,
        action: 'REPORT_EXPORT_REQUESTED', summary: `Yêu cầu xuất báo cáo ${kind} ${format}.`,
        details: { runId: run.id, exportId: exportRow.id, reviewRevision: key.reviewRevision },
      } })
      return reportDto(exportRow, scope)
    })
  }

  async download(userId: string, scope: ReportScope, exportId: string) {
    const stored = await this.organizations.withWorkspace(userId, scope.slug, async (tx, organizationId, role) => {
      const run = await this.findRun(tx, organizationId, scope, role)
      const row = await tx.reportExport.findFirst({ where: { id: exportId, organizationId, runId: run.id } })
      if (!row || !canReadReport(role, userId, row.requestedByUserId)) throw new NotFoundException('Không tìm thấy báo cáo.')
      if (row.status !== 'READY' || !row.objectKey || !row.sha256 || row.sizeBytes === null) {
        throw new ConflictException('Tệp báo cáo chưa sẵn sàng.')
      }
      await assertAnalysisSourcesAvailable(tx, organizationId, run.id)
      return { asset: { objectKey: row.objectKey, sha256: row.sha256, sizeBytes: row.sizeBytes },
        format: row.format as ReportFormat, kind: row.kind as ReportKind }
    })
    const content = await this.storage.getVerifiedBuffer(stored.asset).catch(() => {
      throw new ServiceUnavailableException('Chưa thể lấy tệp báo cáo từ kho riêng.')
    })
    return { content, mime: reportMimes[stored.format], filename: reportDownloadName(exportId, stored.format, stored.kind) }
  }

  private async findRun(tx: Prisma.TransactionClient, organizationId: string, scope: ReportScope, role: MembershipRole) {
    const run = await tx.analysisRun.findFirst({
      where: { ...runAccess(organizationId, role), id: scope.runId, tenderId: scope.tenderId },
      select: {
        id: true, lotId: true, parentRunId: true, createdByUserId: true, createdAt: true, snapshotHash: true,
        lot: { select: { code: true, name: true, tender: { select: { title: true, reference: true, procurementStage: true } } } },
        job: { select: { status: true, reviewRevision: true, matchingSummary: true } },
      },
    })
    if (!run) throw new NotFoundException('Không tìm thấy lần phân tích.')
    return run
  }
}
