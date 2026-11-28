'use client'

import Image from 'next/image'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { getDocumentSources, documentPageUrl, type DocumentDetail } from '../documents/api'
import { LoadingSkeleton } from '../../components/ui/loading-skeleton'
import styles from './evidence-viewer.module.css'

type Sources = Awaited<ReturnType<typeof getDocumentSources>>
type Chunk = Sources['chunks'][number]

const zoomLevels = [75, 100, 125, 150, 200]

const warnings: Record<string, string> = {
  LOW_OCR_CONFIDENCE: 'OCR có độ tin cậy thấp. Hãy so sánh nội dung với ảnh gốc.',
  EMPTY_UNIT: 'Có vị trí không đọc được nội dung văn bản.',
  EMPTY_DOCUMENT: 'Không đọc được văn bản từ tài liệu này.',
}

function locatorLabel(locator: Chunk['locator']) {
  switch (locator.kind) {
    case 'pdf': return `Trang ${Number(locator.pageIndex) + 1}`
    case 'docx_paragraph': return `Đoạn ${Number(locator.paragraphIndex) + 1}`
    case 'docx_table':
      return `Bảng ${Number(locator.tableIndex) + 1} · Hàng ${Number(locator.rowIndex) + 1} · Cột ${Number(locator.columnIndex) + 1}`
    case 'xlsx': return `${locator.sheet} · ${locator.range}`
    default: return 'Vị trí nguồn'
  }
}

export function EvidenceViewer({ slug, document, onClose, initialSource }: {
  slug: string; document: DocumentDetail; onClose: () => void
  initialSource?: { versionId: string; unitIndex: number; ordinal: number }
}) {
  const readyVersions = document.versions.filter(version => version.parseStatus === 'READY' && version.status === 'READY')
  const [versionId, setVersionId] = useState(initialSource?.versionId ?? readyVersions[0]?.id ?? '')
  const version = readyVersions.find(option => option.id === versionId)
  const [unit, setUnit] = useState(initialSource?.unitIndex ?? 0)
  const [startOrdinal, setStartOrdinal] = useState(initialSource?.ordinal ?? 0)
  const [sources, setSources] = useState<Sources>()
  const [loadedUnit, setLoadedUnit] = useState<number>()
  const [selected, setSelected] = useState<Chunk>()
  const [error, setError] = useState('')
  const [imageError, setImageError] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [zoomIndex, setZoomIndex] = useState(1)
  const [mobilePanel, setMobilePanel] = useState<'preview' | 'text'>('preview')
  const [retry, setRetry] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const paperScroll = useRef<HTMLDivElement>(null)
  const highlight = useRef<HTMLSpanElement>(null)
  const pdf = version?.mimeType === 'application/pdf'

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  useEffect(() => {
    if (!versionId) return
    const abort = new AbortController()
    getDocumentSources(slug, document.id, versionId, { unit, after: startOrdinal > 0 ? startOrdinal - 1 : undefined, signal: abort.signal })
      .then(result => {
        if (abort.signal.aborted) return
        setSources(result)
        setLoadedUnit(unit)
        setSelected(result.chunks[0])
      })
      .catch((reason: unknown) => {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : 'Không tải được nguồn.')
      })
    return () => abort.abort()
  }, [slug, document.id, versionId, unit, retry, startOrdinal])

  function revealSelection() {
    const viewport = paperScroll.current
    const mark = highlight.current
    if (!viewport?.clientHeight || !mark) return
    const frame = viewport.getBoundingClientRect()
    const area = mark.getBoundingClientRect()
    if (area.top >= frame.top + 12 && area.bottom <= frame.bottom - 12 &&
      area.left >= frame.left + 12 && area.right <= frame.right - 12) return
    viewport.scrollTo({
      top: viewport.scrollTop + (area.top + area.bottom - frame.top - frame.bottom) / 2,
      left: viewport.scrollLeft + (area.left + area.right - frame.left - frame.right) / 2,
      behavior: 'instant',
    })
  }

  useEffect(() => { revealSelection() }, [selected, mobilePanel, zoomIndex])

  function navigate(nextUnit: number, nextVersion = versionId) {
    if (nextVersion === versionId && nextUnit === unit) return
    setSelected(undefined)
    setStartOrdinal(0)
    setLoadedUnit(undefined)
    if (nextVersion !== versionId) setSources(undefined)
    setError('')
    setImageError(false)
    setVersionId(nextVersion)
    setUnit(nextUnit)
  }

  async function loadMore() {
    if (sources?.nextAfter === null || sources?.nextAfter === undefined) return
    setLoadingMore(true)
    try {
      const next = await getDocumentSources(slug, document.id, versionId, { unit, after: sources.nextAfter })
      setSources(current => current === sources ? { ...next, chunks: [...current.chunks, ...next.chunks] } : current)
    } catch {
      setError('Không tải được thêm vị trí.')
    } finally {
      setLoadingMore(false)
    }
  }

  const box = selected?.locator.kind === 'pdf' && Array.isArray(selected.locator.bbox)
    ? selected.locator.bbox as number[] : undefined
  const currentUnit = sources?.units[unit]
  const unitCount = sources?.units.length ?? 0
  const currentChunks = sources?.chunks.filter(chunk => chunk.unitIndex === unit) ?? []
  const busy = Boolean(versionId && loadedUnit !== unit && !error)
  const currentWarnings = [...new Set([
    ...(currentUnit?.flags ?? []),
    ...(sources?.flags.includes('EMPTY_DOCUMENT') ? ['EMPTY_DOCUMENT'] : []),
  ])]
  const format = pdf ? 'PDF' : version?.mimeType.includes('spreadsheet') ? 'XLSX' : 'DOCX'

  return (
    <dialog ref={dialog} className={styles.dialog} onClose={onClose} aria-labelledby="evidence-heading">
      <header className={styles.header}>
        <div className={styles.title}>
          <div className={styles.context}>
            <span className={styles.fileType}>{format}</span>
            <h2 id="evidence-heading">Đối chiếu nguồn</h2>
          </div>
          <p>{document.title}</p>
        </div>
        <button type="button" className={styles.close} onClick={() => dialog.current?.close()}>
          <span aria-hidden="true">×</span> Đóng
        </button>
      </header>

      <div className={styles.toolbar}>
        <label className={styles.control}>
          <span>Phiên bản</span>
          <select disabled={loadingMore} value={versionId} onChange={event => navigate(0, event.target.value)}>
            {readyVersions.map(option => <option key={option.id} value={option.id}>{option.versionLabel}</option>)}
          </select>
        </label>
        {unitCount > 0 && <div className={styles.navigation}>
          {pdf && <button type="button" className={styles.iconButton} aria-label="Trang trước"
            disabled={unit === 0 || busy || loadingMore} onClick={() => navigate(unit - 1)}>‹</button>}
          <label className={styles.control}>
            <span>Vị trí</span>
            <select disabled={loadingMore} value={unit} onChange={event => navigate(Number(event.target.value))}>
              {sources?.units.map((option, index) => <option key={index} value={index}>{option.label}</option>)}
            </select>
          </label>
          {pdf && <button type="button" className={styles.iconButton} aria-label="Trang sau"
            disabled={unit >= unitCount - 1 || busy || loadingMore} onClick={() => navigate(unit + 1)}>›</button>}
        </div>}
        {pdf && <div className={styles.zoom} role="group" aria-label="Thu phóng PDF">
          <button type="button" className={styles.iconButton} aria-label="Thu nhỏ"
            disabled={zoomIndex === 0} onClick={() => setZoomIndex(index => index - 1)}>−</button>
          <button type="button" className={styles.zoomValue} aria-label="Đặt lại mức thu phóng"
            onClick={() => setZoomIndex(1)}>{zoomLevels[zoomIndex]}%</button>
          <button type="button" className={styles.iconButton} aria-label="Phóng to"
            disabled={zoomIndex === zoomLevels.length - 1} onClick={() => setZoomIndex(index => index + 1)}>+</button>
        </div>}
      </div>

      {error && <div role="alert" className={styles.error}>
        <p>{error}</p>
        {loadedUnit !== unit && <button type="button" className={styles.close}
          onClick={() => { setError(''); setRetry(attempt => attempt + 1) }}>Thử lại</button>}
      </div>}

      {busy && <div className={styles.loading}><LoadingSkeleton /></div>}

      {sources && loadedUnit === unit && <div className={styles.content}>
        {pdf && currentUnit && <div className={styles.mobileTabs} role="group" aria-label="Cách xem nguồn">
          <button type="button" aria-pressed={mobilePanel === 'preview'} onClick={() => setMobilePanel('preview')}>Trang gốc</button>
          <button type="button" aria-pressed={mobilePanel === 'text'} onClick={() => setMobilePanel('text')}>Đoạn trích</button>
        </div>}
        <div className={pdf && currentUnit ? styles.pdfLayout : styles.structuredLayout} data-panel={mobilePanel}>
          {pdf && currentUnit && <section className={styles.preview} aria-label="Trang gốc PDF">
            <div className={styles.paneHeading}><h3>Trang gốc</h3><span>{unit + 1} / {unitCount}</span></div>
            <div className={styles.paperScroll} ref={paperScroll} tabIndex={0} aria-label="Vùng cuộn trang PDF">
              {imageError ? <div className={styles.empty} role="alert">
                <p>Không mở được ảnh trang PDF.</p>
                <button type="button" className={styles.close} onClick={() => setImageError(false)}>Thử lại</button>
              </div> :
                <div className={styles.paper} style={{ '--page-zoom': zoomLevels[zoomIndex] / 100 } as CSSProperties}>
                  <Image unoptimized width={1200} height={1200} key={`${versionId}:${unit}`}
                    src={documentPageUrl(slug, document.id, versionId, unit)}
                    alt={currentUnit.label} onLoad={revealSelection} onError={() => setImageError(true)} />
                  {box && <span ref={highlight} aria-hidden="true" className={styles.highlight} style={{
                    left: `${box[0] * 100}%`, top: `${box[1] * 100}%`,
                    width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%`,
                  }} />}
                </div>}
            </div>
          </section>}
          <section className={styles.transcript} aria-label="Văn bản tại vị trí nguồn">
            <div className={styles.paneHeading}>
              <h3>{pdf ? 'Đoạn trích' : 'Nội dung theo vị trí'}</h3>
              {currentUnit?.method === 'OCR' && <span className={styles.ocr}>OCR</span>}
            </div>
            <div className={styles.locations} key={`${versionId}:${unit}`}>
              {currentWarnings.map(flag => <p key={flag} className={styles.notice}>{warnings[flag] ?? flag}</p>)}
              {startOrdinal > 0 && <button type="button" className={styles.more} onClick={() => {
                setLoadedUnit(undefined)
                setStartOrdinal(0)
              }}>Xem từ đầu vị trí</button>}
              {currentChunks.length === 0 && currentWarnings.length === 0 &&
                <p className={styles.empty}>Không có văn bản ở vị trí này.</p>}
              {currentChunks.map(chunk =>
                <button type="button" key={chunk.ordinal} className={styles.location}
                  aria-pressed={selected?.ordinal === chunk.ordinal}
                  onClick={() => { setSelected(chunk); if (pdf) setMobilePanel('preview') }}>
                  {!pdf && <strong>{locatorLabel(chunk.locator)}</strong>}
                  <span>{chunk.text}</span>
                </button>
              )}
              {sources.nextAfter !== null && <button type="button" className={styles.more}
                onClick={loadMore} disabled={loadingMore}>{loadingMore ? 'Đang tải…' : 'Xem thêm vị trí'}</button>}
            </div>
          </section>
        </div>
      </div>}
    </dialog>
  )
}
