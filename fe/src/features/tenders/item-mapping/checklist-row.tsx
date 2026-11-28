import { useState, type FormEvent } from 'react'
import { listCorrections, saveCorrection, type Correction, type Requirement, type Rule } from './api'
import styles from './extraction.module.css'

const operatorLabels = { GTE: '≥', LTE: '≤', GT: '>', LT: '<', EQ: '=', RANGE: 'Khoảng', IN: 'Thuộc tập', CONTAINS: 'Có mục', TEXT: 'Văn bản' }
const blankCondition: Rule['conditions'][number] = {
  attribute: '', operator: 'TEXT', expected: '', unit: '', qualifiers: '',
}

function RuleView({ rule }: { rule: Rule }) {
  return <ul className={styles.clauses} aria-label="Điều kiện">
    {rule.conditions.map((condition, index) => <li key={index}>
      {index > 0 && <span className={styles.connector}>{rule.logic === 'AND' ? 'Và' : 'Hoặc'}</span>}
      <div className={styles.clause}>
        <div>
          <strong>{condition.attribute}</strong>
          {condition.qualifiers && <small>{condition.qualifiers}</small>}
        </div>
        <span className={condition.operator === 'TEXT' ? styles.textValue : styles.numericValue}>
          {condition.operator !== 'TEXT' && condition.operator !== 'RANGE' && operatorLabels[condition.operator]}{' '}
          {condition.operator === 'RANGE' ? condition.expected.replace('..', ' – ') : condition.expected}{' '}
          {condition.unit}
        </span>
      </div>
    </li>)}
  </ul>
}

function sourceLabel(source: Requirement['sources'][number]) {
  const locator = source.locator
  if (locator.kind === 'pdf') return `Trang ${Number(locator.pageIndex) + 1}`
  if (locator.kind === 'xlsx') return `${locator.sheet} · ${locator.range}`
  if (locator.kind === 'docx_paragraph') return `Đoạn ${Number(locator.paragraphIndex) + 1}`
  if (locator.kind === 'docx_table') return `Bảng ${Number(locator.tableIndex) + 1} · Hàng ${Number(locator.rowIndex) + 1}`
  return ''
}

export function ChecklistRow({ slug, tenderId, runId, requirement, canWrite, onSource, onCorrect }: {
  slug: string; tenderId: string; runId: string; requirement: Requirement; canWrite: boolean
  onSource: (source: Requirement['sources'][number]) => void
  onCorrect: (change: Correction) => void
}) {
  const [draft, setDraft] = useState<Rule | null>(null)
  const [history, setHistory] = useState<Correction[] | null>(null)
  const [draftRevision, setDraftRevision] = useState(0)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!draft || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await saveCorrection(slug, tenderId, runId, requirement.id, {
        reason, baseRevision: draftRevision,
        rule: { ...draft, flags: draft.logic === 'REVIEW' || draft.mandatory === null ? ['NEEDS_REVIEW'] : [] },
      })
      onCorrect(result)
      setHistory(null)
      setDraft(null)
      setReason('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được thay đổi.')
    } finally {
      setBusy(false)
    }
  }

  async function showHistory() {
    if (history) { setHistory(null); return }
    setBusy(true)
    setError('')
    try { setHistory(await listCorrections(slug, tenderId, runId, requirement.id)) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không tải được lịch sử.') }
    finally { setBusy(false) }
  }

  return <article className={styles.requirement}>
    <header className={styles.requirementHeader}>
      <div className={styles.requirementTitle}>
        <span className={styles.meta}>Yêu cầu {String(requirement.requirementNo).padStart(2, '0')}</span>
        <h4>{requirement.scope === 'LOT_GLOBAL' ? 'Áp dụng toàn lot' : `STT ${requirement.itemNo} · ${requirement.itemName}`}</h4>
      </div>
      <div className={styles.badges}>
        {requirement.current.flags.includes('NEEDS_REVIEW') &&
          <span className={styles.pill} data-tone="pending">Cần kiểm tra</span>}
        <span className={styles.pill}>{requirement.current.mandatory === true ? 'Bắt buộc' :
          requirement.current.mandatory === false ? 'Tùy chọn' : 'Chưa rõ mức bắt buộc'}</span>
        {requirement.revision > 0 && <span className={styles.pill} data-tone="ready">Bản sửa {requirement.revision}</span>}
      </div>
    </header>
    <RuleView rule={requirement.current} />
    <details className={styles.rawSource} open={draft ? true : undefined}>
      <summary>Câu gốc{requirement.revision > 0 ? ' và bản trích xuất đầu tiên' : ''}</summary>
      <blockquote>{requirement.rawText}</blockquote>
      {requirement.revision > 0 && <RuleView rule={requirement.original} />}
    </details>
    <div className={styles.requirementActions}>
      <div className={styles.sources}>
        {requirement.sources.map((source, index) => <button key={`${source.versionId}:${source.ordinal}`}
          type="button" className={styles.sourceButton} onClick={() => onSource(source)}>
          <span>Mở nguồn{requirement.sources.length > 1 ? ` ${index + 1}` : ''}</span>
          {sourceLabel(source) && <small>{sourceLabel(source)}</small>}
        </button>)}
      </div>
      <div className={styles.actions}>
        {requirement.revision > 0 && <button type="button" className={styles.quietButton} disabled={busy}
          onClick={showHistory}>{history ? 'Ẩn lịch sử' : 'Lịch sử sửa'}</button>}
        {canWrite && <button type="button" className={styles.quietButton} disabled={busy} aria-expanded={Boolean(draft)}
          onClick={() => {
            setDraft(draft ? null : structuredClone(requirement.current))
            setDraftRevision(requirement.revision)
            setError('')
          }}>{draft ? 'Hủy sửa' : 'Hiệu chỉnh'}</button>}
      </div>
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {history && <ol className={styles.history}>{history.map(change =>
      <li key={change.revision}><strong>Bản sửa {change.revision}</strong> · {change.reason}
        <small>{new Date(change.createdAt).toLocaleString('vi-VN')}</small><RuleView rule={change.rule} /></li>)}</ol>}
    {draft && <form className={styles.edit} onSubmit={submit}>
      <h5>Hiệu chỉnh yêu cầu</h5>
      <div className={styles.fields}>
        <label>Kiểu kết hợp
          <select value={draft.logic} onChange={event => {
            const logic = event.target.value as Rule['logic']
            const conditions = logic === 'SINGLE' || logic === 'REVIEW' ? draft.conditions.slice(0, 1) :
              draft.conditions.length === 1 ? [...draft.conditions, blankCondition] : draft.conditions
            setDraft({ ...draft, logic, conditions })
          }}>
            <option value="SINGLE">Một điều kiện</option><option value="AND">Tất cả (AND)</option>
            <option value="OR">Một trong các điều kiện (OR)</option><option value="REVIEW">Cần kiểm tra</option>
          </select>
        </label>
        <label>Mức bắt buộc
          <select value={String(draft.mandatory)} onChange={event => setDraft({
            ...draft, mandatory: event.target.value === 'null' ? null : event.target.value === 'true',
          })}>
            <option value="null">Chưa rõ</option><option value="true">Bắt buộc</option><option value="false">Tùy chọn</option>
          </select>
        </label>
      </div>
      {draft.conditions.map((condition, index) => {
        function change(field: keyof typeof condition, value: string) {
          if (!draft) return
          setDraft({ ...draft, conditions: draft.conditions.map((row, i) => i === index ? { ...row, [field]: value } : row) })
        }
        return <fieldset className={styles.condition} key={index}>
          <legend>Điều kiện {index + 1}</legend>
          <div className={styles.fields}>
            <label>Thông số<input required maxLength={180} value={condition.attribute} onChange={e => change('attribute', e.target.value)} /></label>
            <label>Toán tử<select value={condition.operator} onChange={e => change('operator', e.target.value)}>
              {Object.entries(operatorLabels).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select></label>
            <label>Giá trị<input required maxLength={4000} value={condition.expected}
              placeholder={condition.operator === 'RANGE' ? 'Ví dụ 100..240' : condition.operator === 'IN' ? 'Ví dụ USB-C|HDMI' : undefined}
              onChange={e => change('expected', e.target.value)} /></label>
            <label>Đơn vị<input maxLength={60} value={condition.unit} onChange={e => change('unit', e.target.value)} /></label>
            <label className={styles.wideField}>Điều kiện đi kèm<input maxLength={4000} value={condition.qualifiers} onChange={e => change('qualifiers', e.target.value)} /></label>
          </div>
          {draft.conditions.length > 2 && <button type="button" className="button button-secondary"
            onClick={() => setDraft({ ...draft, conditions: draft.conditions.filter((_, i) => i !== index) })}>Bỏ điều kiện {index + 1}</button>}
        </fieldset>
      })}
      <div className={styles.actions}>
        {(draft.logic === 'AND' || draft.logic === 'OR') && draft.conditions.length < 12 &&
          <button type="button" className="button button-secondary"
            onClick={() => setDraft({ ...draft, conditions: [...draft.conditions, blankCondition] })}>Thêm điều kiện</button>}
      </div>
      <label>Lý do sửa<textarea required value={reason} maxLength={500} onChange={e => setReason(e.target.value)} rows={2} /></label>
      <div className={styles.actions}>
        <button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu bản hiệu chỉnh'}</button>
        <button type="button" className={styles.quietButton} disabled={busy} onClick={() => {
          setDraft(null)
          setReason('')
          setError('')
        }}>Hủy</button>
      </div>
    </form>}
  </article>
}
