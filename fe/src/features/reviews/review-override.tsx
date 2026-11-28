'use client'

import { useState } from 'react'
import type { MatchRow, MatchStatus } from '../analysis/api'
import { recordOverride, type ReviewState, type RunScope } from './api'
import styles from './review.module.css'

export function ReviewOverrideForm({ row, scope, labels, onChange }: {
  row: MatchRow
  scope: RunScope
  labels: Record<MatchStatus, string>
  onChange: (state: ReviewState) => void
}) {
  const sources = [...row.productEvidence.map(source => ({ ...source, kind: 'PRODUCT' as const })),
    ...row.requirementEvidence.map(source => ({ ...source, kind: 'REQUIREMENT' as const }))]
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<MatchStatus>('NEEDS_REVIEW')
  const [sourceIndex, setSourceIndex] = useState(-1)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const requiresProduct = status === 'PASS' || status === 'FAIL'
  const selected = sources[sourceIndex]
  if (!sources.length) return null

  async function save() {
    if (!selected) return
    setBusy(true)
    setError('')
    try {
      onChange(await recordOverride(scope, { position: row.position, status, reason: reason.trim(),
        evidence: { kind: selected.kind, versionId: selected.versionId, ordinal: selected.ordinal } }))
      setOpen(false)
      setReason('')
      setSourceIndex(-1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được hiệu chỉnh.')
    } finally {
      setBusy(false)
    }
  }

  if (!open) return <button className="button button-secondary" type="button" onClick={() => setOpen(true)}>Hiệu chỉnh kết quả</button>
  return <form className={styles.form} onSubmit={event => { event.preventDefault(); void save() }}>
    <label>Kết quả hiệu chỉnh
      <select value={status} onChange={event => { setStatus(event.target.value as MatchStatus); setSourceIndex(-1) }}>
        {(Object.keys(labels) as MatchStatus[]).map(key => <option key={key} value={key}
          disabled={(key === 'PASS' || key === 'FAIL') && (!row.productEvidence.length || !row.requirementEvidence.length)}>
          {labels[key]}
        </option>)}
      </select>
    </label>
    <label>Bằng chứng đã xác minh
      <select value={sourceIndex} onChange={event => setSourceIndex(Number(event.target.value))} required>
        <option value={-1}>Chọn nguồn</option>
        {sources.map((source, index) => <option key={index} value={index} disabled={requiresProduct && source.kind !== 'PRODUCT'}>
          {source.title} · {source.versionLabel}
        </option>)}
      </select>
    </label>
    <label>Lý do<textarea value={reason} onChange={event => setReason(event.target.value)} rows={3} minLength={5} maxLength={2000} required /></label>
    <div className={styles.actions}>
      <button type="button" className="button button-secondary" onClick={() => setOpen(false)} disabled={busy}>Đóng</button>
      <button type="submit" className="button button-primary" disabled={busy || !selected || reason.trim().length < 5}>
        {busy ? <span className={styles.spinner} role="status" aria-label="Đang lưu" /> : 'Lưu'}
      </button>
    </div>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
  </form>
}
