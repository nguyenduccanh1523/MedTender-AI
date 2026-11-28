import type { MembershipRole } from '../../database/generated/client'
import type { MatchStatus } from '../matching/matching-domain'

export const reportFormats = ['PDF', 'XLSX'] as const
export const reportKinds = ['DRAFT', 'APPROVED'] as const
export const reportStatuses = ['QUEUED', 'RUNNING', 'READY', 'FAILED'] as const
export const reportTemplate = 'INTERNAL_COMPLIANCE_V1'
export type ReportFormat = typeof reportFormats[number]
export type ReportKind = typeof reportKinds[number]
export const reportMimes: Record<ReportFormat, string> = {
  PDF: 'application/pdf',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

export type ReportScope = { slug: string; tenderId: string; runId: string }
export type ReportExportSnapshot = {
  template: typeof reportTemplate
  organizationName: string
  tender: { title: string; reference: string | null; procurementStage: string }
  lot: { code: string; name: string }
  runId: string
  parentRunId: string | null
  runCreatedAt: string
  requestedAt: string
  requestedBy: string
  kind: ReportKind
  reviewRevision: number
  submitter: string | null
  reviewer: string | null
  approvedAt: string | null
  snapshotHash: string
  engine: string
  approvalPolicy: string
  evidencePolicy: string
}

export type ReportCell = string | number | null
export type ReportDocument = {
  snapshot: ReportExportSnapshot
  counts: Record<MatchStatus, number>
  models: string[]
  matrix: ReportCell[][]
  evidence: ReportCell[][]
  exceptions: ReportCell[][]
  audit: ReportCell[][]
}

export function canRequestReport(role: MembershipRole, kind: ReportKind) {
  if (kind === 'APPROVED') return role === 'BID_MANAGER'
  return ['OWNER', 'ADMIN', 'BID_MANAGER', 'ANALYST'].includes(role)
}

export function canReadReport(role: MembershipRole, actorId: string, requestedBy: string) {
  return ['OWNER', 'ADMIN', 'BID_MANAGER'].includes(role) || (role === 'ANALYST' && actorId === requestedBy)
}

export function reportDownloadName(id: string, format: ReportFormat, kind: ReportKind) {
  return `${reportTemplate}-${kind}-${id.slice(0, 8)}.${format.toLowerCase()}`
}
