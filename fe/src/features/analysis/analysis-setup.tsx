'use client'

import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../../lib/api/client'
import type { TenderLot } from '../tenders/api'
import { createAnalysis, getAnalysisOptions, previewAnalysis, type AnalysisInput, type AnalysisOptions,
  type AnalysisPreview, type AnalysisRun, type CatalogOption } from './api'
import styles from './analysis.module.css'

const num = new Intl.NumberFormat('vi-VN')
const text = (error: unknown) => error instanceof Error ? error.message : 'Không thể thực hiện yêu cầu.'

type Props = {
  slug: string
  tenderId: string
  lots: TenderLot[]
  revisionOf?: { runId: string; lotId: string }
  onCreated: (run: AnalysisRun) => void
  onClose?: () => void
}

export function AnalysisSetup({ slug, tenderId, lots, revisionOf, onCreated, onClose }: Props) {
  const container = useRef<HTMLElement>(null)
  const [lotId, setLotId] = useState(revisionOf?.lotId ?? lots.find(lot => lot.items.length > 0)?.id ?? '')
  const [checklist, setChecklist] = useState('')
  const [itemId, setItemId] = useState('')
  const [search, setSearch] = useState('')
  const [selection, setSelection] = useState<Record<string, CatalogOption[]>>({})
  const [options, setOptions] = useState<AnalysisOptions>()
  const [optionsLoading, setOptionsLoading] = useState(Boolean(lotId))
  const [optionsError, setOptionsError] = useState('')
  const [optionsRetry, setOptionsRetry] = useState(0)
  const [preview, setPreview] = useState<AnalysisPreview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const optionsCache = useRef(new Map<string, AnalysisOptions>())
  const idempotency = useRef<{ hash: string; key: string }>(null)
  const lot = lots.find(row => row.id === lotId)
  const focusedItem = lot?.items.find(item => item.id === itemId) ?? lot?.items[0]
  const candidates = Object.entries(selection).flatMap(([id, versions]) =>
    versions.map(version => ({ itemId: id, productVersionId: version.id })))
  const input: AnalysisInput = { lotId, extractionRunId: checklist, candidates, ...(revisionOf ? { parentRunId: revisionOf.runId } : {}) }

  useEffect(() => {
    if (!revisionOf) return
    container.current?.focus({ preventScroll: true })
    container.current?.scrollIntoView?.({ block: 'nearest' })
  }, [revisionOf])

  useEffect(() => {
    if (!lotId || preview) return
    const query = search.trim()
    const key = `${lotId}:${query}`
    const cached = optionsCache.current.get(key)
    const controller = new AbortController()
    let current = true
    const pause = setTimeout(() => {
      if (cached) {
        setOptions(cached)
        setOptionsLoading(false)
        return
      }
      void getAnalysisOptions(slug, tenderId, lotId, query, controller.signal).then(result => {
        if (!current) return
        if (optionsCache.current.size >= 25) optionsCache.current.clear()
        optionsCache.current.set(key, result)
        setOptions(result)
      }).catch(cause => {
        if (current) setOptionsError(text(cause))
      }).finally(() => {
        if (current) setOptionsLoading(false)
      })
    }, query ? 250 : 0)
    return () => {
      current = false
      clearTimeout(pause)
      controller.abort()
    }
  }, [slug, tenderId, lotId, search, optionsRetry, preview])

  function selectLot(id: string) {
    setLotId(id)
    setChecklist('')
    setItemId('')
    setSearch('')
    setOptions(undefined)
    setOptionsLoading(Boolean(id))
    setOptionsError('')
    setSelection({})
    setError('')
  }

  function toggle(version: CatalogOption) {
    if (!focusedItem) return
    const existing = selection[focusedItem.id] ?? []
    const alreadySelected = existing.some(row => row.id === version.id)
    if (!alreadySelected && (existing.length >= 10 || candidates.length >= 50)) return
    const next = alreadySelected ? existing.filter(row => row.id !== version.id) : [...existing, version]
    setSelection({ ...selection, [focusedItem.id]: next })
    setError('')
  }

  async function review() {
    setBusy(true)
    setError('')
    try {
      const result = await previewAnalysis(slug, tenderId, input)
      setPreview(result)
    } catch (cause) {
      setError(text(cause))
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (!preview) return
    if (idempotency.current?.hash !== preview.previewHash) {
      idempotency.current = { hash: preview.previewHash, key: crypto.randomUUID() }
    }
    setBusy(true)
    setError('')
    try {
      onCreated(await createAnalysis(slug, tenderId, { ...input, previewHash: preview.previewHash }, idempotency.current.key))
      idempotency.current = null
    } catch (cause) {
      setError(text(cause))
      if (cause instanceof ApiError && cause.status === 409) {
        idempotency.current = null
        optionsCache.current.clear()
        setPreview(undefined)
        setOptionsLoading(true)
        setOptionsRetry(value => value + 1)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section ref={container} tabIndex={revisionOf ? -1 : undefined} className={styles.panel} aria-label="Thiết lập lần phân tích" aria-busy={busy}>
      <header className={styles.panelHeader}>
        <div>
          <h3>{preview ? 'Xác nhận đầu vào' : revisionOf ? 'Tạo bản sửa' : 'Thiết lập lần phân tích'}</h3>
          <p>{preview ? 'Kiểm tra số cặp và tài liệu nguồn sẽ được chốt.' :
            'Chọn checklist đã trích xuất và gán phiên bản catalog cho từng dòng hàng.'}</p>
        </div>
        {onClose && <button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>Đóng</button>}
      </header>

      {preview ? (
        <>
          <div className={styles.metrics}>
            <div><small>Cặp so sánh</small><strong>{num.format(preview.pairCount)}</strong></div>
            <div><small>Ứng viên catalog</small><strong>{preview.candidateCount}</strong></div>
            <div><small>Yêu cầu dùng chung</small><strong>{preview.commonCount}</strong></div>
          </div>
          <p className={styles.source}><strong>Checklist</strong> {preview.documentTitle} · {preview.versionLabel}</p>
          <ul className={styles.pairList}>
            {preview.items.map(item => <li key={item.itemId}>
              <span><strong>{item.itemNo} · {item.itemName}</strong>
                <small>{item.requirementCount} yêu cầu × {item.candidateCount} ứng viên</small>
                {item.candidateVersions.map(version => <small key={version.id}>
                  {version.productName} · {version.sku} · {version.versionLabel}
                </small>)}</span>
              <b>{num.format(item.pairCount)} cặp</b>
            </li>)}
          </ul>
        </>
      ) : (
        <fieldset className={styles.form} disabled={busy}>
          <div className={styles.selectGrid}>
            <label>Lot
              <select value={lotId} disabled={!!revisionOf} onChange={event => selectLot(event.target.value)}>
                <option value="">Chọn lot</option>
                {lots.map(row => <option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}
              </select>
            </label>
            <label>Checklist yêu cầu
              <select value={checklist} onChange={event => setChecklist(event.target.value)} disabled={!options?.checklists.length}>
                <option value="">Chọn checklist</option>
                {options?.checklists.map(row => <option key={row.id} value={row.id}>
                  {row.documentTitle} · {row.versionLabel} ({row.total} yêu cầu)
                </option>)}
              </select>
            </label>
          </div>
          {!lots.length && <p>Thêm lot và dòng hàng tại tab Lot & dòng hàng hóa.</p>}
          {lot && !lot.items.length && <p>Lot này chưa có dòng hàng. Thêm dòng hàng tại tab Lot & dòng hàng hóa.</p>}
          {options && !options.checklists.length && !optionsLoading &&
            <p className={styles.source}>Lot này chưa có checklist hoàn tất. Mở tab Yêu cầu kỹ thuật để tạo checklist.</p>}
          {optionsError && <p role="alert" className="notice notice-error">{optionsError}{' '}
            <button className="button button-secondary" type="button" onClick={() => {
              setOptionsError(''); setOptionsLoading(true); setOptionsRetry(value => value + 1)
            }}>Thử lại</button>
          </p>}

          {focusedItem && (
            <div className={styles.mapper}>
              <div className={styles.items} role="group" aria-label="Dòng hàng trong lot">
                <h4>Dòng hàng</h4>
                {lot?.items.map(item => (
                  <button type="button" key={item.id} aria-pressed={item.id === focusedItem.id} onClick={() => setItemId(item.id)}>
                    <span><small>{item.itemNo}</small><strong>{item.name}</strong></span>
                    <b>{selection[item.id]?.length ?? 0}</b>
                  </button>
                ))}
              </div>
              <div className={styles.versions}>
                <div className={styles.versionHeader}>
                  <div><h4>{focusedItem.name}</h4><p>{selection[focusedItem.id]?.length ?? 0}/10 phiên bản đã chọn</p></div>
                  <input aria-label="Tìm phiên bản catalog" value={search} placeholder="Tìm theo tên, SKU hoặc model"
                    onChange={event => { setSearch(event.target.value); setOptionsLoading(true); setOptionsError('') }} />
                </div>
                {Boolean(selection[focusedItem.id]?.length) && <ul className={styles.selected} aria-label="Phiên bản đã chọn">
                  {selection[focusedItem.id].map(version => (
                    <li key={version.id}><button type="button" onClick={() => toggle(version)}
                      aria-label={`Bỏ chọn ${version.productName} ${version.versionLabel}`}>
                      {version.sku} · {version.versionLabel} <span aria-hidden="true">×</span>
                    </button></li>
                  ))}
                </ul>}
                {optionsLoading ? <div className={styles.skeleton} role="status" aria-label="Đang tải catalog"><i /><i /><i /></div>
                : options?.versions.length ? (
                  <div className={styles.catalogList}>
                    {options.versions.map(version => {
                      const selected = selection[focusedItem.id]?.some(row => row.id === version.id) ?? false
                      return <label key={version.id}>
                        <input type="checkbox" checked={selected} onChange={() => toggle(version)}
                          disabled={!selected && ((selection[focusedItem.id]?.length ?? 0) >= 10 || candidates.length >= 50)} />
                        <span><strong>{version.productName}</strong>
                          <small>{version.sku} · {version.modelCode} · {version.versionLabel}</small></span>
                      </label>
                    })}
                  </div>
                ) : options && <p className={styles.emptyInline}>Không tìm thấy phiên bản đã xuất bản.</p>}
              </div>
            </div>
          )}
        </fieldset>
      )}

      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <footer className={styles.actions}>
        <span>{preview ? `Giới hạn ${num.format(preview.limits.pairs)} cặp mỗi lần phân tích` :
          `${candidates.length}/50 ứng viên · ${Object.values(selection).filter(versions => versions.length).length} dòng hàng`}</span>
        <div>
          {preview && <button type="button" disabled={busy} className="button button-secondary" onClick={() => {
            setPreview(undefined); setError('')
          }}>Chỉnh lựa chọn</button>}
          <button type="button" className="button button-primary"
            disabled={busy || (!preview && (!checklist || !candidates.length))}
            onClick={() => void (preview ? submit() : review())}>
            {busy ? <span className={styles.spinner} role="status" aria-label="Đang xử lý" /> :
              preview ? 'Tạo lần phân tích' : 'Kiểm tra số cặp'}
          </button>
        </div>
      </footer>
    </section>
  )
}
