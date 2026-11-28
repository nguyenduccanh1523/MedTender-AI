'use client'

import { useState } from 'react'
import { decideReview, submitReview, type RunScope, type ReviewState } from './api'
import styles from './review.module.css'

const eventLabels = { SUBMITTED: 'Đã gửi thẩm định', OVERRIDDEN: 'Hiệu chỉnh kết quả',
  APPROVED: 'Đã phê duyệt', CHANGES_REQUESTED: 'Yêu cầu chỉnh sửa' } as const

export function ReviewPanel({ scope, state, status, onChange, onCreateRevision }: {
  scope: RunScope
  state: ReviewState
  status: string
  onChange: (state: ReviewState) => void
  onCreateRevision?: () => void
}) {
  const [action, setAction] = useState<'APPROVE' | 'REQUEST_CHANGES' | 'SUBMIT'>()
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function pick(next?: typeof action) {
    setAction(next)
    setReason('')
    setError('')
  }

  async function commit() {
    if (!action) return
    setBusy(true)
    setError('')
    try {
      const reasonText = reason.trim() || undefined
      const fresh = action === 'SUBMIT' ? await submitReview(scope, reasonText) :
        await decideReview(scope, { decision: action, reviewRevision: state.reviewRevision, reason: reasonText })
      onChange(fresh)
      pick()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể lưu thẩm định.')
    } finally {
      setBusy(false)
    }
  }

  const canSubmit = status === 'REVIEW_REQUIRED' && state.canSubmit
  const canDecide = status === 'REVIEW_REQUIRED' && state.canDecide
  const outcome = state.events.find(event => event.action === 'APPROVED' || event.action === 'CHANGES_REQUESTED')
  return <section className={styles.sheet} aria-label="Thẩm định độc lập">
    <header className={styles.header}>
      <div><h3>Thẩm định độc lập</h3>
        <p>{outcome ? eventLabels[outcome.action] : state.submitted ? 'Đang chờ quyết định của Reviewer.' : 'Sẵn sàng gửi Reviewer kiểm tra.'}</p>
      </div>
      {state.reviewRevision > 0 && <span className={styles.tag}>Bản thẩm định {state.reviewRevision}</span>}
    </header>
    {state.decisionBlock && <p className={styles.notice}>{state.decisionBlock}</p>}
    {state.events.length > 0 && <ol className={styles.timeline}>
      {state.events.map(event => <li key={event.revision}>
        <span><strong>{eventLabels[event.action]}</strong><small>{event.actorName} · {event.actorRole}</small>
          {event.reason && <span>{event.reason}</span>}</span>
        <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString('vi-VN')}</time>
      </li>)}
    </ol>}
    {action ? <form className={styles.form} onSubmit={event => { event.preventDefault(); void commit() }}>
      <label>{action === 'REQUEST_CHANGES' ? 'Lý do yêu cầu chỉnh sửa' : 'Ghi chú (không bắt buộc)'}
        <textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={2000}
          required={action === 'REQUEST_CHANGES'} rows={3} />
      </label>
      <div className={styles.actions}>
        <button type="button" className="button button-secondary" onClick={() => pick()} disabled={busy}>Quay lại</button>
        <button type="submit" className="button button-primary"
          disabled={busy || (action === 'REQUEST_CHANGES' && reason.trim().length < 5)}>
          {busy ? <span className={styles.spinner} role="status" aria-label="Đang lưu" /> : 'Xác nhận'}
        </button>
      </div>
    </form> : <div className={styles.actions}>
      {canSubmit && <button type="button" className="button button-primary" onClick={() => pick('SUBMIT')}>Gửi thẩm định</button>}
      {canDecide && <button type="button" className="button button-secondary" onClick={() => pick('REQUEST_CHANGES')}>Yêu cầu chỉnh sửa</button>}
      {canDecide && <button type="button" className="button button-primary" onClick={() => pick('APPROVE')}>Phê duyệt</button>}
      {status === 'CHANGES_REQUESTED' && onCreateRevision &&
        <button className="button button-primary" type="button" onClick={onCreateRevision}>Tạo bản sửa</button>}
    </div>}
    {error && <p className="notice notice-error" role="alert">{error}</p>}
  </section>
}
