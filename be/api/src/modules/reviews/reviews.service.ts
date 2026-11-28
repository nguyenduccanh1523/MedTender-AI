import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { MembershipRole, Prisma } from '../../database/generated/client'
import { isRecord } from '../../integrations/requirement-extractor/contract'
import { runAccess } from '../analysis/analysis-domain'
import type { AuthenticatedIdentity } from '../identity/application/identity.service'
import type { MatchPayload } from '../matching/matching-domain'
import { OrganizationsService } from '../organizations/application/organizations.service'
import {
  assertAnalysisSourcesAvailable, canSubmitReview, freshMembershipRole, lockAnalysisRun, readDecision,
  readOverride, reviewReason,
} from './review-domain'

type Scope = { user: AuthenticatedIdentity; slug: string; tenderId: string; runId: string }

const reviewerEventSelect = {
  revision: true, action: true, actorUserId: true, actorName: true, actorRole: true,
  reason: true, createdAt: true, position: true, overrideStatus: true,
} satisfies Prisma.AnalysisReviewEventSelect

async function lastInputEditor(tx: Prisma.TransactionClient, organizationId: string, snapshot: Prisma.JsonValue) {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.requirements)) return null
  const correctionIds = snapshot.requirements.flatMap(requirement =>
    isRecord(requirement) && typeof requirement.correctionId === 'string' ? [requirement.correctionId] : [])
  if (!correctionIds.length) return null
  return (await tx.requirementCorrection.findFirst({
    where: { organizationId, id: { in: correctionIds } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { actorUserId: true },
  }))?.actorUserId ?? null
}

@Injectable()
export class ReviewsService {
  constructor(private readonly organizations: OrganizationsService) {}

  read(scope: Scope) {
    return this.organizations.withWorkspace(scope.user.id, scope.slug, async (tx, organizationId, role) => {
      const run = await this.find(tx, scope, organizationId, role)
      const state = await this.workflow(tx, run, scope.user.id, role)
      const events = await tx.analysisReviewEvent.findMany({
        where: { runId: run.id, organizationId, action: { not: 'OVERRIDDEN' } },
        orderBy: { revision: 'asc' }, select: reviewerEventSelect,
      })
      const lastOverride = state.lastOverride
      return { reviewRevision: run.job.reviewRevision, submitted: !!state.submission, canSubmit: state.canSubmit,
        canDecide: state.canDecide, canOverride: state.canOverride, decisionBlock: state.decisionBlock,
        events: [...events, ...(lastOverride ? [lastOverride] : [])].sort((a, b) => a.revision - b.revision) }
    })
  }

  queue(userId: string, slug: string) {
    return this.organizations.withWorkspace(userId, slug, async (tx, organizationId, role) => {
      if (role !== 'REVIEWER') throw new ForbiddenException('Hàng chờ dành cho Reviewer.')
      const entries = await tx.analysisReviewEvent.findMany({
        where: { organizationId, action: 'SUBMITTED', run: { job: { status: 'REVIEW_REQUIRED' } } },
        orderBy: [{ createdAt: 'asc' }, { revision: 'asc' }], take: 75,
        select: { runId: true, actorName: true, createdAt: true, run: { select: {
          tenderId: true, pairCount: true, lot: { select: { name: true, tender: { select: { title: true } } } },
        } } },
      })
      return entries.map(({ run, ...entry }) => ({ runId: entry.runId, tenderId: run.tenderId,
        tenderTitle: run.lot.tender.title, lotName: run.lot.name, pairCount: run.pairCount,
        submittedBy: entry.actorName, submittedAt: entry.createdAt }))
    })
  }

  async submit(scope: Scope, body: unknown) {
    if (body !== undefined && !isRecord(body)) throw new BadRequestException('Nội dung gửi thẩm định không hợp lệ.')
    const reason = reviewReason(isRecord(body) ? body.reason : undefined, true)
    await this.mutate(scope, async (tx, run, state, role) => {
      if (!canSubmitReview(role, scope.user.id, run.createdByUserId)) {
        throw new ForbiddenException('Chỉ Analyst tạo run hoặc Bid Manager được gửi thẩm định.')
      }
      if (state.submission) throw new ConflictException('Lần phân tích đã được gửi thẩm định.')
      await this.record(tx, scope, run, role, 'SUBMITTED', reason)
    })
    return this.read(scope)
  }

  async decide(scope: Scope, body: unknown) {
    const decision = readDecision(body)
    await this.mutate(scope, async (tx, run, state, role) => {
      if (role !== 'REVIEWER' || (state.submission && state.decisionBlock && !state.canDecide)) {
        throw new ForbiddenException(state.decisionBlock ?? 'Chỉ Reviewer độc lập được quyết định.')
      }
      if (!state.submission) throw new ConflictException('Analyst hoặc Bid Manager cần gửi lần phân tích để thẩm định.')
      if (run.job.reviewRevision !== decision.revision) {
        throw new ConflictException('Bản thẩm định vừa thay đổi. Tải lại trước khi quyết định.')
      }
      const snapshot = await this.snapshot(tx, run.id)
      const policy = isRecord(snapshot) && isRecord(snapshot.policies) ? snapshot.policies.approval : null
      if (!isRecord(policy) || policy.version !== 'independent-review-v1') {
        throw new ConflictException('Phiên bản chính sách thẩm định không được hỗ trợ.')
      }
      await this.record(tx, scope, run, role, decision.action, decision.reason)
    })
    return this.read(scope)
  }

  async override(scope: Scope, body: unknown) {
    const input = readOverride(body)
    await this.mutate(scope, async (tx, run, state, role) => {
      if (!state.canOverride) throw new ForbiddenException('Reviewer cần độc lập với người tạo và người gửi để hiệu chỉnh.')
      const match = await tx.analysisMatch.findFirst({
        where: { runId: run.id, organizationId: run.organizationId, position: input.position },
        select: { payload: true },
      })
      if (!match) throw new NotFoundException('Không tìm thấy cặp đối chiếu.')
      const payload = match.payload as unknown as MatchPayload
      const proof = (input.evidence.kind === 'PRODUCT' ? payload.productEvidence : payload.requirementEvidence)
        .find(source => source.versionId === input.evidence.versionId && source.ordinal === input.evidence.ordinal)
      if (!proof || (['PASS', 'FAIL'].includes(input.status) &&
        (input.evidence.kind !== 'PRODUCT' || !payload.requirementEvidence.length))) {
        throw new BadRequestException('Chọn bằng chứng đã xác minh của chính cặp. PASS/FAIL cần nguồn catalog và nguồn yêu cầu.')
      }
      await this.record(tx, scope, run, role, 'OVERRIDDEN', input.reason,
        { position: input.position, overrideStatus: input.status, evidence: proof })
    })
    return this.read(scope)
  }

  private async mutate(scope: Scope, operation: (tx: Prisma.TransactionClient,
    run: Awaited<ReturnType<ReviewsService['find']>>, state: Awaited<ReturnType<ReviewsService['workflow']>>,
    role: MembershipRole) => Promise<void>) {
    return this.organizations.withWorkspace(scope.user.id, scope.slug, async (tx, organizationId) => {
      await lockAnalysisRun(tx, organizationId, scope.runId)
      const role = await freshMembershipRole(tx)
      if (!role) throw new ForbiddenException('Quyền thành viên đã thay đổi.')
      const run = await this.find(tx, scope, organizationId, role)
      if (run.job.status !== 'REVIEW_REQUIRED') throw new ConflictException('Run đã có quyết định hoặc chưa đối chiếu xong.')
      await assertAnalysisSourcesAvailable(tx, organizationId, run.id)
      const state = await this.workflow(tx, run, scope.user.id, role)
      await operation(tx, run, state, role)
    })
  }

  private async find(tx: Prisma.TransactionClient, scope: Scope, organizationId: string, role: MembershipRole) {
    const run = await tx.analysisRun.findFirst({
      where: { ...runAccess(organizationId, role), id: scope.runId, tenderId: scope.tenderId },
      select: { id: true, organizationId: true, tenderId: true, lotId: true, createdByUserId: true,
        job: { select: { status: true, reviewRevision: true } } },
    })
    if (!run || !run.job) throw new NotFoundException('Không tìm thấy lần phân tích.')
    return { ...run, job: run.job }
  }

  private async workflow(tx: Prisma.TransactionClient, run: Awaited<ReturnType<ReviewsService['find']>>,
    actor: string, role: MembershipRole) {
    const submission = await tx.analysisReviewEvent.findFirst({
      where: { runId: run.id, organizationId: run.organizationId, action: 'SUBMITTED' },
      select: { actorUserId: true },
    })
    const pending = run.job.status === 'REVIEW_REQUIRED'
    const lastOverride = await tx.analysisReviewEvent.findFirst({
      where: { runId: run.id, organizationId: run.organizationId, action: 'OVERRIDDEN' },
      orderBy: { revision: 'desc' }, select: reviewerEventSelect,
    })
    const independent = actor !== run.createdByUserId && actor !== submission?.actorUserId
    let decisionBlock: string | null = null
    if (pending && submission && role === 'REVIEWER') {
      if (!independent) decisionBlock = 'Người tạo hoặc gửi run không thể tự thẩm định.'
      else {
        const lastEditor = lastOverride?.actorUserId ?? await lastInputEditor(tx, run.organizationId, await this.snapshot(tx, run.id))
        if (actor === lastEditor) decisionBlock = 'Người hiệu chỉnh cuối cùng cần một Reviewer khác ra quyết định.'
      }
    }
    return {
      submission, lastOverride, decisionBlock,
      canSubmit: pending && !submission && canSubmitReview(role, actor, run.createdByUserId),
      canDecide: pending && !!submission && role === 'REVIEWER' && !decisionBlock,
      canOverride: pending && !!submission && role === 'REVIEWER' && independent,
    }
  }

  private async snapshot(tx: Prisma.TransactionClient, id: string) {
    return (await tx.analysisRun.findUniqueOrThrow({ where: { id }, select: { snapshot: true } })).snapshot
  }

  private async record(tx: Prisma.TransactionClient, scope: Scope, run: Awaited<ReturnType<ReviewsService['find']>>,
    role: MembershipRole, action: 'SUBMITTED' | 'OVERRIDDEN' | 'APPROVED' | 'CHANGES_REQUESTED', reason: string,
    extra?: Pick<Prisma.AnalysisReviewEventUncheckedCreateInput, 'position' | 'overrideStatus' | 'evidence'>) {
    const revision = run.job.reviewRevision + 1
    await tx.analysisReviewEvent.create({ data: {
      id: randomUUID(), runId: run.id, organizationId: run.organizationId, revision, action,
      actorUserId: scope.user.id, actorName: scope.user.name, actorRole: role, reason, ...extra,
    } })
    await tx.analysisJob.update({ where: { runId: run.id }, data: {
      reviewRevision: revision, ...(action === 'APPROVED' || action === 'CHANGES_REQUESTED' ? { status: action } : {}),
    } })
    const summaries = {
      SUBMITTED: 'Gửi lần phân tích thẩm định độc lập.', OVERRIDDEN: 'Hiệu chỉnh kết quả đối chiếu.',
      APPROVED: 'Phê duyệt lần phân tích.', CHANGES_REQUESTED: 'Yêu cầu chỉnh sửa lần phân tích.',
    }
    await tx.tenderAuditLog.create({ data: {
      organizationId: run.organizationId, tenderId: run.tenderId, lotId: run.lotId,
      actorUserId: scope.user.id, actorRole: role, action: `ANALYSIS_${action}`,
      summary: summaries[action], details: { runId: run.id, revision, position: extra?.position ?? null },
    } })
  }
}
