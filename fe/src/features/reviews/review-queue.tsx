'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useWorkspaceRole } from '../organizations/workspace-permissions'
import { getReviewQueue, type ReviewQueueEntry } from './api'
import styles from './review.module.css'

export function ReviewQueue({ slug }: { slug: string }) {
  const role = useWorkspaceRole()
  const [entries, setEntries] = useState<ReviewQueueEntry[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (role !== 'REVIEWER') return
    let alive = true
    void getReviewQueue(slug).then(rows => { if (alive) setEntries(rows) })
      .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : 'Không tải được hàng thẩm định.') })
    return () => { alive = false }
  }, [slug, role, attempt])

  if (role !== 'REVIEWER') return <section className={styles.sheet}><p>Hàng chờ dành cho Reviewer của tổ chức.</p></section>
  return <section className={styles.sheet} aria-label="Hàng chờ thẩm định">
    <header className={styles.header}><div><h3>Hồ sơ đã gửi</h3>
      <p>Mở ma trận để kiểm tra phép so sánh và tài liệu nguồn trước khi quyết định.</p></div>
      {entries && <span className={styles.tag}>{entries.length} hồ sơ</span>}
    </header>
    {error && <p className="notice notice-error" role="alert">{error}{' '}
      <button className="button button-secondary" type="button" onClick={() => {
        setError(''); setAttempt(value => value + 1)
      }}>Thử lại</button></p>}
    {!error && !entries && <div className={styles.skeleton} role="status" aria-label="Đang tải hàng thẩm định"><i /><i /></div>}
    {entries?.length === 0 && <p className={styles.notice}>Chưa có lần phân tích gửi thẩm định.</p>}
    {entries && entries.length > 0 && <ul className={styles.queue}>
      {entries.map(row => <li key={row.runId}>
        <div><strong>{row.tenderTitle}</strong><p>{row.lotName} · {row.pairCount} cặp</p>
          <small>{row.submittedBy} · {new Date(row.submittedAt).toLocaleString('vi-VN')}</small></div>
        <Link className="button button-secondary" href={`/${encodeURIComponent(slug)}/tenders/${row.tenderId}?run=${row.runId}`}>
          Mở bản thẩm định
        </Link>
      </li>)}
    </ul>}
  </section>
}
