import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { Prisma } from '../../../api/src/database/generated/client'
import { createPrismaClient } from '../../../api/src/database/prisma-client'
import { extractRequirements, ExtractionError } from '../../../api/src/integrations/requirement-extractor/client'
import { EXTRACTION_ENGINE, MAX_EXTRACTION_SOURCES, isRecord } from '../../../api/src/integrations/requirement-extractor/contract'

type Claim = { id: string; organization_id: string; attempts: number }
type Lease = Claim & { token: string }
type Assignment = { ordinal: number; itemId: string | null; itemNo: string | null }
type Snapshot = {
  engine: string; parserVersion: number; explicit: boolean; assignments: Assignment[]
}

const itemOrder = new Intl.Collator('vi', { numeric: true })

@Injectable()
export class ExtractRequirementsStage implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ExtractRequirementsStage.name)
  private database?: ReturnType<typeof createPrismaClient>
  private schema?: ReturnType<typeof Prisma.raw>
  private timer?: NodeJS.Timeout
  private inFlight?: Promise<void>
  private stopping = false

  onApplicationBootstrap() {
    const url = process.env.DATABASE_URL
    if (!url || (process.env.DOCUMENT_PARSER_TOKEN?.length ?? 0) < 32) {
      this.logger.warn('Internal document service configuration is missing. Extraction stays queued.')
      return
    }
    const schema = new URL(url).searchParams.get('schema') ?? 'public'
    this.schema = Prisma.raw(`"${schema.replaceAll('"', '""')}"`)
    this.database = createPrismaClient(url, 2)
    this.schedule(0)
  }

  async onApplicationShutdown() {
    this.stopping = true
    clearTimeout(this.timer)
    await this.inFlight
    await this.database?.$disconnect()
  }

  private schedule(delay: number) {
    if (this.stopping) return
    this.timer = setTimeout(() => {
      this.inFlight = this.tick().then(
        worked => this.schedule(worked ? 0 : 4_000),
        () => {
          this.logger.warn('The extraction queue is temporarily unavailable.')
          this.schedule(10_000)
        },
      )
    }, delay)
  }

  private async tick() {
    const token = randomUUID()
    const [claim] = await this.database!.$queryRaw<Claim[]>`
      SELECT * FROM ${this.schema!}.claim_extraction_run(${token}::uuid)
    `
    if (!claim) return false
    await this.process({ ...claim, token })
    return true
  }

  private transaction<T>(lease: Lease, operation: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.database!.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${lease.organization_id}, true)`
      return operation(tx)
    }, { timeout: 35_000 })
  }

  private lease(lease: Lease): Prisma.ExtractionRunWhereInput {
    return { id: lease.id, status: 'RUNNING', leaseToken: lease.token, leasedUntil: { gt: new Date() } }
  }

  private async process(lease: Lease) {
    try {
      const claimed = await this.transaction(lease, async tx => {
        const run = await tx.extractionRun.findFirst({ where: this.lease(lease), include: {
          parseJob: { select: { status: true, parserVersion: true, units: true, version: {
            select: { status: true, rightsConfirmed: true, fileAsset: { select: { scanStatus: true } } },
          } } },
        } })
        if (!run) return null
        const snapshot = run.input as unknown as Snapshot
        if (snapshot.engine !== EXTRACTION_ENGINE || snapshot.assignments.length > MAX_EXTRACTION_SOURCES ||
          run.parseJob.status !== 'READY' || run.parseJob.parserVersion !== snapshot.parserVersion ||
          run.parseJob.version.status !== 'READY' || !run.parseJob.version.rightsConfirmed ||
          run.parseJob.version.fileAsset.scanStatus !== 'CLEAN') throw new ExtractionError('SOURCE_UNAVAILABLE')

        const chunks = await tx.documentParseChunk.findMany({
          where: { versionId: run.versionId, ordinal: { in: snapshot.assignments.map(item => item.ordinal) } },
          select: { ordinal: true, text: true, unitIndex: true },
        })
        if (chunks.length !== snapshot.assignments.length) throw new ExtractionError('SOURCE_UNAVAILABLE')
        const itemIds = [...new Set(snapshot.assignments.flatMap(row => row.itemId ? [row.itemId] : []))]
        if (await tx.tenderItem.count({ where: { id: { in: itemIds }, lotId: run.lotId } }) !== itemIds.length) {
          throw new ExtractionError('ITEM_UNAVAILABLE')
        }
        return { run, snapshot, chunks }
      })
      if (!claimed) return
      const { run, snapshot, chunks } = claimed
      const textByOrdinal = new Map(chunks.map(chunk => [chunk.ordinal, chunk.text]))
      const assignmentByOrdinal = new Map(snapshot.assignments.map(row => [row.ordinal, row]))
      const results = await extractRequirements(chunks.map(({ ordinal, text }) => ({ ordinal, text, explicit: snapshot.explicit })))
      const units = Array.isArray(run.parseJob.units) ? run.parseJob.units : []
      const uncertainOrdinals = new Set(chunks.filter(chunk => {
        const unit = units[chunk.unitIndex]
        return isRecord(unit) && Array.isArray(unit.flags) && unit.flags.includes('LOW_OCR_CONFIDENCE')
      }).map(chunk => chunk.ordinal))
      for (const result of results) {
        if (uncertainOrdinals.has(result.ordinal)) result.rule.flags = ['NEEDS_REVIEW']
      }
      results.sort((a, b) => itemOrder.compare(
        assignmentByOrdinal.get(a.ordinal)!.itemNo ?? '', assignmentByOrdinal.get(b.ordinal)!.itemNo ?? '',
      ) || a.ordinal - b.ordinal)
      const records = results.map((result, index) => {
        const source = assignmentByOrdinal.get(result.ordinal)!
        return {
          requirement: {
            id: randomUUID(), organizationId: run.organizationId, extractionRunId: run.id,
            lotId: run.lotId, tenderItemId: source.itemId, requirementNo: index + 1,
            scope: source.itemId ? 'ITEM' : 'LOT_GLOBAL', rawText: textByOrdinal.get(result.ordinal)!,
            rule: result.rule,
          },
          ordinal: result.ordinal,
        }
      })
      const flags = results.length === 0 ? ['NO_REQUIREMENTS'] :
        results.some(result => result.rule.flags.length > 0) ? ['NEEDS_REVIEW'] : []
      await this.transaction(lease, async tx => {
        const updated = await tx.extractionRun.updateMany({ where: this.lease(lease),
          data: { status: 'COMPLETED', flags, leaseToken: null, leasedUntil: null, errorCode: null },
        })
        if (!updated.count || !records.length) return
        await tx.requirement.createMany({ data: records.map(row => row.requirement) })
        await tx.requirementSource.createMany({ data: records.map(row => ({
          organizationId: run.organizationId, extractionRunId: run.id, requirementId: row.requirement.id,
          versionId: run.versionId, ordinal: row.ordinal,
        })) })
      })
    } catch (error) {
      const transient = !(error instanceof ExtractionError) || error.transient
      const code = error instanceof ExtractionError ? error.code :
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003' ? 'SCOPE_CHANGED' : 'TEMPORARY_FAILURE'
      const retry = transient && code !== 'SCOPE_CHANGED' && lease.attempts < 3
      await this.transaction(lease, tx => tx.extractionRun.updateMany({
        where: this.lease(lease),
        data: {
          status: retry ? 'QUEUED' : 'FAILED', errorCode: code, leaseToken: null, leasedUntil: null,
          availableAt: new Date(Date.now() + 5000 * (2 ** (lease.attempts - 1))),
        },
      }))
      this.logger.warn(`Extraction attempt ${lease.attempts} ended with ${code}.`)
    }
  }
}
