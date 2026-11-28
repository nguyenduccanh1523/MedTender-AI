import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common'
import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '../../../api/src/database/generated/client'
import { createPrismaClient } from '../../../api/src/database/prisma-client'
import { ObjectStorageService } from '../../../api/src/integrations/object-storage/object-storage.service'
import { reportMimes, type ReportDocument, type ReportExportSnapshot, type ReportFormat } from '../../../api/src/modules/reports/report-domain'
import { AnalysisStore } from '../orchestrators/analysis-store'
import { internalOrigin } from '../stages/matching-client'
import { reportData, ReportProcessingError } from './report-data'

type ReportClaim = { id: string; organization_id: string; attempts: number }
type ReportStorage = Pick<ObjectStorageService, 'putBuffer' | 'deleteObject'>

async function render(format: ReportFormat, document: ReportDocument) {
  const token = process.env.DOCUMENT_PARSER_TOKEN
  if (!token || token.length < 32) throw new ReportProcessingError('RENDERER_UNAVAILABLE', true)
  const origin = internalOrigin(process.env.DOCUMENT_PARSER_ORIGIN || 'http://127.0.0.1:8000')
  const body = JSON.stringify(document)
  if (Buffer.byteLength(body) > 128 * 1024 ** 2) throw new ReportProcessingError('REPORT_TOO_LARGE')
  const response = await fetch(new URL(`/internal/v1/reports/${format.toLowerCase()}`, origin), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(110_000), body,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  }).catch(() => { throw new ReportProcessingError('RENDERER_UNAVAILABLE', true) })
  if (response.status >= 500 || [401, 404, 429].includes(response.status)) {
    throw new ReportProcessingError('RENDERER_UNAVAILABLE', true)
  }
  if (!response.ok || response.headers.get('content-type') !== reportMimes[format]) {
    throw new ReportProcessingError('INVALID_REPORT_OUTPUT')
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.subarray(0, 5).toString('ascii').startsWith(format === 'PDF' ? '%PDF-' : 'PK\u0003\u0004')) {
    throw new ReportProcessingError('INVALID_REPORT_OUTPUT')
  }
  return bytes
}

export class ReportProcessor {
  private readonly tenant: AnalysisStore
  private readonly schema: Prisma.Sql

  constructor(private readonly database: ReturnType<typeof createPrismaClient>,
    private readonly storage: ReportStorage, schema = 'public') {
    this.tenant = new AnalysisStore(database, schema)
    this.schema = Prisma.raw(`"${schema.replaceAll('"', '""')}"`)
  }

  async runOnce() {
    const token = randomUUID()
    const [claim] = await this.database.$queryRaw<ReportClaim[]>`
      SELECT * FROM ${this.schema}.claim_report_export(${token}::uuid)
    `
    if (!claim) return false
    const organizationId = claim.organization_id
    const where = { id: claim.id, organizationId, status: 'RUNNING', leaseToken: token }
    try {
      const source = await this.tenant.inTenant(organizationId, async tx => {
        const row = await tx.reportExport.findFirst({ where })
        if (!row) return null
        const document = await reportData(tx, organizationId, row.runId, row.snapshot as unknown as ReportExportSnapshot)
        return { format: row.format as ReportFormat, document }
      }, 35_000)
      if (!source) return true
      const data = await render(source.format, source.document)
      const objectKey = `org/${organizationId}/reports/${claim.id}/${token}`
      await this.storage.putBuffer(objectKey, data)
      const completed = await this.tenant.inTenant(organizationId, tx => tx.reportExport.updateMany({
        where: { ...where, leasedUntil: { gt: new Date() } }, data: {
          status: 'READY', objectKey, sizeBytes: BigInt(data.length), sha256: createHash('sha256').update(data).digest('hex'),
          leaseToken: null, leasedUntil: null,
        },
      }))
      if (!completed.count) await this.storage.deleteObject(objectKey).catch(() => undefined)
    } catch (error) {
      const retry = claim.attempts < 3 && (!(error instanceof ReportProcessingError) || error.transient)
      await this.tenant.inTenant(organizationId, tx => tx.reportExport.updateMany({
        where: { ...where, leasedUntil: { gt: new Date() } },
        data: { status: retry ? 'QUEUED' : 'FAILED', errorCode: error instanceof ReportProcessingError ? error.code : 'EXPORT_FAILED',
          leaseToken: null, leasedUntil: null, availableAt: new Date(Date.now() + 3000 * claim.attempts) },
      }))
    }
    return true
  }
}

@Injectable()
export class ReportExportStage implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ReportExportStage.name)
  private database?: ReturnType<typeof createPrismaClient>
  private timer?: NodeJS.Timeout
  private active?: Promise<void>
  private stopped = false

  onApplicationBootstrap() {
    const url = process.env.DATABASE_URL
    if (!url) return
    this.database = createPrismaClient(url, 2)
    const schema = new URL(url).searchParams.get('schema') ?? 'public'
    const processor = new ReportProcessor(this.database, new ObjectStorageService(), schema)
    const schedule = (delay: number) => {
      if (this.stopped) return
      this.timer = setTimeout(() => {
        this.active = processor.runOnce().then(worked => schedule(worked ? 50 : 2500), () => {
          this.logger.warn('The report queue is temporarily unavailable.')
          schedule(5000)
        })
      }, delay)
    }
    schedule(0)
  }

  async onApplicationShutdown() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.active
    await this.database?.$disconnect()
  }
}
