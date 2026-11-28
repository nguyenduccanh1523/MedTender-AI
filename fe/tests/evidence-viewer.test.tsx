import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { DocumentDetail } from '../src/features/documents/api'
import { EvidenceViewer } from '../src/features/evidence-viewer/evidence-viewer'

const getDocumentSources = vi.hoisted(() => vi.fn())
vi.mock('../src/features/documents/api', () => ({ getDocumentSources }))
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) { this.open = true },
  })
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
})

it('requests the selected sheet for the pinned version and displays its exact merged range', async () => {
  getDocumentSources.mockImplementation(async (_slug, _documentId, _versionId, options: { unit: number }) => ({
    units: [
      { label: 'Thiết bị', method: 'STRUCTURED', flags: [] },
      { label: 'Thông số', method: 'STRUCTURED', flags: [] },
    ],
    flags: [],
    nextAfter: null,
    chunks: options.unit === 0
      ? [{ ordinal: 0, unitIndex: 0, text: 'Monitor', locator: { kind: 'xlsx', sheet: 'Thiết bị', range: 'A1' } }]
      : [{ ordinal: 1, unitIndex: 1, text: '12 kênh', locator: { kind: 'xlsx', sheet: 'Thông số', range: 'B2:C2' } }],
  }))
  const doc = {
    id: 'document-1', title: 'Catalog',
    versions: [{ id: 'version-3', versionLabel: 'v3', status: 'READY', parseStatus: 'READY',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
  } as DocumentDetail
  render(<EvidenceViewer slug="demo" document={doc} onClose={() => {}} />)
  expect(await screen.findByText('Thiết bị · A1')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Vị trí'), { target: { value: '1' } })
  expect(await screen.findByText('Thông số · B2:C2')).toBeTruthy()
  expect(screen.queryByText('Thiết bị · A1')).toBeNull()
  expect(getDocumentSources).toHaveBeenLastCalledWith(
    'demo', 'document-1', 'version-3', expect.objectContaining({ unit: 1 }),
  )
})

it('opens the exact previously pinned version and source ordinal from a checklist', async () => {
  getDocumentSources.mockResolvedValue({
    units: [{ label: 'Kỹ thuật', method: 'STRUCTURED', flags: [] }],
    flags: [],
    nextAfter: null,
    chunks: [{ ordinal: 10, unitIndex: 0, text: 'Điện áp 100 V',
      locator: { kind: 'xlsx', sheet: 'Kỹ thuật', range: 'E3' } }],
  })
  const doc = {
    id: 'document-2', title: 'Tệp yêu cầu',
    versions: ['v2', 'v1'].map(label => ({ id: label, versionLabel: label, status: 'READY',
      parseStatus: 'READY', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })),
  } as DocumentDetail
  render(<EvidenceViewer slug="demo" document={doc} onClose={() => {}}
    initialSource={{ versionId: 'v1', unitIndex: 0, ordinal: 10 }} />)
  expect(await screen.findByText('Kỹ thuật · E3')).toBeTruthy()
  expect(getDocumentSources).toHaveBeenLastCalledWith(
    'demo', 'document-2', 'v1', expect.objectContaining({ unit: 0, after: 9 }),
  )
})
