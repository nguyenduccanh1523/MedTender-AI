import { useEffect, useRef } from 'react'
import type { Preview } from './api'
import styles from './extraction.module.css'

export function MappingPreview({ preview, onClose, busy, formId, error }: {
  preview: Preview
  onClose: () => void
  busy: boolean
  formId: string
  error: string
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])
  const newRows = preview.rows.filter(row => !row.existing).length
  const existingRows = preview.rows.length - newRows

  return <section className={styles.surface} aria-labelledby="mapping-preview-title">
    <header className={styles.cardHeader}>
      <div>
        <h3 id="mapping-preview-title" ref={heading} tabIndex={-1}>Xem trước dữ liệu Excel</h3>
        <p>Kiểm tra STT, số lượng và yêu cầu trước khi xác nhận nhập.</p>
      </div>
      <button type="button" className={styles.quietButton} onClick={onClose} disabled={busy}>Đóng xem trước</button>
    </header>
    <div className={styles.previewBody}>
      <div className={styles.previewSummary}>
        <span className={styles.pill}><strong>{preview.rows.length}</strong> dòng hợp lệ</span>
        {newRows > 0 && <span className={styles.pill} data-tone="ready"><strong>{newRows}</strong> dòng thêm mới</span>}
        {existingRows > 0 && <span className={styles.pill}><strong>{existingRows}</strong> dòng đã có</span>}
      </div>
      <div className={styles.table}>
        <table aria-label="Dữ liệu Excel trước khi nhập">
          <thead><tr><th scope="col">STT / Dòng Excel</th><th scope="col">Hàng hóa</th>
            <th scope="col">Số lượng</th><th scope="col">Yêu cầu</th><th scope="col">Thao tác</th></tr></thead>
          <tbody>{preview.rows.map(row => <tr key={row.row}>
            <td data-label="STT / Dòng Excel"><strong>{row.itemNo}</strong><small>Dòng {row.row}</small></td>
            <td data-label="Hàng hóa">{row.name}</td>
            <td data-label="Số lượng">{row.quantity} {row.unit}</td>
            <td data-label="Yêu cầu">{row.requirement || '—'}</td>
            <td data-label="Thao tác"><span className={styles.pill} data-tone={row.existing ? 'neutral' : 'ready'}>
              {row.existing ? 'Dùng dòng có sẵn' : 'Thêm dòng'}
            </span></td>
          </tr>)}</tbody>
        </table>
      </div>
    </div>
    <footer className={styles.previewFooter}>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button form={formId} type="submit" className="button button-primary" disabled={busy}>
        {busy ? 'Đang gửi…' : 'Xác nhận nhập và trích xuất'}
      </button>
    </footer>
  </section>
}
