import { createHash } from 'node:crypto'
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import type { MembershipRole, Prisma } from '../../database/generated/client'

export const analysisLimits = { perItem: 10, candidates: 50, pairs: 10_000, requirements: 2_000 } as const
export const jobStatuses = ['QUEUED', 'RUNNING', 'READY', 'REVIEW_REQUIRED', 'APPROVED', 'CHANGES_REQUESTED', 'FAILED', 'CANCELLED'] as const
export const jobStages = ['QUEUED', 'VERIFYING_SNAPSHOT', 'PREPARING_PAIRS', 'READY', 'MATCHING', 'REVIEW_REQUIRED'] as const
export type CandidateInput = { itemId: string; productVersionId: string }
export type RunInput = { lotId: string; extractionRunId: string; candidates: CandidateInput[]; parentRunId?: string }
export type PairRequirement = { id: string; itemId: string | null }

export function canStartAnalysis(role: MembershipRole) {
  return role === 'ANALYST'
}

export function canCancelAnalysis(role: MembershipRole, actor: string, creator: string) {
  return role === 'BID_MANAGER' || (role === 'ANALYST' && actor === creator)
}

export function assertCanStart(role: MembershipRole) {
  if (!canStartAnalysis(role)) throw new ForbiddenException('Chỉ Analyst được tạo lần phân tích.')
}

export function runAccess(organizationId: string, role: MembershipRole): Prisma.AnalysisRunWhereInput {
  // Viewer roles can see analysis metadata with the same source restriction as the document vault.
  return { organizationId, ...(role === 'VIEWER' ? {
    inputDocuments: { none: { version: { document: { classification: 'RESTRICTED' } } } },
  } : {}) }
}

export function uuidInput(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new BadRequestException(`${label} không hợp lệ.`)
  }
  return value.toLowerCase()
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Dữ liệu phân tích không hợp lệ.')
  return value as Record<string, unknown>
}

export function readRunInput(value: unknown): RunInput {
  const body = object(value)
  const lotId = uuidInput(body.lotId, 'Lot')
  const extractionRunId = uuidInput(body.extractionRunId, 'Checklist')
  if (!Array.isArray(body.candidates) || !body.candidates.length || body.candidates.length > analysisLimits.candidates) {
    throw new BadRequestException('Chọn từ 1 đến 50 ứng viên cho lần phân tích.')
  }
  const keys = new Set<string>()
  const itemCounts = new Map<string, number>()
  const candidates = body.candidates.map(entry => {
    const candidate = object(entry)
    const itemId = uuidInput(candidate.itemId, 'Dòng hàng hóa')
    const productVersionId = uuidInput(candidate.productVersionId, 'Phiên bản sản phẩm')
    const key = `${itemId}:${productVersionId}`
    if (keys.has(key)) throw new BadRequestException('Phiên bản sản phẩm bị gán trùng cho cùng một dòng hàng hóa.')
    keys.add(key)
    const count = (itemCounts.get(itemId) ?? 0) + 1
    if (count > analysisLimits.perItem) throw new BadRequestException('Mỗi dòng hàng được chọn tối đa 10 ứng viên.')
    itemCounts.set(itemId, count)
    return { itemId, productVersionId }
  })
  candidates.sort((a, b) => a.itemId.localeCompare(b.itemId) || a.productVersionId.localeCompare(b.productVersionId))
  return { lotId, extractionRunId, candidates, ...(body.parentRunId === undefined ? {} : {
    parentRunId: uuidInput(body.parentRunId, 'Lần phân tích gốc'),
  }) }
}

export function readCreateInput(value: unknown, key: unknown) {
  const body = object(value)
  const previewHash = body.previewHash
  if (typeof previewHash !== 'string' || !/^[a-f0-9]{64}$/.test(previewHash)) {
    throw new BadRequestException('Cần kiểm tra đầu vào trước khi chạy.')
  }
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,120}$/.test(key)) {
    throw new BadRequestException('Idempotency-Key không hợp lệ.')
  }
  return { input: readRunInput(value), previewHash, key }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0).map(([key, content]) => [key, canonical(content)]))
  }
  return value
}

export function analysisHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

export function buildPairGroups(requirements: PairRequirement[], candidates: CandidateInput[]) {
  const common: string[] = []
  const scoped = new Map<string, string[]>()
  for (const row of requirements) {
    if (row.itemId === null) common.push(row.id)
    else {
      const item = scoped.get(row.itemId) ?? []
      item.push(row.id)
      scoped.set(row.itemId, item)
    }
  }
  const groups = new Map<string, { itemId: string; requirementIds: string[]; productVersionIds: string[] }>()
  for (const candidate of candidates) {
    if (!groups.has(candidate.itemId)) groups.set(candidate.itemId, {
      itemId: candidate.itemId, requirementIds: [...common, ...(scoped.get(candidate.itemId) ?? [])], productVersionIds: [],
    })
    groups.get(candidate.itemId)!.productVersionIds.push(candidate.productVersionId)
  }
  let pairCount = 0
  const items = [...groups.values()].map(group => {
    const count = group.requirementIds.length * group.productVersionIds.length
    pairCount += count
    return { ...group, pairCount: count }
  })
  return { pairCount, commonCount: common.length, items }
}
