import { BadRequestException } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '../../database/generated/client'
import { isRecord } from '../../integrations/requirement-extractor/contract'
import { itemInput, TENDER_MAX_ITEMS } from '../tenders/tenders.dto'
import type { ColumnMappingDto } from './extraction.dto'

const fields = ['itemNo', 'name', 'quantity', 'unit', 'requirement'] as const
type Cell = { locator: Prisma.JsonValue; text: string; ordinal: number }

export function mapRows(chunks: Cell[], mapping: ColumnMappingDto) {
  const rows = new Map<number, Map<string, Cell[]>>()
  const columns = new Set(fields.map(key => mapping[key]))
  for (const chunk of chunks) {
    if (!isRecord(chunk.locator) || chunk.locator.kind !== 'xlsx' || typeof chunk.locator.range !== 'string') continue
    const address = /^([A-Z]{1,3})(\d+)(?::[A-Z]{1,3}(\d+))?$/.exec(chunk.locator.range)
    if (!address || !columns.has(address[1])) continue
    const [, col, row, end] = address
    const index = Number(row)
    if (index < mapping.firstRow) continue
    if (end && end !== row) throw new BadRequestException(`Dòng ${index}: cột đã chọn không được gộp qua nhiều dòng.`)
    if (!rows.has(index)) rows.set(index, new Map())
    const cells = rows.get(index)!
    cells.set(col, [...(cells.get(col) ?? []), chunk])
  }

  if (!rows.size) throw new BadRequestException('Không có dữ liệu trong các cột đã chọn.')
  if (rows.size > TENDER_MAX_ITEMS) throw new BadRequestException(`Tối đa ${TENDER_MAX_ITEMS} dòng hàng hóa.`)
  const seenItems = new Set<string>()
  return [...rows].sort(([a], [b]) => a - b).map(([row, cells]) => {
    const text = (column: string) => cells.get(column)?.map(cell => cell.text).join('').trim() ?? ''
    const rawQuantity = text(mapping.quantity).replace(',', '.')
    try {
      if (!/^\d+(?:\.\d{1,3})?$/.test(rawQuantity)) throw new Error()
      const item = itemInput({
        itemNo: text(mapping.itemNo), name: text(mapping.name), quantity: Number(rawQuantity),
        unit: text(mapping.unit),
      })
      if (seenItems.has(item.itemNo)) throw new BadRequestException(`STT ${item.itemNo} bị trùng.`)
      seenItems.add(item.itemNo)
      const sources = cells.get(mapping.requirement) ?? []
      return { row, item, requirement: text(mapping.requirement), ordinals: sources.map(source => source.ordinal) }
    } catch (error) {
      const detail = error instanceof BadRequestException ? error.message : 'Số lượng không hợp lệ.'
      throw new BadRequestException(`Dòng ${row}: ${detail}`)
    }
  })
}

export function fingerprint(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}
