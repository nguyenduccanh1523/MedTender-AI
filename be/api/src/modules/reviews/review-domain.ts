import { BadRequestException, ConflictException } from '@nestjs/common'
import { Prisma, type MembershipRole } from '../../database/generated/client'
import { isRecord } from '../../integrations/requirement-extractor/contract'
import { uuidInput } from '../analysis/analysis-domain'
import { matchStatuses, type MatchStatus } from '../matching/matching-domain'

export const reviewActions = ['SUBMITTED', 'OVERRIDDEN', 'APPROVED', 'CHANGES_REQUESTED'] as const
export const matchReadyStatuses = ['REVIEW_REQUIRED', 'APPROVED', 'CHANGES_REQUESTED'] as const

export function lockAnalysisRun(tx: Prisma.TransactionClient, organizationId: string, runId: string) {
  return tx.$queryRaw`SELECT 1::int AS locked FROM
    (SELECT pg_advisory_xact_lock(hashtextextended(${`review:${organizationId}:${runId}`}, 0))) AS run_lock`
}

export async function freshMembershipRole(tx: Prisma.TransactionClient): Promise<MembershipRole | null> {
  const schema = new URL(process.env.DATABASE_URL!).searchParams.get('schema') ?? 'public'
  const namespace = Prisma.raw(`"${schema.replaceAll('"', '""')}"`)
  const [row] = await tx.$queryRaw<{ role: MembershipRole | null }[]>`
    SELECT ${namespace}.lock_review_membership() AS role
  `
  return row?.role ?? null
}

export async function assertAnalysisSourcesAvailable(tx: Prisma.TransactionClient, organizationId: string, runId: string) {
  const blocked = await tx.analysisInputDocument.count({
    where: { organizationId, runId, version: { OR: [
      { status: { not: 'READY' } }, { rightsConfirmed: false }, { fileAsset: { scanStatus: { not: 'CLEAN' } } },
    ] } },
  })
  if (blocked) throw new ConflictException('Một tài liệu nguồn đã bị hạn chế. Liên hệ quản trị tổ chức để kiểm tra.')
}

export function reviewReason(value: unknown, optional = false) {
  if (optional && value === undefined) return ''
  if (typeof value !== 'string' || value.trim().length > 2000 || (!optional && value.trim().length < 5)) {
    throw new BadRequestException('Nhập lý do từ 5 đến 2.000 ký tự.')
  }
  return value.trim()
}

export function readOverride(value: unknown) {
  if (!isRecord(value) || !isRecord(value.evidence) ||
    typeof value.position !== 'number' || !Number.isInteger(value.position) || value.position < 1 || value.position > 10000 ||
    typeof value.status !== 'string' || !matchStatuses.includes(value.status as MatchStatus)) {
    throw new BadRequestException('Cặp đối chiếu hoặc trạng thái hiệu chỉnh không hợp lệ.')
  }
  const { kind, ordinal } = value.evidence
  if ((kind !== 'REQUIREMENT' && kind !== 'PRODUCT') || typeof ordinal !== 'number' ||
      !Number.isInteger(ordinal) || ordinal < 0 || ordinal >= 50000) {
    throw new BadRequestException('Tham chiếu bằng chứng không hợp lệ.')
  }
  return { position: value.position, status: value.status as MatchStatus, reason: reviewReason(value.reason),
    evidence: { kind, ordinal, versionId: uuidInput(value.evidence.versionId, 'Phiên bản tài liệu') } }
}

export function readDecision(value: unknown) {
  if (!isRecord(value) || !['APPROVE', 'REQUEST_CHANGES'].includes(String(value.decision))) {
    throw new BadRequestException('Quyết định thẩm định không hợp lệ.')
  }
  if (typeof value.reviewRevision !== 'number' || !Number.isSafeInteger(value.reviewRevision) || value.reviewRevision < 1) {
    throw new BadRequestException('Mở lại bản thẩm định mới nhất trước khi quyết định.')
  }
  return { action: value.decision === 'APPROVE' ? 'APPROVED' as const : 'CHANGES_REQUESTED' as const,
    reason: reviewReason(value.reason, value.decision === 'APPROVE'), revision: value.reviewRevision }
}

export function canSubmitReview(role: MembershipRole, actorId: string, creatorId: string) {
  return role === 'BID_MANAGER' || (role === 'ANALYST' && actorId === creatorId)
}
