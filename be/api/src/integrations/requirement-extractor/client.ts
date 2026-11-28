import { EXTRACTION_ENGINE, isRecord, readRule } from './contract'

export class ExtractionError extends Error {
  constructor(readonly code: string, readonly transient = false) { super(code) }
}

export async function extractRequirements(sources: { ordinal: number; text: string; explicit: boolean }[]) {
  const token = process.env.DOCUMENT_PARSER_TOKEN
  if (!token || token.length < 32) throw new ExtractionError('EXTRACTOR_UNAVAILABLE', true)
  const url = new URL('/internal/v1/requirements/extract',
    process.env.DOCUMENT_PARSER_ORIGIN || 'http://127.0.0.1:8000')
  const response = await fetch(url, {
    method: 'POST', body: JSON.stringify({ sources }),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20_000), redirect: 'error',
  })
  if (!response.ok) {
    if (response.status >= 500 || response.status === 401 || response.status === 404) {
      throw new ExtractionError('EXTRACTOR_UNAVAILABLE', true)
    }
    throw new ExtractionError('INVALID_EXTRACTION_INPUT')
  }
  const body: unknown = await response.json()
  if (!isRecord(body) || body.engine !== EXTRACTION_ENGINE ||
    !Array.isArray(body.candidates) || body.candidates.length > sources.length) {
    throw new ExtractionError('INVALID_EXTRACTION_RESULT')
  }
  const expected = new Set(sources.map(source => source.ordinal))
  try {
    return body.candidates.map((candidate: unknown) => {
      if (!isRecord(candidate) || typeof candidate.ordinal !== 'number' || !expected.delete(candidate.ordinal)) {
        throw new Error('INVALID_SOURCE_ORDINAL')
      }
      return { ordinal: candidate.ordinal, rule: readRule(candidate.rule) }
    })
  } catch {
    throw new ExtractionError('INVALID_EXTRACTION_RESULT')
  }
}
