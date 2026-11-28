import { formats, validatedParseResult } from './parse-contract'

const parserErrors = new Set([
  'ARCHIVE_LIMIT', 'FILE_LIMIT', 'FORMAT_MISMATCH', 'INVALID_DOCUMENT', 'INVALID_PAGE',
  'OCR_TIMEOUT', 'OUTPUT_LIMIT', 'PAGE_LIMIT', 'PASSWORD_PROTECTED', 'PROCESSING_LIMIT', 'SHEET_LIMIT',
])

export class DocumentParserError extends Error {
  constructor(readonly code: string, readonly transient: boolean) {
    super(code)
  }
}

async function parserRequest(path: string, mime: string, file: Buffer) {
  const token = process.env.DOCUMENT_PARSER_TOKEN
  if (!token || token.length < 32) throw new DocumentParserError('PARSER_UNAVAILABLE', true)
  const origin = new URL(process.env.DOCUMENT_PARSER_ORIGIN || 'http://127.0.0.1:8000')
  const response = await fetch(new URL(`/internal/v1/documents/${path}`, origin), {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': mime },
    body: new Uint8Array(file),
    redirect: 'error',
    signal: AbortSignal.timeout(115_000),
  })
  if (response.ok) return response

  const body = await response.json().catch(() => null) as { detail?: string } | null
  const detail = body?.detail
  if (response.status >= 500 || response.status === 401) {
    throw new DocumentParserError(detail === 'OCR_UNAVAILABLE' ? detail : 'PARSER_UNAVAILABLE', true)
  }
  throw new DocumentParserError(detail && parserErrors.has(detail) ? detail : 'INVALID_DOCUMENT', false)
}

async function readResponse(response: Response, limit: number): Promise<Buffer> {
  if (!response.body) throw new DocumentParserError('INVALID_PARSER_RESULT', false)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, total)
      total += value.length
      if (total > limit) throw new DocumentParserError('OUTPUT_LIMIT', false)
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function parseDocumentFile(mime: string, file: Buffer) {
  if (!Object.hasOwn(formats, mime)) throw new DocumentParserError('FORMAT_MISMATCH', false)
  const format = formats[mime as keyof typeof formats]
  const response = await parserRequest('parse', mime, file)
  const data = await readResponse(response, 16 * 1024 ** 2)
  try {
    return validatedParseResult(JSON.parse(data.toString('utf8')), format)
  } catch {
    throw new DocumentParserError('INVALID_PARSER_RESULT', false)
  }
}

export async function renderDocumentPage(page: number, file: Buffer) {
  const response = await parserRequest(`pdf-pages/${page}`, 'application/pdf', file)
  const data = await readResponse(response, 8 * 1024 ** 2)
  if (!data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new DocumentParserError('INVALID_PARSER_RESULT', false)
  }
  return data
}
