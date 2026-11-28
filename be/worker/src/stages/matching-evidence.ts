import type { Prisma } from '../../../api/src/database/generated/client'
import { formats, locatorMatches, type ParseUnit, type SourceLocator } from '../../../api/src/integrations/document-parser/parse-contract'
import { isRecord } from '../../../api/src/integrations/requirement-extractor/contract'
import type { EvidenceReference, SourceState } from '../../../api/src/modules/matching/matching-domain'

export type PinnedRequirement = {
  id: string; itemId: string | null; requirementNo: number; rawText: string; revision: number; rule: Prisma.JsonValue
  sources: { versionId: string; ordinal: number; unitIndex: number; locator: Prisma.JsonValue }[]
}
export type PinnedSpec = {
  id: string; specKey: string; specValue: string; unit: string | null
  sourceLabel: string; sourceQuote: string | null; documentVersionId: string | null
}
export type PinnedProduct = {
  id: string; versionLabel: string; modelCode: string; product: { id: string; name: string; sku: string }
  specifications: PinnedSpec[]
}
export type PinnedDocument = {
  id: string; versionId: string; versionLabel: string; title: string; sha256: string
  classification: string; productId?: string | null; documentType?: string
}
export type SourceChunk = {
  versionId: string; ordinal: number; unitIndex: number; text: string; locator: Prisma.JsonValue
}
export type LiveDocument = {
  id: string; status: string; rightsConfirmed: boolean; rightsConfirmedAt: Date | null; acceptedAiNoticeVersion: string | null
  document: { id: string; productId: string | null; documentType: string; classification: string }
  fileAsset: { sha256: string; scanStatus: string; mimeType: string }
  parseJob: { status: string; units: Prisma.JsonValue } | null
}
export type VerifiedSource = { reference: EvidenceReference; lowOcr: boolean }
export type SpecEvidence = { state: SourceState; sources: EvidenceReference[] }

export function quoteText(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ')
}

function comparable(value: string) {
  return quoteText(value).toLocaleLowerCase('vi')
}

export function sourceHasRights(pinned: PinnedDocument, live: LiveDocument | undefined): live is LiveDocument {
  return !!live && live.id === pinned.versionId && live.status === 'READY' && live.rightsConfirmed && live.fileAsset.scanStatus === 'CLEAN' &&
    live.fileAsset.sha256 === pinned.sha256 && live.document.id === pinned.id
}

export function verifySource(pinned: PinnedDocument, live: LiveDocument | undefined,
  chunk: SourceChunk, quote: string): VerifiedSource | undefined {
  const normalizedQuote = quoteText(quote)
  if (!sourceHasRights(pinned, live) || pinned.versionId !== chunk.versionId || live.parseJob?.status !== 'READY' ||
      !normalizedQuote || !quoteText(chunk.text).includes(normalizedQuote)) return
  const units = live.parseJob.units
  const unit = Array.isArray(units) ? units[chunk.unitIndex] : null
  const format = formats[live.fileAsset.mimeType as keyof typeof formats]
  if (!isRecord(unit) || typeof unit.label !== 'string' || !Array.isArray(unit.flags) || !format ||
    !locatorMatches(chunk.locator, format, unit as ParseUnit, chunk.unitIndex)) return
  return {
    lowOcr: unit.flags.includes('LOW_OCR_CONFIDENCE'),
    reference: {
      documentId: pinned.id, versionId: pinned.versionId, title: pinned.title, versionLabel: pinned.versionLabel,
      ordinal: chunk.ordinal, unitIndex: chunk.unitIndex, locator: chunk.locator as SourceLocator, quote: quote.trim(),
    },
  }
}

function declaredLocationMatches(label: string, locator: SourceLocator) {
  const page = /^(?:trang|page)\s*(\d+)$/i.exec(quoteText(label))
  if (page) return locator.kind === 'pdf' && Number(page[1]) === locator.pageIndex + 1
  const paragraph = /^đoạn\s*(\d+)$/i.exec(quoteText(label))
  if (paragraph) return locator.kind === 'docx_paragraph' && Number(paragraph[1]) === locator.paragraphIndex + 1
  const table = /^bảng\s*(\d+)\s*[·,]\s*(?:hàng|dòng)\s*(\d+)\s*[·,]\s*cột\s*(\d+)$/i.exec(quoteText(label))
  if (table) return locator.kind === 'docx_table' && Number(table[1]) === locator.tableIndex + 1 &&
    Number(table[2]) === locator.rowIndex + 1 && Number(table[3]) === locator.columnIndex + 1
  const cell = /^(.+?)\s*[·!]\s*([A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?)$/.exec(quoteText(label))
  if (cell) return locator.kind === 'xlsx' && cell[1] === locator.sheet && cell[2] === locator.range
  return true
}

function fields(text: string) {
  // A vertical bar with spaces is a field separator. Atomic catalog lists can still use USB-C|HDMI.
  return text.split(/\r?\n|\s+\|\s+|;/u).map(quoteText).filter(Boolean)
}

function hasExactField(text: string, spec: PinnedSpec) {
  const expected = quoteText([spec.specValue, spec.unit].filter(Boolean).join(' '))
  return fields(text).some(field => {
    const entry = /^([^:=]{1,180})\s*[:=]\s*(.+)$/u.exec(field)
    return entry && comparable(entry[1]) === comparable(spec.specKey) && quoteText(entry[2]) === expected
  })
}

function belongsToModel(text: string, code: string) {
  const declared = fields(text).flatMap(field => {
    const match = /^(?:model|mã model|kiểu máy)\s*[:=]\s*(.+)$/iu.exec(field)
    return match ? [comparable(match[1])] : []
  })
  return declared.length > 0 && declared.every(model => model === comparable(code))
}

export function verifySpec(spec: PinnedSpec, product: PinnedProduct, pin: PinnedDocument | undefined,
  live: LiveDocument | undefined, chunks: SourceChunk[]): SpecEvidence {
  if (!pin || !spec.sourceQuote || !sourceHasRights(pin, live) || live.parseJob?.status !== 'READY') {
    return { state: 'UNAVAILABLE', sources: [] }
  }
  if (pin.versionId !== spec.documentVersionId || live.document.productId !== product.product.id ||
      (pin.productId !== undefined && pin.productId !== product.product.id)) return { state: 'WRONG_SCOPE', sources: [] }
  if (!hasExactField(spec.sourceQuote, spec)) return { state: 'INVALID_QUOTE', sources: [] }
  const typeAllowed = live.document.documentType === 'CATALOG_EVIDENCE' &&
    (pin.documentType === undefined || pin.documentType === 'CATALOG_EVIDENCE')
  const sources: VerifiedSource[] = []
  let wrongModel = false
  for (const chunk of chunks) {
    const checked = verifySource(pin, live, chunk, spec.sourceQuote)
    if (!checked || !declaredLocationMatches(spec.sourceLabel, checked.reference.locator) || !hasExactField(chunk.text, spec)) continue
    if (!belongsToModel(chunk.text, product.modelCode)) {
      wrongModel = true
      continue
    }
    sources.push(checked)
  }
  if (!sources.length) return { state: wrongModel ? 'WRONG_SCOPE' : 'INVALID_QUOTE', sources: [] }
  const verified = sources.map(source => source.reference).slice(0, 2)
  if (!typeAllowed) return { state: 'UNSUPPORTED_TYPE', sources: verified }
  if (sources.some(source => source.lowOcr)) return { state: 'LOW_OCR', sources: verified }
  return { state: 'VERIFIED', sources: verified }
}
