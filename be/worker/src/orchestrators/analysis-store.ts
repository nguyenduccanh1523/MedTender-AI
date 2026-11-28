import type { SourceChunk } from '../stages/matching-evidence'
import { Prisma, type PrismaClient } from '../../../api/src/database/generated/client'

export type AnalysisDispatch = { jobId: string; organizationId: string; attempt: number }
export const analysisQueueName = 'medtender-analysis-v1'

export class AnalysisStore {
  private readonly schema: Prisma.Sql

  constructor(private readonly database: PrismaClient, schema = 'public') {
    this.schema = Prisma.raw(`"${schema.replaceAll('"', '""')}"`)
  }

  inTenant<T>(organizationId: string, operation: (tx: Prisma.TransactionClient) => Promise<T>, timeout = 5_000) {
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${organizationId}, true)`
      return operation(tx)
    }, { timeout })
  }

  findQuotes(tx: Prisma.TransactionClient, organizationId: string, queries: { id: string; versionId: string; quote: string }[]) {
    return tx.$queryRaw<(SourceChunk & { id: string })[]>`
      SELECT q.id, c.version_id AS "versionId", c.ordinal, c.unit_index AS "unitIndex", c.text, c.locator
      FROM jsonb_to_recordset(${JSON.stringify(queries)}::jsonb) AS q(id text, "versionId" uuid, quote text)
      CROSS JOIN LATERAL (
        SELECT p.version_id, p.ordinal, p.unit_index, p.text, p.locator
        FROM ${this.schema}.document_parse_chunks p
        WHERE p.organization_id = ${organizationId}::uuid AND p.version_id = q."versionId"
          AND strpos(regexp_replace(normalize(p.text, NFC), '[[:space:]]+', ' ', 'g'), q.quote) > 0
        ORDER BY p.ordinal LIMIT 12
      ) c
    `
  }

  claimDispatches(token: string) {
    return this.database.$queryRaw<AnalysisDispatch[]>`
      SELECT job_id AS "jobId", organization_id AS "organizationId", attempt
      FROM ${this.schema}.claim_analysis_dispatches(${token}::uuid)
    `
  }
}
