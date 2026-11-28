import { randomUUID } from 'node:crypto'
import type { Prisma } from '../../../api/src/database/generated/client'
import { analysisHash, buildPairGroups, type CandidateInput, type PairRequirement } from '../../../api/src/modules/analysis/analysis-domain'
import { MatchingError } from '../stages/matching-client'
import { MatchingStage, type MatchingSnapshot } from '../stages/matching.stage'
import { type AnalysisDispatch, AnalysisStore } from './analysis-store'

class InvalidSnapshot extends Error {}
type Snapshot = { schemaVersion: number; requirements: PairRequirement[]; candidates: CandidateInput[] }
type LeasedJob = { run: { id: string; snapshot: Prisma.JsonValue; snapshotHash: string; pairCount: number } }

function verifySnapshot({ run }: LeasedJob): Snapshot {
  const snapshot = run.snapshot as unknown as Snapshot
  if (snapshot?.schemaVersion !== 1 || !Array.isArray(snapshot.requirements) || !Array.isArray(snapshot.candidates) ||
      analysisHash(snapshot) !== run.snapshotHash) throw new InvalidSnapshot()
  return snapshot
}

function prepareManifest(snapshot: Snapshot, expectedPairs: number) {
  const groups = buildPairGroups(snapshot.requirements, snapshot.candidates)
  if (groups.pairCount !== expectedPairs || groups.items.some(item => item.pairCount < 1)) throw new InvalidSnapshot()
  return { schemaVersion: 1, pairCount: groups.pairCount, itemGroups: groups.items }
}

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export class AnalysisJobProcessor {
  constructor(private readonly store: AnalysisStore,
    private readonly buildManifest: (snapshot: Snapshot, pairs: number) => ReturnType<typeof prepareManifest> |
      Promise<ReturnType<typeof prepareManifest>> = prepareManifest, private readonly matching?: MatchingStage) {}

  async process(dispatch: AnalysisDispatch) {
    if (!dispatch || !uuidPattern.test(dispatch.jobId) || !uuidPattern.test(dispatch.organizationId) ||
        !Number.isInteger(dispatch.attempt) || dispatch.attempt < 1 || dispatch.attempt > 3) return

    const { jobId, organizationId, attempt } = dispatch
    const token = randomUUID()
    const at = new Date()
    const claim = await this.store.inTenant(organizationId, async tx => {
      const updated = await tx.analysisJob.updateMany({
        where: { id: jobId, organizationId, attempts: attempt - 1, cancelRequestedAt: null,
          OR: [{ status: 'QUEUED', availableAt: { lte: at } }, { status: 'RUNNING', leasedUntil: { lte: at } }] },
        data: { status: 'RUNNING', stage: 'VERIFYING_SNAPSHOT', errorCode: null, attempts: attempt,
          leaseToken: token, leasedUntil: new Date(at.getTime() + 180_000), completedPairs: 0 },
      })
      if (!updated.count) return null
      return tx.analysisJob.findUniqueOrThrow({
        where: { id: jobId },
        select: { run: { select: { id: true, snapshot: true, snapshotHash: true, pairCount: true } } },
      })
    })
    if (!claim) return

    try {
      const snapshot = verifySnapshot(claim)
      if (!await this.checkpoint(dispatch, token, { stage: 'PREPARING_PAIRS' })) return
      const manifest = await this.buildManifest(snapshot, claim.run.pairCount)
      if (!this.matching) {
        await this.checkpoint(dispatch, token, {
          status: 'READY', stage: 'READY', manifest, leaseToken: null, leasedUntil: null,
        })
        return
      }
      if (!await this.checkpoint(dispatch, token, { stage: 'MATCHING', manifest })) return
      const matched = await this.matching.run({
        id: claim.run.id, organizationId, snapshot: snapshot as unknown as MatchingSnapshot, manifest,
      }, completedPairs => this.checkpoint(dispatch, token, { completedPairs, leasedUntil: new Date(Date.now() + 180_000) }))
      if (!matched) return
      await this.checkpoint(dispatch, token, {
        status: 'REVIEW_REQUIRED', stage: 'REVIEW_REQUIRED', matchingSummary: matched.summary,
        completedPairs: manifest.pairCount, leaseToken: null, leasedUntil: null,
      }, async tx => {
        if (matched.rows.length !== manifest.pairCount) throw new MatchingError('INVALID_MATCH_SCOPE')
        for (let start = 0; start < matched.rows.length; start += 100) {
          await tx.analysisMatch.createMany({ data: matched.rows.slice(start, start + 100) })
        }
      })
    } catch (error) {
      const invalid = error instanceof InvalidSnapshot
      const failed = invalid || (error instanceof MatchingError && !error.transient) || attempt >= 3
      await this.checkpoint(dispatch, token, {
        ...(failed ? { status: 'FAILED' } : { status: 'QUEUED', stage: 'QUEUED' }),
        errorCode: invalid ? 'INVALID_SNAPSHOT' : error instanceof MatchingError ? error.code : 'PROCESSING_ERROR',
        availableAt: new Date(Date.now() + 2_000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 700)),
        leaseToken: null, leasedUntil: null,
      })
    }
  }

  private checkpoint(dispatch: AnalysisDispatch, token: string, data: Prisma.AnalysisJobUpdateManyMutationInput,
    persist?: (tx: Prisma.TransactionClient) => Promise<void>) {
    const { jobId, organizationId } = dispatch
    return this.store.inTenant(organizationId, async tx => {
      const lease = { id: jobId, organizationId, status: 'RUNNING', leaseToken: token, leasedUntil: { gt: new Date() } }
      const updated = await tx.analysisJob.updateMany({ where: { ...lease, cancelRequestedAt: null }, data })
      if (updated.count) {
        await persist?.(tx)
        return true
      }
      await tx.analysisJob.updateMany({
        where: { ...lease, cancelRequestedAt: { not: null } },
        data: { status: 'CANCELLED', leaseToken: null, leasedUntil: null },
      })
      return false
    }, persist ? 80_000 : 5_000)
  }
}
