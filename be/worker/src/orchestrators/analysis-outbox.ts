import { randomUUID } from 'node:crypto'
import { type AnalysisDispatch, AnalysisStore } from './analysis-store'

export class AnalysisOutboxRelay {
  constructor(private readonly store: AnalysisStore, private readonly publish: (payload: AnalysisDispatch) => Promise<unknown>) {}

  async dispatchOnce() {
    const token = randomUUID()
    const dispatches = await this.store.claimDispatches(token)
    await Promise.all(dispatches.map(async dispatch => {
      const delivered = await this.publish(dispatch).then(() => true, () => false)
      await this.store.inTenant(dispatch.organizationId, tx => tx.analysisOutbox.updateMany({
        where: { organizationId: dispatch.organizationId, jobId: dispatch.jobId, leaseToken: token },
        data: {
          ...(delivered ? { sentAt: new Date() } : {}),
          availableAt: new Date(Date.now() + (delivered ? 20_000 : 3_000)),
          leaseToken: null, leasedUntil: null,
        },
      }))
    }))
    return dispatches.length
  }
}
