import { BadRequestException } from '@nestjs/common'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { conditionOperators, isRecord, readRule, ruleTypes } from '../../integrations/requirement-extractor/contract'

export const extractionStatuses = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED'] as const

export class ColumnMappingDto {
  @ApiProperty() unitIndex!: number
  @ApiProperty() firstRow!: number
  @ApiProperty() itemNo!: string
  @ApiProperty() name!: string
  @ApiProperty() quantity!: string
  @ApiProperty() unit!: string
  @ApiProperty() requirement!: string
}

export class ExtractionInputDto {
  @ApiProperty({ format: 'uuid' }) lotId!: string
  @ApiProperty({ format: 'uuid' }) versionId!: string
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) itemId?: string | null
  @ApiPropertyOptional() unitIndex?: number
  @ApiPropertyOptional({ type: ColumnMappingDto }) mapping?: ColumnMappingDto
  @ApiPropertyOptional() previewHash?: string
}

export class ConditionDto {
  @ApiProperty() attribute!: string
  @ApiProperty({ enum: conditionOperators }) operator!: string
  @ApiProperty() expected!: string
  @ApiProperty() unit!: string
  @ApiProperty() qualifiers!: string
}

export class RuleDto {
  @ApiProperty({ enum: ruleTypes }) logic!: string
  @ApiProperty({ type: [ConditionDto] }) conditions!: ConditionDto[]
  @ApiProperty({ type: Boolean, nullable: true }) mandatory!: boolean | null
  @ApiProperty({ type: [String] }) flags!: string[]
}

export class CorrectionInputDto {
  @ApiProperty() baseRevision!: number
  @ApiProperty() reason!: string
  @ApiProperty({ type: RuleDto }) rule!: RuleDto
}

export class CorrectionDto {
  @ApiProperty() revision!: number
  @ApiProperty() reason!: string
  @ApiProperty({ type: RuleDto }) rule!: RuleDto
  @ApiProperty() createdAt!: Date
}

export class SourceDto {
  @ApiProperty() versionId!: string
  @ApiProperty() unitIndex!: number
  @ApiProperty() ordinal!: number
  @ApiProperty({ type: 'object', additionalProperties: true }) locator!: Record<string, unknown>
}

export class RequirementDto {
  @ApiProperty() id!: string
  @ApiProperty() requirementNo!: number
  @ApiProperty({ enum: ['LOT_GLOBAL', 'ITEM'] }) scope!: string
  @ApiProperty({ type: String, nullable: true }) itemId!: string | null
  @ApiProperty({ type: String, nullable: true }) itemNo!: string | null
  @ApiProperty({ type: String, nullable: true }) itemName!: string | null
  @ApiProperty() rawText!: string
  @ApiProperty({ type: RuleDto }) original!: RuleDto
  @ApiProperty({ type: RuleDto }) current!: RuleDto
  @ApiProperty() revision!: number
  @ApiProperty({ type: [SourceDto] }) sources!: SourceDto[]
}

export class RunSummaryDto {
  @ApiProperty() id!: string
  @ApiProperty() lotId!: string
  @ApiProperty() documentId!: string
  @ApiProperty() documentTitle!: string
  @ApiProperty() versionId!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty({ enum: extractionStatuses }) status!: string
  @ApiProperty({ type: String, nullable: true }) errorCode!: string | null
  @ApiProperty({ type: [String] }) flags!: string[]
  @ApiProperty() createdAt!: Date
  @ApiProperty() total!: number
}

export class RunDetailDto extends RunSummaryDto {
  @ApiProperty({ type: [RequirementDto] }) requirements!: RequirementDto[]
  @ApiProperty({ type: Number, nullable: true }) nextAfter!: number | null
}

export class MappedItemDto {
  @ApiProperty() row!: number
  @ApiProperty() itemNo!: string
  @ApiProperty() name!: string
  @ApiProperty() quantity!: number
  @ApiProperty() unit!: string
  @ApiProperty() existing!: boolean
  @ApiProperty() requirement!: string
}

export class MappingPreviewDto {
  @ApiProperty() previewHash!: string
  @ApiProperty({ type: [MappedItemDto] }) rows!: MappedItemDto[]
}

export function uuid(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new BadRequestException(`${label} không hợp lệ.`)
  return value.toLowerCase()
}

function integer(value: unknown, min: number, max: number, label: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestException(`${label} không hợp lệ.`)
  }
  return value
}

export function inputOf(body: unknown) {
  if (!isRecord(body)) throw new BadRequestException('Thiếu thông tin trích xuất.')
  const lotId = uuid(body.lotId, 'Lot')
  const versionId = uuid(body.versionId, 'Phiên bản')
  const itemId = body.itemId == null ? null : uuid(body.itemId, 'Dòng hàng hóa')
  const unitIndex = body.unitIndex === undefined ? undefined : integer(body.unitIndex, 0, 199, 'Vị trí')
  let mapping: ColumnMappingDto | undefined
  if (body.mapping !== undefined) {
    const map = body.mapping
    if (!isRecord(map) || itemId || unitIndex !== undefined) throw new BadRequestException('Chọn một cách gán yêu cầu.')
    const indexes = new Set<string>()
    const column = (value: unknown) => {
      const key = typeof value === 'string' ? value.trim().toUpperCase() : ''
      if (!/^[A-Z]{1,3}$/.test(key) || indexes.has(key)) {
        throw new BadRequestException('Các cột phải khác nhau và dùng ký hiệu Excel, ví dụ A hoặc AB.')
      }
      indexes.add(key)
      return key
    }
    mapping = {
      unitIndex: integer(map.unitIndex, 0, 19, 'Sheet'), firstRow: integer(map.firstRow, 1, 10000, 'Dòng bắt đầu'),
      itemNo: column(map.itemNo), name: column(map.name), quantity: column(map.quantity),
      unit: column(map.unit), requirement: column(map.requirement),
    }
  }
  return { lotId, versionId, itemId, unitIndex, mapping, previewHash: body.previewHash }
}

export function correctionOf(body: unknown) {
  if (!isRecord(body) || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.includes('\u0000') || body.reason.trim().length > 500) {
    throw new BadRequestException('Nhập lý do sửa từ 1 đến 500 ký tự.')
  }
  const baseRevision = integer(body.baseRevision, 0, 1_000_000_000, 'Lần chỉnh sửa')
  try {
    return { baseRevision, reason: body.reason.trim(), rule: readRule(body.rule) }
  } catch {
    throw new BadRequestException('Điều kiện chưa hợp lệ. Kiểm tra toán tử, giá trị và kiểu kết hợp.')
  }
}
