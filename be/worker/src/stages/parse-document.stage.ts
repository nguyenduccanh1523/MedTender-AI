import { Injectable, Logger, type OnApplicationShutdown, type OnApplicationBootstrap } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { createPrismaClient } from '../../../api/src/database/prisma-client'
import { Prisma } from '../../../api/src/database/generated/client'
import { DocumentParserError, parseDocumentFile } from '../../../api/src/integrations/document-parser/parser-client'
import { ObjectStorageService, StoredObjectMismatchError } from '../../../api/src/integrations/object-storage/object-storage.service'

type Claim = { version_id: string; organization_id: string; attempts: number }
type Lease = Claim & { token: string }

@Injectable()
export class ParseDocumentStage implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ParseDocumentStage.name)
  private database?: ReturnType<typeof createPrismaClient>
  private timer?: NodeJS.Timeout
  private active?: Promise<void>
  private stopping = false
  private storage?: ObjectStorageService

  onApplicationBootstrap() {
    if ((process.env.DOCUMENT_PARSER_TOKEN?.length ?? 0) < 32 || !process.env.DATABASE_URL) {
      this.logger.warn('Document parsing is disabled until DATABASE_URL and DOCUMENT_PARSER_TOKEN are configured.')
      return
    }
    this.database = createPrismaClient(process.env.DATABASE_URL, 2)
    this.storage = new ObjectStorageService()
    this.schedule(0)
  }

  async onApplicationShutdown() {
    this.stopping = true
    clearTimeout(this.timer)
    await this.active
    await this.database?.$disconnect()
  }

  private schedule(delay: number) {
    if (this.stopping) return
    this.timer = setTimeout(() => {
      this.active = this.tick().then(
        worked => this.schedule(worked ? 0 : 4_000),
        () => {
          this.logger.warn('Could not process the document queue. Retrying.')
          this.schedule(10_000)
        },
      )
    }, delay)
  }

  private async tick() {
    const database = this.database
    if (!database) return false
    const token = randomUUID()
    const schema = new URL(process.env.DATABASE_URL!).searchParams.get('schema') || 'public'
    const namespace = Prisma.raw(`"${schema.replaceAll('"', '""')}"`)
    const [claim] = await database.$queryRaw<Claim[]>`
      SELECT * FROM ${namespace}.claim_document_parse_job(${token}::uuid)
    `
    if (!claim) return false
    await this.process({ ...claim, token })
    return true
  }

  private transaction<T>(lease: Lease, fn: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.database!.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${lease.organization_id}, true)`
      return fn(tx)
    }, { timeout: 60_000 })
  }

  private leaseFilter(lease: Lease): Prisma.DocumentParseJobWhereInput {
    return { versionId: lease.version_id, leaseToken: lease.token, status: 'PROCESSING',
      leasedUntil: { gt: new Date() } }
  }

  private async process(lease: Lease) {
    try {
      const job = await this.transaction(lease, tx => tx.documentParseJob.findFirst({
        where: this.leaseFilter(lease),
        select: { version: { include: { fileAsset: true } } },
      }))
      if (!job) return
      const { fileAsset } = job.version
      if (!job.version.rightsConfirmed || job.version.status === 'ARCHIVED' || fileAsset.scanStatus !== 'CLEAN') {
        throw new DocumentParserError('SOURCE_UNAVAILABLE', false)
      }

      const limit = (fileAsset.mimeType === 'application/pdf' ? 100 : 50) * 1024 ** 2
      if (fileAsset.sizeBytes <= 0 || fileAsset.sizeBytes > limit) {
        throw new DocumentParserError('FILE_LIMIT', false)
      }
      const file = await this.storage!.getVerifiedBuffer(fileAsset)
      const result = await parseDocumentFile(fileAsset.mimeType, file)
      await this.transaction(lease, async tx => {
        const claim = await tx.documentParseJob.updateMany({
          where: this.leaseFilter(lease),
          data: {
            status: 'READY', leaseToken: null, leasedUntil: null, errorCode: null,
            parserVersion: result.parserVersion, units: result.units, flags: result.flags,
          },
        })
        if (!claim.count) return
        await tx.documentParseChunk.deleteMany({ where: { versionId: lease.version_id } })
        for (let offset = 0; offset < result.chunks.length; offset += 500) {
          await tx.documentParseChunk.createMany({
            data: result.chunks.slice(offset, offset + 500).map((chunk, index) => ({
              versionId: lease.version_id, organizationId: lease.organization_id, ordinal: offset + index,
              unitIndex: chunk.unitIndex, text: chunk.text, locator: chunk.locator,
            })),
          })
        }
        await tx.documentVersion.updateMany({
          where: { id: lease.version_id, status: 'DRAFT' },
          data: { status: 'READY' },
        })
      })
    } catch (error) {
      const sourceChanged = error instanceof StoredObjectMismatchError
      const transient = error instanceof DocumentParserError ? error.transient : !sourceChanged
      const code = error instanceof DocumentParserError ? error.code : sourceChanged ? 'SOURCE_CHANGED' : 'TEMPORARY_FAILURE'
      const retry = transient && lease.attempts < 3
      const backoff = 15_000 * (2 ** (lease.attempts - 1)) + Math.floor(Math.random() * 5_000)
      await this.transaction(lease, tx => tx.documentParseJob.updateMany({
        where: this.leaseFilter(lease),
        data: {
          status: retry ? 'QUEUED' : 'FAILED', errorCode: code, leaseToken: null, leasedUntil: null,
          availableAt: new Date(Date.now() + backoff),
        },
      }))
      this.logger.warn(`Document parser attempt ${lease.attempts} ended with ${code}.`)
    }
  }
}
