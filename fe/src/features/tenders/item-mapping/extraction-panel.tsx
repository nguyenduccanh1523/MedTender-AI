'use client'

import { useEffect, useId, useState, type FormEvent } from 'react'
import { getDocumentSources, type DocumentDetail } from '../../documents/api'
import { EvidenceViewer } from '../../evidence-viewer/evidence-viewer'
import { LoadingSkeleton } from '../../../components/ui/loading-skeleton'
import type { TenderLot } from '../api'
import {
  createExtraction, getExtraction, listExtractions, previewMapping,
  type ColumnMapping, type ExtractionInput, type Preview, type Requirement, type RunDetail, type RunSummary,
} from './api'
import { ChecklistRow } from './checklist-row'
import { MappingPreview } from './mapping-preview'
import styles from './extraction.module.css'

const initialColumns: ColumnMapping = { unitIndex: 0, firstRow: 2, itemNo: 'A', name: 'B', quantity: 'C', unit: 'D', requirement: 'E' }
const columns = { itemNo: 'STT', name: 'Tên hàng hóa', quantity: 'Số lượng', unit: 'Đơn vị', requirement: 'Yêu cầu' } as const
const statusLabels = { QUEUED: 'Chờ xử lý', RUNNING: 'Đang trích xuất', COMPLETED: 'Đã trích xuất', FAILED: 'Lỗi xử lý' }
const runTones = { QUEUED: 'pending', RUNNING: 'pending', COMPLETED: 'ready', FAILED: 'error' } as const
const filters = { all: 'Tất cả', review: 'Cần kiểm tra', revised: 'Đã hiệu chỉnh' } as const

const timestamp = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' })

type Props = {
  slug: string
  tenderId: string
  lots: TenderLot[]
  documents: DocumentDetail[] | null
  canWrite: boolean
  onRefresh: () => void
  onImport: () => void
}

export function ExtractionPanel({ lots, ...props }: Props) {
  const [lotId, setLotId] = useState(lots[0]?.id ?? '')
  const lot = lots.find(row => row.id === lotId) ?? lots[0]
  return <section className={styles.panel} aria-label="Trích xuất yêu cầu">
    <header className={styles.sectionHeader}>
      <div className={styles.sectionTitle}>
        <h2>Yêu cầu kỹ thuật</h2>
        <p>Trích xuất, kiểm tra nguồn và hiệu chỉnh checklist của từng lot.</p>
      </div>
      {lot && <label className={styles.lotPicker}>Lot đang xem
        <select value={lot.id} onChange={event => setLotId(event.target.value)}>
          {lots.map(option => <option key={option.id} value={option.id}>{option.code} · {option.name}</option>)}
        </select>
      </label>}
    </header>
    {lot ? <LotExtraction key={lot.id} lot={lot} {...props} /> : <div className={styles.surface}>
      <EmptyState title="Hồ sơ chưa có lot" description="Thêm lot trong tab Lot & dòng hàng hóa để gán yêu cầu." />
    </div>}
  </section>
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return <div className={styles.empty}>
    <span className={styles.emptyIcon} aria-hidden="true"><i /><i /><i /></span>
    <strong>{title}</strong>
    <p>{description}</p>
  </div>
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : 'Không thực hiện được thao tác.'
}

function LotExtraction({ slug, tenderId, lot, documents, canWrite, onRefresh, onImport }: Omit<Props, 'lots'> & { lot: TenderLot }) {
  const eligible = (documents ?? []).flatMap(doc => doc.versions
    .filter(version => version.status === 'READY' && version.parseStatus === 'READY')
    .map(version => ({ doc, version })))
  const [chosenVersion, setChosenVersion] = useState('')
  const selected = eligible.find(entry => entry.version.id === chosenVersion) ?? eligible[0]
  const versionId = selected?.version.id ?? ''
  const documentId = selected?.doc.id ?? ''
  const spreadsheet = selected?.version.mimeType.includes('spreadsheet') ?? false
  const [mode, setMode] = useState<'DIRECT' | 'MAPPING'>('DIRECT')
  const useMapping = mode === 'MAPPING' && spreadsheet
  const [itemId, setItemId] = useState('')
  const [unitIndex, setUnitIndex] = useState('')
  const [mapping, setMapping] = useState(initialColumns)
  const [units, setUnits] = useState<string[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [runId, setRunId] = useState('')
  const [run, setRun] = useState<RunDetail>()
  const [linked, setLinked] = useState<Requirement['sources'][number]>()
  const [busy, setBusy] = useState(false)
  const [loadingList, setLoadingList] = useState(true)
  const [formError, setFormError] = useState('')
  const [readError, setReadError] = useState('')
  const [sourceError, setSourceError] = useState('')
  const [reload, setReload] = useState(0)
  const [filter, setFilter] = useState<keyof typeof filters>('all')
  const sourceFormId = useId()

  useEffect(() => {
    if (!canWrite || !versionId || !documentId) return
    const controller = new AbortController()
    getDocumentSources(slug, documentId, versionId, { unit: 0, signal: controller.signal })
      .then(sources => { if (!controller.signal.aborted) setUnits(sources.units.map(unit => unit.label)) })
      .catch(cause => { if (!controller.signal.aborted) setSourceError(message(cause)) })
    return () => controller.abort()
  }, [canWrite, slug, documentId, versionId, reload])

  useEffect(() => {
    const controller = new AbortController()
    listExtractions(slug, tenderId, lot.id, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return
        setRuns(result)
        setRunId(current => current || result[0]?.id || '')
      })
      .catch(cause => { if (!controller.signal.aborted) setReadError(message(cause)) })
      .finally(() => { if (!controller.signal.aborted) setLoadingList(false) })
    return () => controller.abort()
  }, [slug, tenderId, lot.id, reload])

  useEffect(() => {
    if (!runId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      try {
        const result = await getExtraction(slug, tenderId, runId, 0, controller.signal)
        if (controller.signal.aborted) return
        setRun(result)
        setRuns(current => [result, ...current.filter(row => row.id !== result.id)])
        setReadError('')
        if (result.status === 'QUEUED' || result.status === 'RUNNING') timer = setTimeout(poll, 3000)
      } catch (cause) {
        if (!controller.signal.aborted) setReadError(message(cause))
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [slug, tenderId, runId, reload])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!versionId || busy) return
    setBusy(true)
    setFormError('')
    const input: ExtractionInput = useMapping ?
      { lotId: lot.id, versionId, mapping, previewHash: preview?.previewHash } :
      { lotId: lot.id, versionId, itemId: itemId || null, unitIndex: unitIndex === '' ? undefined : Number(unitIndex) }
    try {
      if (useMapping && !preview) {
        setPreview(await previewMapping(slug, tenderId, input))
        return
      }
      const result = await createExtraction(slug, tenderId, input)
      if (result.id !== runId) setRun(undefined)
      setFilter('all')
      setRuns(current => [result, ...current.filter(row => row.id !== result.id)])
      setRunId(result.id)
      setReload(value => value + 1)
      if (useMapping) { onImport(); setPreview(null) }
    } catch (cause) { setFormError(message(cause)) }
    finally { setBusy(false) }
  }

  async function more() {
    if (!run || run.nextAfter === null || busy) return
    setBusy(true)
    try {
      const page = await getExtraction(slug, tenderId, run.id, run.nextAfter)
      setRun(current => current?.id === page.id ?
        { ...page, requirements: [...current.requirements, ...page.requirements] } : current)
    } catch (cause) { setReadError(message(cause)) }
    finally { setBusy(false) }
  }

  const linkedDocument = linked && documents?.find(doc => doc.versions.some(version => version.id === linked.versionId))
  const active = run?.id === runId ? run : undefined

  const visibleRequirements = active?.requirements.filter(requirement =>
    filter === 'all' || (filter === 'review' ? requirement.current.flags.includes('NEEDS_REVIEW') : requirement.revision > 0),
  ) ?? []
  const fileFormat = spreadsheet ? 'XLSX' : selected?.version.mimeType === 'application/pdf' ? 'PDF' : 'DOCX'
  const submitLabel = busy ? 'Đang gửi…' : useMapping ? 'Xem trước ánh xạ' : 'Trích xuất yêu cầu'
  const confirmingMapping = Boolean(useMapping && preview)

  function selectVersion(next: string) {
    setChosenVersion(next)
    setUnits([])
    setUnitIndex('')
    setPreview(null)
    setMapping(initialColumns)
    setMode('DIRECT')
    setFormError('')
    setSourceError('')
  }

  return <div className={styles.layout} data-writable={canWrite}>
    {canWrite && <section className={styles.surface} aria-label="Thiết lập trích xuất">
      <header className={styles.cardHeader}>
        <div><h3>Nguồn trích xuất</h3><p>Chọn tài liệu và nơi áp dụng yêu cầu.</p></div>
        <button className={styles.quietButton} type="button" onClick={onRefresh}>Làm mới tài liệu</button>
      </header>
      {documents === null ? <div className={styles.skeleton}><LoadingSkeleton /></div> : !selected ?
        <EmptyState title="Chưa có tài liệu sẵn sàng"
          description="Vào tab Tài liệu & E-HSMT để tải tệp. Quay lại khi tệp có trạng thái Đã đọc nội dung." /> :
        <form id={sourceFormId} className={styles.form} onSubmit={submit}>
          <div className={styles.sourceSummary}>
            <span className={styles.fileTile}>{fileFormat}</span>
            <div><strong title={selected.doc.title}>{selected.doc.title.replaceAll('_', ' ')}</strong>
              <small>{selected.version.versionLabel} · Đã đọc nội dung</small></div>
          </div>
          <label>Phiên bản tài liệu
            <select value={versionId} disabled={busy} onChange={event => selectVersion(event.target.value)}>
              {eligible.map(({ doc, version }) => <option value={version.id} key={version.id}>{doc.title} · {version.versionLabel}</option>)}
            </select>
          </label>
          {spreadsheet && <label>Cách gán yêu cầu
            <select value={mode} disabled={busy} onChange={event => {
              setMode(event.target.value as typeof mode)
              setPreview(null)
              setFormError('')
            }}>
              <option value="DIRECT">Gán theo lot hoặc dòng có sẵn</option>
              <option value="MAPPING">Nhập dòng theo cột Excel</option>
            </select>
          </label>}
          {useMapping ? <>
            <div className={styles.fields}>
              <label>Sheet<select value={mapping.unitIndex} disabled={busy}
                onChange={event => { setMapping({ ...mapping, unitIndex: Number(event.target.value) }); setPreview(null) }}>
                {units.map((name, i) => <option key={i} value={i}>{name}</option>)}
              </select></label>
              <label>Dòng dữ liệu đầu tiên<input type="number" min={1} max={10000} required disabled={busy}
                value={mapping.firstRow} onChange={event => {
                  setMapping({ ...mapping, firstRow: Number(event.target.value) }); setPreview(null)
                }} /></label>
            </div>
            <fieldset className={styles.mappingFields}>
              <legend>Ánh xạ cột Excel</legend>
              {Object.entries(columns).map(([rawKey, label]) => {
                const field = rawKey as keyof typeof columns
                return <label key={field}><span>{label}</span><input aria-label={`Cột ${label}`} value={mapping[field]}
                  required maxLength={3} pattern="[A-Za-z]{1,3}" disabled={busy} onChange={event => {
                    setMapping({ ...mapping, [field]: event.target.value.toUpperCase() })
                    setPreview(null)
                  }} /></label>
              })}
            </fieldset>
          </> : <>
            <label>Phạm vi<select value={itemId} disabled={busy} onChange={event => setItemId(event.target.value)}>
              <option value="">Áp dụng toàn lot</option>
              {lot.items.map(item => <option key={item.id} value={item.id}>STT {item.itemNo} · {item.name}</option>)}
            </select></label>
            <label>Vị trí nguồn<select value={unitIndex} disabled={busy} onChange={event => setUnitIndex(event.target.value)}>
              <option value="">Toàn bộ tệp</option>
              {units.map((name, i) => <option key={i} value={i}>{name}</option>)}
            </select></label>
          </>}
          {sourceError && <p className={styles.error} role="alert">{sourceError}</p>}
          {formError && !confirmingMapping && <p className={styles.error} role="alert">{formError}</p>}
          {!confirmingMapping && <div className={styles.formFooter}>
            <button className="button button-primary" type="submit" disabled={busy || (useMapping && units.length === 0)}>
              {submitLabel}
            </button>
          </div>}
        </form>}
    </section>}

    {preview && useMapping ? <MappingPreview preview={preview} busy={busy} formId={sourceFormId}
      error={formError} onClose={() => { setPreview(null); setFormError('') }} /> :
      <section className={styles.surface} aria-label="Checklist yêu cầu">
        <header className={styles.cardHeader}>
          <div><h3>Checklist yêu cầu</h3>
            <p>{active ? `${active.documentTitle} · ${active.versionLabel}` : 'Kết quả trích xuất và bằng chứng theo từng yêu cầu.'}</p>
          </div>
          {active && <span className={styles.pill} data-tone={runTones[active.status]} role="status">{statusLabels[active.status]}</span>}
        </header>
        {runs.length > 0 && <div className={styles.runPicker}>
          <label>Lần trích xuất<select value={runId} disabled={busy} onChange={event => {
            setRun(undefined); setReadError(''); setRunId(event.target.value); setFilter('all')
          }}>
            {runs.map(row => <option key={row.id} value={row.id}>
              {row.documentTitle} · {row.versionLabel} · {timestamp.format(new Date(row.createdAt))}
            </option>)}
          </select></label>
        </div>}
        {readError && <div className={styles.readError}>
          <p className={styles.error} role="alert">{readError}</p>
          <button type="button" className={styles.quietButton} onClick={() => { setReadError(''); setLoadingList(true); setReload(value => value + 1) }}>Tải lại</button>
        </div>}
        {loadingList || (runId && !active && !readError) ? <div className={styles.skeleton}><LoadingSkeleton /></div> :
          !runId && !readError && <EmptyState title="Lot này chưa có checklist"
            description={canWrite ? 'Chọn nguồn và bấm Trích xuất yêu cầu. Kết quả sẽ hiện ở đây.' :
              'Checklist sẽ hiện ở đây khi người có quyền trích xuất tài liệu.'} />}
        {active && <>
          {active.status === 'QUEUED' || active.status === 'RUNNING' ?
            <div className={styles.skeleton}><LoadingSkeleton /></div> : null}
          {active.status === 'FAILED' && <p role="alert" className={`${styles.error} ${styles.runError}`}>
            {active.errorCode === 'SOURCE_UNAVAILABLE' ? 'Phiên bản nguồn không còn sẵn sàng.' :
              active.errorCode === 'ITEM_UNAVAILABLE' || active.errorCode === 'SCOPE_CHANGED' ?
                'Dòng hàng hóa đã thay đổi. Kiểm tra lại phạm vi.' : 'Trích xuất thất bại. Kiểm tra dịch vụ xử lý.'}
          </p>}
          {active.flags.includes('NO_REQUIREMENTS') && <EmptyState title="Chưa nhận diện được yêu cầu"
            description="Thử chọn một trang khác, phiên bản khác hoặc kiểm tra lại cột yêu cầu trong Excel." />}
          {active.requirements.length > 0 && <>
            <div className={styles.resultToolbar}>
              <span><strong>{active.total}</strong> yêu cầu</span>
              <div className={styles.filters} role="group" aria-label="Lọc yêu cầu đã tải">
                {(Object.keys(filters) as (keyof typeof filters)[]).map(key =>
                  <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{filters[key]}</button>)}
              </div>
            </div>
            <div className={styles.results}>
              {filter !== 'all' && active.requirements.length < active.total &&
                <p className={styles.inlineNote}>Đang lọc {active.requirements.length}/{active.total} yêu cầu đã tải.</p>}
              {visibleRequirements.length === 0 && <p className={styles.inlineNote} role="status">Không có yêu cầu phù hợp trong phần đã tải.</p>}
              {visibleRequirements.map(requirement => <ChecklistRow key={requirement.id}
                slug={slug} tenderId={tenderId} runId={active.id} requirement={requirement} canWrite={canWrite}
                onSource={setLinked} onCorrect={change => setRun(current => current?.id === active.id ? {
                  ...current, requirements: current.requirements.map(row => row.id === requirement.id ?
                    { ...row, current: change.rule, revision: change.revision } : row),
                } : current)} />)}
            </div>
          </>}
          {active.nextAfter !== null && <div className={styles.pagination}>
            <button type="button" className={styles.quietButton} disabled={busy} onClick={more}>Xem thêm yêu cầu</button>
          </div>}
        </>}
      </section>}
    {linked && linkedDocument && <EvidenceViewer slug={slug} document={linkedDocument}
      initialSource={linked} onClose={() => setLinked(undefined)} />}
    {linked && !linkedDocument && <div className={styles.readError}>
      <p role="status">Phiên bản nguồn chưa có trong danh sách tài liệu của hồ sơ.</p>
      <button type="button" className={styles.quietButton} onClick={() => { onRefresh(); setLinked(undefined) }}>Làm mới tài liệu</button>
    </div>}
  </div>
}
