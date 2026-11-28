import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import type { MembershipRole, Prisma } from '../../database/generated/client'
import { canCancelAnalysis, runAccess } from '../analysis/analysis-domain'
import { jobDto } from '../analysis/analysis.service'
import { OrganizationsService } from '../organizations/application/organizations.service'

@Injectable()
export class JobsService {
  constructor(private readonly organizations: OrganizationsService) {}

  get(userId: string, slug: string, jobId: string) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) =>
      jobDto(await this.find(tx, organizationId, role, jobId)))
  }

  cancel(userId: string, slug: string, jobId: string) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      const job = await this.find(tx, organizationId, role, jobId)
      if (!canCancelAnalysis(role, userId, job.run.createdByUserId)) {
        throw new ForbiddenException('Bạn không có quyền hủy tác vụ này.')
      }
      const requestedAt = new Date()
      const accepted = await tx.analysisJob.updateMany({
        where: { id: jobId, organizationId, cancelRequestedAt: null, status: { in: ['QUEUED', 'RUNNING'] } },
        data: { cancelRequestedAt: requestedAt },
      })
      if (accepted.count) {
        await tx.analysisJob.updateMany({
          where: { id: jobId, organizationId, status: 'QUEUED' }, data: { status: 'CANCELLED' },
        })
        await tx.tenderAuditLog.create({ data: {
          organizationId, tenderId: job.run.tenderId, lotId: job.run.lotId,
          actorUserId: userId, actorRole: role, action: 'ANALYSIS_CANCELLATION_REQUESTED',
          summary: 'Yêu cầu hủy lần phân tích.', details: { runId: job.runId, jobId },
        } })
      }
      const updated = await this.find(tx, organizationId, role, jobId)
      if (!accepted.count && updated.status !== 'CANCELLED' && !updated.cancelRequestedAt) {
        throw new ConflictException('Tác vụ đã kết thúc.')
      }
      return jobDto(updated)
    })
  }

  private async find(tx: Prisma.TransactionClient, organizationId: string, role: MembershipRole, jobId: string) {
    const job = await tx.analysisJob.findFirst({
      where: { id: jobId, organizationId, run: runAccess(organizationId, role) },
      select: {
        id: true, runId: true, status: true, stage: true, attempts: true, cancelRequestedAt: true,
        errorCode: true, updatedAt: true, completedPairs: true, run: { select: { tenderId: true, lotId: true, createdByUserId: true } },
      },
    })
    if (!job) throw new NotFoundException('Không tìm thấy tác vụ.')
    return job
  }
}
