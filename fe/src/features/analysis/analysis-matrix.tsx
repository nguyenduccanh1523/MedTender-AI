'use client'

import { useEffect, useRef, useState } from 'react'
import type { ReviewState } from '../reviews/api'
import { ReviewOverrideForm } from '../reviews/review-override'
import { getDocumentDetail, type DocumentDetail } from '../documents/api'
import { EvidenceViewer } from '../evidence-viewer/evidence-viewer'
import { getAnalysis, listMatches, type AnalysisDetail, type MatchEvidence, type MatchPage,
  type MatchRow, type MatchStatus } from './api'
import styles from './analysis-matrix.module.css'

export const matchLabels: Record<MatchStatus, string> = {
  PASS: 'Đáp ứng', FAIL: 'Không đáp ứng', UNKNOWN: 'Thiếu bằng chứng', NEEDS_REVIEW: 'Cần kiểm tra',
}

const reasonLabels: Record<MatchRow['reason'], string> = {
  RULE_MET: 'Bằng chứng xác minh đáp ứng điều kiện.',
  RULE_NOT_MET: 'Bằng chứng trực tiếp cho thấy thông số không đạt điều kiện.',
  NO_EVIDENCE: 'Chưa có bằng chứng cho thông số này.',
  REQUIREMENT_UNVERIFIED: 'Không xác minh được vị trí yêu cầu trong tài liệu hồ sơ.',
  QUOTE_UNVERIFIED: 'Không xác thực được nội dung hoặc vị trí trích dẫn của catalog.',
  WRONG_SCOPE: 'Nguồn chưa chứng minh được thông số thuộc đúng thiết bị và model.',
  UNIT_MISMATCH: 'Giá trị hoặc đơn vị chưa thể quy đổi để so sánh.',
  CONFLICTING_EVIDENCE: 'Các nguồn hợp lệ ghi nhận giá trị khác nhau.',
  LOW_OCR: 'Nguồn OCR có độ tin cậy thấp, cần đối chiếu ảnh gốc.',
  MANUAL_RULE: 'Điều kiện có ngữ cảnh hoặc loại yêu cầu cần kiểm tra thủ công.',
  MANUAL_SOURCE_TYPE: 'Loại bằng chứng này cần kiểm tra hiệu lực và phạm vi thủ công.',
  RESULT_EVIDENCE_UNVERIFIED: 'Kết quả trả về có tham chiếu chưa xác minh được.',
}

function locatorLabel(locator: MatchEvidence['locator']) {
  if (locator.kind === 'pdf') return `Trang ${Number(locator.pageIndex) + 1}`
  if (locator.kind === 'xlsx') return `${locator.sheet} · ${locator.range}`
  if (locator.kind === 'docx_paragraph') return `Đoạn ${Number(locator.paragraphIndex) + 1}`
  if (locator.kind === 'docx_table') return `Bảng ${Number(locator.tableIndex) + 1} · Dòng ${Number(locator.rowIndex) + 1} · Cột ${Number(locator.columnIndex) + 1}`
  return 'Vị trí nguồn'
}

const message = (error: unknown) => error instanceof Error ? error.message : 'Không thực hiện được yêu cầu.'
const number = new Intl.NumberFormat('vi-VN')

export function AnalysisMatrix({ slug, tenderId, runId, reviewRevision = 0, canOverride, onReviewChanged }: {
  slug: string; tenderId: string; runId: string
  reviewRevision?: number
  canOverride?: boolean
  onReviewChanged?: (state: ReviewState) => void
}) {
  const container = useRef<HTMLElement>(null)
  const [details, setDetails] = useState<AnalysisDetail>()
  const [page, setPage] = useState<MatchPage>()
  const [status, setStatus] = useState<MatchStatus | ''>('')
  const [itemId, setItemId] = useState('')
  const [productVersionId, setProductVersionId] = useState('')
  const [cursors, setCursors] = useState([0])
  const [rowId, setRowId] = useState<number>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [source, setSource] = useState<MatchEvidence>()
  const [document, setDocument] = useState<DocumentDetail>()
  const [sourceError, setSourceError] = useState('')
  const [loadingSource, setLoadingSource] = useState(false)
  const [mobileTab, setMobileTab] = useState<'list' | 'assessment' | 'sources'>('list')

  useEffect(() => {
    container.current?.focus({ preventScroll: true })
    container.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])

  useEffect(() => {
    let alive = true
    void getAnalysis(slug, tenderId, runId).then(result => {
      if (alive) setDetails(result)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [slug, tenderId, runId])

  const cursor = cursors[cursors.length - 1]
  useEffect(() => {
    const controller = new AbortController()
    void listMatches(slug, tenderId, runId, { status, itemId, productVersionId, after: cursor }, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setPage(result)
      }).catch(cause => {
        if (!controller.signal.aborted) setError(message(cause))
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [slug, tenderId, runId, status, itemId, productVersionId, cursor, retry, reviewRevision])

  function resetPage() {
    setLoading(true)
    setError('')
    setRowId(undefined)
    setCursors([0])
    setMobileTab('list')
  }

  function setPageCursors(next: number[]) {
    setLoading(true)
    setError('')
    setRowId(undefined)
    setCursors(next)
  }

  async function openSource(selected: MatchEvidence) {
    setSourceError('')
    setLoadingSource(true)
    try {
      const next = await getDocumentDetail(slug, selected.documentId)
      if (!next.versions.some(version => version.id === selected.versionId &&
        version.parseStatus === 'READY' && version.status === 'READY')) {
        throw new Error('Phiên bản nguồn hiện không mở được.')
      }
      setDocument(next)
      setSource(selected)
    } catch (cause) {
      setSourceError(message(cause))
    } finally {
      setLoadingSource(false)
    }
  }

  const row = loading || error ? undefined : (page?.rows.find(result => result.position === rowId) ?? page?.rows[0])
  const versions = [...new Map((details?.items ?? []).filter(item => !itemId || item.itemId === itemId)
    .flatMap(item => item.candidateVersions).map(version => [version.id, version])).values()]
  return (
    <section className={styles.matrix} aria-label="Ma trận đối chiếu" ref={container} tabIndex={-1}>
      <header className={styles.header}>
        <div><h3>Ma trận đối chiếu</h3><p>Chọn một cặp để xem kết luận, phép so sánh và vị trí nguồn.</p></div>
        {page && <span>{number.format(page.total)} cặp đã xử lý</span>}
      </header>
      {page && <div className={styles.metrics} role="group" aria-label="Lọc theo kết quả">
        {(Object.keys(matchLabels) as MatchStatus[]).map(key =>
          <button key={key} type="button" data-status={key} aria-pressed={status === key}
            onClick={() => { resetPage(); setStatus(status === key ? '' : key) }}>
            <strong>{number.format(page.summary[key])}</strong><span>{matchLabels[key]}</span>
          </button>)}
      </div>}
      <div className={styles.filters}>
        <label>Dòng hàng
          <select value={itemId} onChange={event => { resetPage(); setItemId(event.target.value); setProductVersionId('') }}>
            <option value="">Tất cả dòng hàng</option>
            {details?.items.map(item => <option key={item.itemId} value={item.itemId}>{item.itemNo} · {item.itemName}</option>)}
          </select>
        </label>
        <label>Phiên bản catalog
          <select value={productVersionId} onChange={event => { resetPage(); setProductVersionId(event.target.value) }}>
            <option value="">Tất cả phiên bản</option>
            {versions.map(version => <option key={version.id} value={version.id}>{version.sku} · {version.versionLabel}</option>)}
          </select>
        </label>
      </div>
      {error && <p className="notice notice-error" role="alert">{error}{' '}
        <button type="button" className="button button-secondary" onClick={() => {
          setLoading(true); setError(''); setRetry(value => value + 1)
        }}>Thử lại</button>
      </p>}
      {loading ? (
        <div className={styles.loading} role="status" aria-label="Đang tải ma trận"><i /><i /><i /></div>
      ) : !error && !row ? (
        <div className={styles.empty}>Không có cặp nào theo bộ lọc này.</div>
      ) : row && (
        <>
          <div className={styles.mobileTabs} role="group" aria-label="Các vùng ma trận">
            {([['list', 'Yêu cầu'], ['assessment', 'Kết quả'], ['sources', 'Nguồn']] as const).map(([key, label]) =>
              <button key={key} type="button" aria-pressed={mobileTab === key} onClick={() => setMobileTab(key)}>{label}</button>)}
          </div>
          <div className={styles.board} data-mobile={mobileTab}>
            <section className={styles.requirements} aria-label="Danh sách yêu cầu">
              <h4>Yêu cầu</h4>
              <div className={styles.rows}>
                {page!.rows.map(result => <button key={result.position} type="button" aria-pressed={row.position === result.position}
                  onClick={() => { setRowId(result.position); setMobileTab('assessment'); setSourceError('') }}>
                  <span><small>{result.itemNo} · Yêu cầu {String(result.requirementNo).padStart(2, '0')}</small>
                    <strong>{result.requirementText}</strong><small>{result.sku} · {result.productVersionLabel}</small></span>
                  <i data-status={result.status} title={matchLabels[result.status]} aria-label={matchLabels[result.status]} />
                </button>)}
              </div>
              <footer className={styles.pagination}>
                <button type="button" disabled={cursors.length === 1} onClick={() => setPageCursors(cursors.slice(0, -1))}>Trước</button>
                <span>Trang {cursors.length}</span>
                <button type="button" disabled={page?.nextCursor == null} onClick={() => setPageCursors([...cursors, page!.nextCursor!])}>Sau</button>
              </footer>
            </section>
            <section className={styles.assessment} aria-label="Kết quả so sánh">
              <header><h4>Kết quả</h4><span data-status={row.status} className={styles.badge}>{matchLabels[row.status]}</span></header>
              <div className={styles.candidate}>
                <strong>{row.productName}</strong><small>{row.sku} · {row.modelCode} · {row.productVersionLabel}</small>
              </div>
              <p className={styles.requirementText}>{row.requirementText}</p>
              <p className={styles.reason}>{reasonLabels[row.reason]}</p>
              {row.trace.length > 0 && <ol className={styles.trace} aria-label="Chi tiết phép so sánh">
                {row.trace.map(step => <li key={step.index}><strong>{step.attribute ?? `Điều kiện ${step.index + 1}`}</strong>
                  <span data-status={step.status} className={styles.badge}>{matchLabels[step.status]}</span>
                  <small>{step.comparison ?? reasonLabels[step.reason]}</small></li>)}
              </ol>}
              {row.review && <div className={styles.candidate}>
                <strong>Hiệu chỉnh · {matchLabels[row.review.status]}</strong>
                <small>{row.review.actorName} · {row.review.reason}</small>
              </div>}
              {canOverride && onReviewChanged && <ReviewOverrideForm key={row.position} row={row}
                scope={{ slug, tenderId, runId }} labels={matchLabels} onChange={onReviewChanged} />}
              <button type="button" className={styles.mobileSourceButton} onClick={() => setMobileTab('sources')}>Xem nguồn</button>
            </section>
            <section className={styles.sources} aria-label="Nguồn bằng chứng">
              <h4>Nguồn bằng chứng</h4>
              <EvidenceGroup title="Hồ sơ thầu" refs={row.requirementEvidence} disabled={loadingSource} open={openSource} />
              <EvidenceGroup title="Catalog" refs={row.productEvidence} disabled={loadingSource} open={openSource} />
              {row.review && <EvidenceGroup title="Nguồn hiệu chỉnh" refs={[row.review.evidence]}
                disabled={loadingSource} open={openSource} />}
              {loadingSource && <div className={styles.loading} role="status" aria-label="Đang mở nguồn"><i /></div>}
              {sourceError && <p className="notice notice-error" role="alert">{sourceError}</p>}
            </section>
          </div>
        </>
      )}
      {source && document && <EvidenceViewer slug={slug} document={document} initialSource={source}
        onClose={() => { setSource(undefined); setDocument(undefined) }} />}
    </section>
  )
}

function EvidenceGroup({ title, refs, open, disabled }: {
  title: string; refs: MatchEvidence[]; open: (source: MatchEvidence) => Promise<void>; disabled: boolean
}) {
  return <div className={styles.evidenceGroup}>
    <h5>{title}</h5>
    {!refs.length && <p>Chưa có nguồn xác minh.</p>}
    {refs.map((source, index) => <article key={`${source.versionId}:${source.ordinal}:${index}`}>
      <div><strong>{source.title}</strong><small>{source.versionLabel} · {locatorLabel(source.locator)}</small></div>
      <blockquote>{source.quote}</blockquote>
      <button type="button" onClick={() => void open(source)} disabled={disabled}>Mở nguồn</button>
    </article>)}
  </div>
}
