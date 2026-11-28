'use client'

import { useCallback, useEffect, useState } from 'react'
import type { TenderLot } from '../tenders/api'
import { ReportPanel } from '../reports/report-panel'
import { getReview, type ReviewState } from '../reviews/api'
import { ReviewPanel } from '../reviews/review-panel'
import { AnalysisMatrix } from './analysis-matrix'
import { AnalysisSetup } from './analysis-setup'
import { cancelAnalysis, getAnalysis, listAnalyses, type AnalysisDetail, type AnalysisRun } from './api'
import { useLiveAnalysis } from './use-live-analysis'
import styles from './analysis.module.css'

const amount = new Intl.NumberFormat('vi-VN')
const dateTime = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' })
const stageSteps = [
  { id: 'QUEUED', label: 'Vào hàng đợi' },
  { id: 'VERIFYING_SNAPSHOT', label: 'Xác minh bản chốt' },
  { id: 'PREPARING_PAIRS', label: 'Chuẩn bị cặp' },
  { id: 'MATCHING', label: 'Đối chiếu bằng chứng' },
  { id: 'REVIEW_REQUIRED', label: 'Chờ thẩm định' },
] as const
const statuses = {
  QUEUED: 'Đang xếp hàng', RUNNING: 'Đang xử lý', READY: 'Sẵn sàng đối chiếu',
  REVIEW_REQUIRED: 'Chờ thẩm định', APPROVED: 'Đã phê duyệt', CHANGES_REQUESTED: 'Cần chỉnh sửa',
  FAILED: 'Có lỗi', CANCELLED: 'Đã hủy',
} as const

const isActive = (run: AnalysisRun) => run.job.status === 'RUNNING' || run.job.status === 'QUEUED'
const hasActive = (data: AnalysisRun[]) => data.some(isActive)
const canShowMatrix = (status?: string) => status === 'REVIEW_REQUIRED' || status === 'APPROVED' || status === 'CHANGES_REQUESTED'

export function AnalysisWorkbench({ slug, tenderId, lots, canStart, initialRunId }: {
  slug: string
  tenderId: string
  lots: TenderLot[]
  canStart: boolean
  initialRunId?: string
}) {
  const load = useCallback(() => listAnalyses(slug, tenderId), [slug, tenderId])
  const { data, setData, error, streaming, update } = useLiveAnalysis(slug, load, hasActive)
  const [selectedId, setSelectedId] = useState(initialRunId)
  const [showSetup, setShowSetup] = useState(false)
  const [matrixRunId, setMatrixRunId] = useState(initialRunId)
  const [revisionOf, setRevisionOf] = useState<{ runId: string; lotId: string }>()
  const [reviewResult, setReviewResult] = useState<{ id: string; state: ReviewState }>()
  const [reviewError, setReviewError] = useState<{ id: string; message: string }>()
  const [reviewReload, setReviewReload] = useState(0)
  const selected = data?.find(run => run.id === selectedId) ?? data?.[0]

  const runId = selected?.id
  const runStatus = selected?.job.status
  const runUpdatedAt = selected?.job.updatedAt
  const review = runId !== undefined && reviewResult?.id === runId ? reviewResult.state : undefined
  const reviewIssue = runId !== undefined && reviewError?.id === runId ? reviewError.message : undefined

  useEffect(() => {
    if (!runId || !canShowMatrix(runStatus)) return
    const controller = new AbortController()
    void getReview({ slug, tenderId, runId }, controller.signal).then(state => {
      if (!controller.signal.aborted) { setReviewResult({ id: runId, state }); setReviewError(undefined) }
    }).catch(cause => {
      if (!controller.signal.aborted) setReviewError({ id: runId,
        message: cause instanceof Error ? cause.message : 'Không tải được thẩm định.' })
    })
    return () => controller.abort()
  }, [slug, tenderId, runId, runStatus, runUpdatedAt, reviewReload])

  function applyReview(state: ReviewState) {
    if (runId) setReviewResult({ id: runId, state })
    update()
  }

  function onCreated(run: AnalysisRun) {
    setData(old => [run, ...(old ?? []).filter(row => row.id !== run.id)])
    setSelectedId(run.id)
    setShowSetup(false)
    setRevisionOf(undefined)
    update()
  }

  return (
    <div className={styles.workbench} role="tabpanel" aria-label="Phân tích">
      <header className={styles.hero}>
        <div>
          <h2>Phân tích hồ sơ thầu</h2>
          <p>Đối chiếu checklist với catalog đã chốt và truy lại nguồn của từng kết quả.</p>
        </div>
        <div className={styles.heroActions}>
          {data && <span className={styles.live}><i data-connected={streaming} />{streaming ? 'Trực tiếp' : 'Tự làm mới'}</span>}
          {canStart && !showSetup && <button className="button button-primary" type="button" onClick={() => { setRevisionOf(undefined); setShowSetup(true) }}>
            <span aria-hidden="true">+</span> Lần phân tích mới
          </button>}
        </div>
      </header>

      {canStart && showSetup && <AnalysisSetup slug={slug} tenderId={tenderId} lots={lots} revisionOf={revisionOf} onCreated={onCreated}
        onClose={() => setShowSetup(false)} />}
      {error && <p className="notice notice-error" role="alert">{error}{' '}
        <button className="button button-secondary" type="button" onClick={update}>Thử lại</button>
      </p>}
      {!data && !error && <div className={styles.panel}>
        <div className={styles.skeleton} role="status" aria-label="Đang tải các lần phân tích"><i /><i /><i /></div>
      </div>}
      {data?.length === 0 && !showSetup && (
        <section className={styles.empty}>
          <h3>Chưa có lần phân tích</h3>
          <p>{canStart ? 'Khi đã có checklist và catalog, tạo lần phân tích đầu tiên từ hồ sơ này.' :
            'Lần phân tích do Analyst tạo sẽ hiển thị tại đây.'}</p>
        </section>
      )}
      {data && selected && (
        <div className={styles.results}>
          <aside className={styles.panel} aria-label="Lịch sử phân tích">
            <div className={styles.listHeading}><h3>Lịch sử</h3><span>{data.length}</span></div>
            <div className={styles.runList}>
              {data.map(run => <button type="button" key={run.id} aria-pressed={run.id === selected.id} onClick={() => setSelectedId(run.id)}>
                <span><strong>{run.lotCode} · {run.lotName}</strong><small>{dateTime.format(new Date(run.createdAt))}</small></span>
                <small>{statuses[run.job.status]}</small>
              </button>)}
            </div>
          </aside>
          <RunPanel key={selected.id} slug={slug} tenderId={tenderId} run={selected}
            onOpenMatrix={() => setMatrixRunId(selected.id)} onChanged={job => {
            setData(old => old?.map(row => row.id === selected.id ? { ...row, job, canCancel: false } : row))
            update()
          }} />
        </div>
      )}
      {selected && selected.id === matrixRunId && canShowMatrix(selected.job.status) &&
        <AnalysisMatrix key={selected.id} slug={slug} tenderId={tenderId} runId={selected.id}
          reviewRevision={review?.reviewRevision ?? 0} canOverride={review?.canOverride && selected.job.status === 'REVIEW_REQUIRED'}
          onReviewChanged={applyReview} />}
      {selected && canShowMatrix(selected.job.status) && <>
        {review && <ReviewPanel key={selected.id} scope={{ slug, tenderId, runId: selected.id }}
          state={review} status={selected.job.status} onChange={applyReview}
          onCreateRevision={canStart ? () => { setRevisionOf({ runId: selected.id, lotId: selected.lotId }); setShowSetup(true) } : undefined}/>}
        {!review && !reviewIssue && <section className={styles.panel} aria-busy="true">
          <div className={styles.skeleton} role="status" aria-label="Đang tải thông tin thẩm định"><i /><i /></div>
        </section>}
        {reviewIssue && <p role="alert" className="notice notice-error">{reviewIssue}{' '}
          <button type="button" className="button button-secondary" onClick={() => setReviewReload(value => value + 1)}>Thử lại</button>
        </p>}
        <ReportPanel key={selected.id} scope={{ slug, tenderId, runId: selected.id }}
          reviewRevision={review?.reviewRevision ?? 0} approved={selected.job.status === 'APPROVED'} />
      </>}
    </div>
  )
}

function RunPanel({ slug, tenderId, run, onChanged, onOpenMatrix }: {
  slug: string
  tenderId: string
  run: AnalysisRun
  onChanged: (job: AnalysisRun['job']) => void
  onOpenMatrix: () => void
}) {
  const [details, setDetails] = useState<AnalysisDetail>()
  const [detailsError, setDetailsError] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { job } = run
  const activeStep = stageSteps.findIndex(step => step.id === job.stage || (job.stage === 'READY' && step.id === 'PREPARING_PAIRS'))

  useEffect(() => {
    if (!detailsOpen || details) return
    let current = true
    void getAnalysis(slug, tenderId, run.id).then(result => {
      if (current) setDetails(result)
    }).catch(cause => {
      if (current) setDetailsError(cause instanceof Error ? cause.message : 'Không tải được bản chốt.')
    })
    return () => { current = false }
  }, [slug, tenderId, run.id, details, detailsOpen, attempt])

  async function cancel() {
    setError('')
    setBusy(true)
    try {
      onChanged(await cancelAnalysis(slug, job.id))
      setConfirming(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không hủy được tác vụ.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={styles.panel} aria-label="Tiến độ lần phân tích">
      <header className={styles.panelHeader}>
        <div><h3>{run.lotCode} · {run.lotName}</h3><p><time dateTime={run.createdAt}>{dateTime.format(new Date(run.createdAt))}</time>{run.parentRunId && ' · Bản sửa'}</p></div>
        <span className={styles.status} data-status={job.status} role="status"><i />{job.cancelRequested ? 'Đang hủy' : job.stage === 'MATCHING' && job.status === 'RUNNING' ? 'Đang đối chiếu' : statuses[job.status]}</span>
      </header>
      <div className={styles.metrics}>
        <div><small>Cặp so sánh</small><strong>{amount.format(run.pairCount)}</strong></div>
        <div><small>Ứng viên catalog</small><strong>{run.candidateCount}</strong></div>
        <div><small>Cặp đã đối chiếu</small><strong>{job.completedPairs}<sup>/{amount.format(run.pairCount)}</sup></strong></div>
      </div>
      <ol className={styles.progress}>
        {stageSteps.map((step, index) => {
          const reached = index < activeStep || canShowMatrix(job.status) || (job.status === 'READY' && index === activeStep)
          return <li key={step.id} data-step={reached ? 'done' : index === activeStep && isActive(run) ? 'current' : 'waiting'}
            aria-current={index === activeStep && isActive(run) ? 'step' : undefined}>
            <i aria-hidden="true">{reached ? '✓' : index + 1}</i><span>{step.label}</span>
          </li>
        })}
      </ol>
      {job.status === 'READY' && <p className={styles.source}>Bộ cặp đã sẵn sàng cho worker đối chiếu.</p>}
      {job.status === 'REVIEW_REQUIRED' && <p className={styles.source}>Đã đối chiếu toàn bộ cặp. Mở ma trận để kiểm tra kết quả sơ bộ và nguồn.</p>}
      {job.status === 'FAILED' && <p className="notice notice-error">
        {job.errorCode === 'INVALID_SNAPSHOT' ? 'Bản chốt đầu vào không hợp lệ. Hãy kiểm tra và tạo lần phân tích mới.' :
          'Worker chưa thể chuẩn bị xong sau các lượt thử. Bạn có thể tạo lần phân tích mới.'}
      </p>}
      {job.status === 'CANCELLED' && <p className={styles.source}>Tác vụ đã dừng. Bạn vẫn có thể xem bản chốt đầu vào.</p>}
      {run.canCancel && confirming && <div className={styles.source}>
        <p>Hủy tác vụ đối chiếu cho lần phân tích này?</p>
        <div className={styles.inlineActions}>
          <button type="button" className="button button-secondary" disabled={busy} onClick={() => setConfirming(false)}>Tiếp tục chạy</button>
          <button type="button" className="button button-primary" disabled={busy} onClick={() => void cancel()}>
            {busy ? <span className={styles.spinner} role="status" aria-label="Đang hủy" /> : 'Xác nhận hủy'}
          </button>
        </div>
      </div>}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <footer className={styles.actions}>
        <button type="button" className="button button-secondary" aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen(open => !open)}>{detailsOpen ? 'Ẩn bản chốt' : 'Xem bản chốt'}</button>
        {canShowMatrix(job.status) && <button type="button" className="button button-primary" onClick={onOpenMatrix}>Mở ma trận</button>}
        {run.canCancel && !confirming && <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>Hủy tác vụ</button>}
      </footer>
      {detailsOpen && (details ? <div className={styles.snapshot}>
        <p><strong>{details.documentTitle}</strong> · {details.versionLabel} · {details.documentCount} tài liệu nguồn</p>
        <ul className={styles.pairList}>
          {details.items.map(item => <li key={item.itemId}><span><strong>{item.itemNo} · {item.itemName}</strong>
            <small>{item.requirementCount} yêu cầu × {item.candidateCount} ứng viên</small>
            {item.candidateVersions.map(version => <small key={version.id}>
              {version.productName} · {version.sku} · {version.versionLabel}
            </small>)}</span><b>{amount.format(item.pairCount)} cặp</b></li>)}
        </ul>
      </div> : detailsError ? <p className="notice notice-error" role="alert">{detailsError}{' '}
        <button type="button" className="button button-secondary" onClick={() => { setDetailsError(''); setAttempt(value => value + 1) }}>Thử lại</button>
      </p> : <div className={styles.skeleton} role="status" aria-label="Đang tải bản chốt"><i /><i /></div>)}
    </section>
  )
}
