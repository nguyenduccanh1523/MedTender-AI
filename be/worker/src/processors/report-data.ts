import type { Prisma } from '../../../api/src/database/generated/client'
import { analysisHash } from '../../../api/src/modules/analysis/analysis-domain'
import { isRecord } from '../../../api/src/integrations/requirement-extractor/contract'
import type { SourceLocator } from '../../../api/src/integrations/document-parser/parse-contract'
import type { EvidenceReference, MatchPayload, MatchStatus } from '../../../api/src/modules/matching/matching-domain'
import type { ReportCell, ReportDocument, ReportExportSnapshot } from '../../../api/src/modules/reports/report-domain'

export class ReportProcessingError extends Error {
  constructor(readonly code: string, readonly transient = false) { super(code) }
}

function locate(locator: SourceLocator) {
  switch (locator.kind) {
    case 'pdf': return `Trang ${locator.pageIndex + 1} · bbox ${locator.bbox.join(', ')}`
    case 'xlsx': return `${locator.sheet}!${locator.range}`
    case 'docx_paragraph': return `Đoạn ${locator.paragraphIndex + 1}`
    case 'docx_table': return `Bảng ${locator.tableIndex + 1}, hàng ${locator.rowIndex + 1}, cột ${locator.columnIndex + 1}`
  }
}

export async function reportData(tx: Prisma.TransactionClient, organizationId: string, runId: string, snapshot: ReportExportSnapshot): Promise<ReportDocument> {
  const run = await tx.analysisRun.findFirstOrThrow({
    where: { id: runId, organizationId }, select: { pairCount: true, snapshot: true, snapshotHash: true },
  })
  if (run.snapshotHash !== snapshot.snapshotHash || analysisHash(run.snapshot) !== run.snapshotHash) {
    throw new ReportProcessingError('INVALID_REPORT_INPUT')
  }
  const blocked = await tx.analysisInputDocument.count({
    where: { organizationId, runId, version: { OR: [
      { status: { not: 'READY' } }, { rightsConfirmed: false }, { fileAsset: { scanStatus: { not: 'CLEAN' } } },
    ] } },
  })
  if (blocked) throw new ReportProcessingError('SOURCE_RESTRICTED')
  const decisions = await tx.analysisReviewEvent.findMany({
    where: { organizationId, runId, revision: { lte: snapshot.reviewRevision } }, orderBy: { revision: 'asc' },
  })
  if (decisions.length !== snapshot.reviewRevision ||
    (snapshot.kind === 'APPROVED' && decisions.at(-1)?.action !== 'APPROVED')) {
    throw new ReportProcessingError('INVALID_REVIEW_CUTOFF')
  }
  const overrides = new Map(decisions.filter(row => row.action === 'OVERRIDDEN').map(row => [row.position, row]))
  const matches = await tx.analysisMatch.findMany({
    where: { organizationId, runId }, orderBy: { position: 'asc' },
    select: { position: true, status: true, payload: true, requirementId: true, productVersionId: true },
  })
  if (matches.length !== run.pairCount) throw new ReportProcessingError('INVALID_REPORT_COUNT')
  const collator = new Intl.Collator('vi', { numeric: true })
  const decoded = matches.map(row => ({ ...row, detail: row.payload as unknown as MatchPayload }))
    .sort((a, b) => collator.compare(a.detail.itemNo, b.detail.itemNo) || a.detail.requirementNo - b.detail.requirementNo ||
      collator.compare(a.detail.modelCode, b.detail.modelCode) || a.position - b.position)
  const report: ReportDocument = { snapshot, counts: { PASS: 0, FAIL: 0, UNKNOWN: 0, NEEDS_REVIEW: 0 },
    models: [], matrix: [], evidence: [], exceptions: [], audit: [] }
  const models = new Set<string>()
  const evidenceIds = new Map<string, string>()
  for (const row of decoded) {
    const detail = row.detail
    const candidate = `${detail.modelCode} · ${detail.productVersionLabel}`
    models.add(`${detail.sku} · ${candidate}`)
    const override = overrides.get(row.position)
    const status = (override?.overrideStatus ?? row.status) as MatchStatus
    report.counts[status]++
    const reviewEvidence = override?.evidence as unknown as EvidenceReference | undefined
    const sources = [...detail.requirementEvidence, ...detail.productEvidence, ...(reviewEvidence ? [reviewEvidence] : [])]
    const locations = new Set<string>()
    const ids = new Set<string>()
    for (const source of sources) {
      const key = `${row.requirementId}:${row.productVersionId}:${source.versionId}:${source.ordinal}:${analysisHash(source.quote)}`
      let id = evidenceIds.get(key)
      const location = locate(source.locator)
      locations.add(location)
      if (!id) {
        id = `EV-${String(evidenceIds.size + 1).padStart(5, '0')}`
        evidenceIds.set(key, id)
        report.evidence.push([id, row.requirementId, `${source.title} · ${source.versionLabel}`, candidate, source.quote,
          location, 'Theo bản nguồn đã chốt', status === 'NEEDS_REVIEW' ? 'Cần đối chiếu thủ công' : 'Đã đối chiếu vị trí'])
      }
      ids.add(id)
    }
    const comparisons = detail.trace.flatMap(step => step.comparison || []).join('\n')
    const difference = status === 'PASS' ? null : override ? 'REVIEW_OVERRIDE' : detail.reason
    report.matrix.push([detail.itemNo, detail.requirementNo, detail.requirementText,
      [candidate, comparisons].filter(Boolean).join('\n'), row.status, difference,
      [...ids].join(' · '), [...locations].join('\n'),
      override ? `${status} · ${override.actorName}\n${override.reason}` : null])
    if (status !== 'PASS') report.exceptions.push([detail.requirementText, difference, status,
      status === 'FAIL' ? 'Analyst · rà thông số chào' : 'Analyst · xác minh hoặc bổ sung nguồn', null])
  }
  report.models = [...models]
  const configuration = isRecord(run.snapshot) && isRecord(run.snapshot.configuration) ? run.snapshot.configuration : null
  const fields: Record<string, ReportCell> = {
    Run: snapshot.runId, 'Run gốc': snapshot.parentRunId, Snapshot: snapshot.snapshotHash, Engine: snapshot.engine,
    'Cấu hình đã chốt': configuration ? JSON.stringify(configuration) : null,
    'Chính sách thẩm định': snapshot.approvalPolicy, 'Chính sách bằng chứng': snapshot.evidencePolicy,
    'Mẫu báo cáo': snapshot.template, 'Người gửi': snapshot.submitter, 'Người duyệt': snapshot.reviewer,
    'Thời điểm duyệt': snapshot.approvedAt, 'Người yêu cầu xuất': snapshot.requestedBy,
    'Tạo run': snapshot.runCreatedAt, 'Yêu cầu xuất': snapshot.requestedAt, 'Phiên bản thẩm định': snapshot.reviewRevision,
  }
  report.audit.push(...Object.entries(fields).map(([label, value]) => [label, value, null, null, null]))
  report.audit.push(...decisions.map(event => [event.action, event.actorName, event.actorRole, event.createdAt.toISOString(), event.reason]))
  return report
}
