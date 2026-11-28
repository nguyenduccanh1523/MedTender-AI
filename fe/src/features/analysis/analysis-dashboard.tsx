'use client'

import { useCallback } from 'react'
import { getAnalysisDashboard, type AnalysisDashboard as Dashboard } from './api'
import { useLiveAnalysis } from './use-live-analysis'
import styles from './analysis.module.css'

const hasActive = (data: Dashboard) => data.active > 0
const num = new Intl.NumberFormat('vi-VN')

export function AnalysisDashboard({ slug }: { slug: string }) {
  const load = useCallback(() => getAnalysisDashboard(slug), [slug])
  const { data, error, update } = useLiveAnalysis(slug, load, hasActive)
  return <section className={styles.panel} aria-label="Chỉ số phân tích của tổ chức">
    <header className={styles.panelHeader}><div><h3>Tiến độ phân tích hồ sơ</h3>
      <p>Tổng hợp các lần phân tích trong phạm vi bạn được xem.</p></div>
      {data?.lastActivity && <time dateTime={data.lastActivity}>{new Date(data.lastActivity).toLocaleString('vi-VN')}</time>}
    </header>
    {data && <div className={`${styles.metrics} ${styles.dashboard}`}>
      {[
        ['Hồ sơ thầu', data.tenders], ['Lần phân tích', data.runs], ['Đang xử lý', data.active],
        ['Sẵn sàng đối chiếu', data.ready], ['Có lỗi', data.failed], ['Chờ thẩm định', data.pendingReview],
      ].map(([label, count]) => <div key={label}><small>{label}</small><strong>{num.format(Number(count))}</strong></div>)}
    </div>}
    {error && <p className="notice notice-error" role="alert">{error}{' '}
      <button type="button" className="button button-secondary" onClick={update}>Thử lại</button></p>}
    {!data && !error && <div className={styles.skeleton} role="status" aria-label="Đang tải chỉ số phân tích"><i /><i /><i /></div>}
  </section>
}
