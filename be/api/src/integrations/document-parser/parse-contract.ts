export type SourceLocator =
  | { kind: 'pdf'; pageIndex: number; bbox: [number, number, number, number] }
  | { kind: 'docx_paragraph'; paragraphIndex: number }
  | { kind: 'docx_table'; tableIndex: number; rowIndex: number; columnIndex: number }
  | { kind: 'xlsx'; sheet: string; range: string }

export type ParseUnit = { label: string; method: 'TEXT' | 'OCR' | 'STRUCTURED'; flags: string[] }
export type ParseResult = {
  format: 'pdf' | 'docx' | 'xlsx'
  parserVersion: 1
  units: ParseUnit[]
  chunks: { unitIndex: number; text: string; locator: SourceLocator }[]
  flags: string[]
}

export const formats = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
} as const

const qualityFlags = new Set(['LOW_OCR_CONFIDENCE', 'EMPTY_UNIT', 'EMPTY_DOCUMENT'])

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function index(value: unknown, max = 50_000): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < max
}

function flags(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 3 &&
    value.every((flag: unknown) => typeof flag === 'string' && qualityFlags.has(flag))
}

export function locatorMatches(value: unknown, format: ParseResult['format'], unit: ParseUnit, unitIndex: number) {
  if (!record(value)) return false
  if (format === 'pdf') {
    const box: unknown = value.bbox
    if (!Array.isArray(box) || box.length !== 4 || !box.every(
      (coord: unknown) => typeof coord === 'number' && coord >= 0 && coord <= 1,
    )) return false
    return value.kind === 'pdf' && value.pageIndex === unitIndex && box[0] <= box[2] && box[1] <= box[3]
  }
  if (format === 'xlsx') {
    return value.kind === 'xlsx' && value.sheet === unit.label && typeof value.range === 'string' &&
      /^[A-Z]{1,3}[1-9][0-9]{0,3}(?::[A-Z]{1,3}[1-9][0-9]{0,3})?$/.test(value.range)
  }
  if (value.kind === 'docx_paragraph') return index(value.paragraphIndex)
  return value.kind === 'docx_table' && index(value.tableIndex) &&
    index(value.rowIndex) && index(value.columnIndex)
}

export function validatedParseResult(input: unknown, format: ParseResult['format']): ParseResult {
  const unitLimit = { pdf: 200, docx: 1, xlsx: 20 }[format]
  if (!record(input) || input.format !== format || input.parserVersion !== 1 || !flags(input.flags) ||
    !Array.isArray(input.units) || input.units.length > unitLimit ||
    !Array.isArray(input.chunks) || input.chunks.length > 50_000) throw new Error('INVALID_PARSER_RESULT')

  const units = input.units as unknown[]
  if (!units.every((unit): unit is ParseUnit => record(unit) && typeof unit.label === 'string' &&
    unit.label.length > 0 && unit.label.length <= (format === 'xlsx' ? 31 : 100) && flags(unit.flags) &&
    (format === 'pdf' ? unit.method === 'TEXT' || unit.method === 'OCR' : unit.method === 'STRUCTURED'))) {
    throw new Error('INVALID_PARSER_RESULT')
  }

  let textSize = 0
  for (const chunk of input.chunks as unknown[]) {
    if (!record(chunk) || typeof chunk.text !== 'string' || !index(chunk.unitIndex, units.length) ||
      !locatorMatches(chunk.locator, format, units[chunk.unitIndex], chunk.unitIndex)) {
      throw new Error('INVALID_PARSER_RESULT')
    }
    const size = [...chunk.text].length
    textSize += size
    if (!size || size > 4_000 || textSize > 2_000_000 || chunk.text.includes('\u0000')) {
      throw new Error('INVALID_PARSER_RESULT')
    }
  }
  return input as unknown as ParseResult
}
