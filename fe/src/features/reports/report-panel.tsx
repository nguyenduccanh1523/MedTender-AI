'use client'

import { useEffect, useState } from 'react'
import type { RunScope } from '../reviews/api'
import styles from '../reviews/review.module.css'
import { createReport, listReports, type ExportInput, type ReportState } from './api'

const labels = { QUEUED: 'Đang xếp hàng', RUNNING: 'Đang tạo tệp', READY: 'Sẵn sàng tải', FAILED: 'Tạo tệp thất bại' }

export function ReportPanel({ scope, reviewRevision, approved }: { scope: RunScope; reviewRevision: number; approved: boolean }) {
  const { slug, tenderId, runId } = scope
  const [state, setState] = useState<ReportState>()
  const [error, setError] = useState('')
  const [kind, setKind] = useState<ExportInput['kind']>('DRAFT')
  const [format, setFormat] = useState<ExportInput['format']>('PDF')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function fetchState() {
      try {
        const result = await listReports({ slug, tenderId, runId }, controller.signal)
        if (controller.signal.aborted) return
        setState(result)
        setError('')
        if (result.exports.some(row => row.status === 'QUEUED' || row.status === 'RUNNING')) {
          timer = setTimeout(() => void fetchState(), 2200)
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được báo cáo.')
      }
    }
    void fetchState()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [slug, tenderId, runId, reload, reviewRevision, approved])

  async function request(input: ExportInput) {
    setBusy(true)
    setError('')
    try {
      const row = await createReport(scope, input)
      setState(old => old && ({ ...old, exports: [row, ...old.exports.filter(report => report.id !== row.id)] }))
      setReload(value => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể tạo báo cáo.')
    } finally {
      setBusy(false)
    }
  }

  if (state && !state.canDraft && !state.canApproved && !state.exports.length) return null
  return <section className={styles.sheet} aria-label="Báo cáo xuất">
    <header className={styles.header}><div><h3>Báo cáo đối chiếu</h3>
      <p>{state?.canApproved ? 'Chọn bản đã thẩm định hoặc bản nháp theo mục đích sử dụng.' : 'Bản nháp có dấu nhận diện DRAFT.'}</p></div>
    </header>
    {error && <p className="notice notice-error" role="alert">{error}{' '}
      <button type="button" className="button button-secondary" onClick={() => setReload(value => value + 1)}>Làm mới</button></p>}
    {!state && !error && <div className={styles.skeleton} role="status" aria-label="Đang tải danh sách báo cáo"><i /><i /></div>}
    {state?.canDraft && <form className={styles.form} onSubmit={event => {
      event.preventDefault(); void request({ format, kind: approved && state.canApproved ? kind : 'DRAFT' })
    }}>
      <label>Loại báo cáo
        <select value={approved && state.canApproved ? kind : 'DRAFT'} onChange={event => setKind(event.target.value as ExportInput['kind'])}>
          <option value="DRAFT">Bản nháp</option>
          {approved && state.canApproved && <option value="APPROVED">Bản đã phê duyệt</option>}
        </select>
      </label>
      <label>Định dạng<select value={format} onChange={event => setFormat(event.target.value as ExportInput['format'])}>
        <option value="PDF">PDF · Bản đọc</option><option value="XLSX">Excel · Ma trận đầy đủ</option>
      </select></label>
      <div className={styles.actions}>
        <button type="submit" className="button button-primary" disabled={busy}>
          {busy ? <span className={styles.spinner} role="status" aria-label="Đang gửi yêu cầu" /> : 'Tạo báo cáo'}
        </button>
      </div>
    </form>}
    {!!state?.exports.length && <ul className={styles.queue}>
      {state.exports.map(row => <li key={row.id}>
        <div><strong>{row.format} · {row.kind === 'APPROVED' ? 'Đã phê duyệt' : 'Bản nháp'}</strong>
          <p>{labels[row.status]} · Bản thẩm định {row.reviewRevision}</p>
          <small>{new Date(row.createdAt).toLocaleString('vi-VN')}</small></div>
        {row.downloadUrl && <a className="button button-secondary" href={row.downloadUrl}>Tải {row.format}</a>}
        {row.status === 'FAILED' && state.canDraft && row.reviewRevision === reviewRevision &&
          (row.kind === 'DRAFT' || state.canApproved) &&
          <button type="button" className="button button-secondary" disabled={busy}
            onClick={() => void request({ kind: row.kind, format: row.format })}>Thử lại</button>}
      </li>)}
    </ul>}
  </section>
}
