import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common'
import { Queue, Worker } from 'bullmq'
import Redis from 'ioredis'
import { createPrismaClient } from '../../../api/src/database/prisma-client'
import { MatchingStage } from '../stages/matching.stage'
import { createQueueConnection } from '../queues/queue-connection'
import { AnalysisOutboxRelay } from './analysis-outbox'
import { AnalysisJobProcessor } from './analysis-processor'
import { analysisQueueName, AnalysisStore, type AnalysisDispatch } from './analysis-store'

@Injectable()
export class AnalysisOrchestrator implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AnalysisOrchestrator.name)
  private database?: ReturnType<typeof createPrismaClient>
  private queue?: Queue<AnalysisDispatch>
  private consumer?: Worker<AnalysisDispatch>
  private consumerRedis?: Redis
  private publisherRedis?: Redis
  private relay?: AnalysisOutboxRelay
  private timer?: NodeJS.Timeout
  private inFlight?: Promise<void>
  private stopping = false

  onApplicationBootstrap() {
    const databaseUrl = process.env.DATABASE_URL
    const redisUrl = process.env.REDIS_URL
    if (!databaseUrl || !redisUrl) {
      this.logger.warn('Analysis worker needs DATABASE_URL and REDIS_URL. Jobs stay queued.')
      return
    }
    this.database = createPrismaClient(databaseUrl, 3)
    const store = new AnalysisStore(this.database, new URL(databaseUrl).searchParams.get('schema') ?? 'public')
    this.publisherRedis = new Redis(redisUrl, {
      enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 4_000, connectTimeout: 5_000,
    })
    this.publisherRedis.on('error', () => undefined)
    this.consumerRedis = createQueueConnection(redisUrl)
    this.consumerRedis.on('error', () => undefined)
    this.queue = new Queue<AnalysisDispatch>(analysisQueueName, { connection: this.publisherRedis })
    this.queue.on('error', () => undefined)
    const processor = new AnalysisJobProcessor(store, undefined, new MatchingStage(store))
    this.consumer = new Worker<AnalysisDispatch>(analysisQueueName, job => processor.process(job.data), {
      connection: this.consumerRedis, concurrency: 2,
    })
    this.consumer.on('error', () => undefined)
    this.consumer.on('failed', () => this.logger.warn('Analysis delivery failed. PostgreSQL will recover the job.'))

    this.relay = new AnalysisOutboxRelay(store, payload => this.queue!.add('prepare-pairs', payload, {
      jobId: `${payload.jobId}-${payload.attempt}`, removeOnComplete: true, removeOnFail: true,
    }))
    this.schedule(0)
  }

  async onApplicationShutdown() {
    this.stopping = true
    clearTimeout(this.timer)
    await this.inFlight
    await this.consumer?.close()
    await this.queue?.close()
    this.consumerRedis?.disconnect()
    this.publisherRedis?.disconnect()
    await this.database?.$disconnect()
  }

  private schedule(interval: number) {
    if (this.stopping) return
    this.timer = setTimeout(() => {
      this.inFlight = this.relay!.dispatchOnce().then(
        count => this.schedule(count ? 100 : 1_500),
        () => {
          this.logger.warn('Analysis outbox database is temporarily unavailable.')
          this.schedule(5_000)
        },
      )
    }, interval)
  }
}
