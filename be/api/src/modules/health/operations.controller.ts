import { Controller, Get, Header, Headers, NotFoundException } from '@nestjs/common'
import { ApiExcludeController } from '@nestjs/swagger'
import { timingSafeEqual } from 'node:crypto'
import { DatabaseService } from '../../database/database.service'
import { Prisma } from '../../database/generated/client'
import { CacheService } from '../cache/cache.service'
import { httpMetrics } from './http-metrics'

function authorized(value: string | undefined) {
  const token = process.env.OPERATIONS_TOKEN
  if (!token || token.length < 32 || !value) return false
  const received = Buffer.from(value)
  const expected = Buffer.from(`Bearer ${token}`)
  return received.length === expected.length && timingSafeEqual(received, expected)
}

@ApiExcludeController()
@Controller('internal')
export class OperationsController {
  constructor(private readonly database: DatabaseService, private readonly cache: CacheService) {}

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async metrics(@Headers('authorization') authorization?: string) {
    if (!authorized(authorization)) throw new NotFoundException()
    const schema = new URL(process.env.DATABASE_URL!).searchParams.get('schema') ?? 'public'
    const namespace = Prisma.raw(`"${schema.replaceAll('"', '""')}"`)
    const [jobs, depth] = await Promise.allSettled([
      this.database.db.$queryRaw<{ kind: string; state: string; value: bigint }[]>`
        SELECT * FROM ${namespace}.pilot_job_metrics()
      `,
      this.cache.queueDepth('bull:medtender-analysis-v1:wait'),
    ])
    return [
      ...httpMetrics(),
      '# TYPE medtender_job_records gauge',
      ...(jobs.status === 'fulfilled' ? jobs.value.map(row =>
        `medtender_job_records{kind="${row.kind}",state="${row.state}"} ${row.value}`) : []),
      '# TYPE medtender_redis_queue_waiting gauge',
      ...(depth.status === 'fulfilled' ? [`medtender_redis_queue_waiting{queue="analysis"} ${depth.value}`] : []),
      `medtender_operations_dependency_up{dependency="postgres"} ${Number(jobs.status === 'fulfilled')}`,
      `medtender_operations_dependency_up{dependency="redis"} ${Number(depth.status === 'fulfilled')}`,
      ...(process.env.MEDTENDER_PILOT === '1' ? [
        '# External AI is blocked in pilot; no paid provider calls are enabled.',
        'medtender_ai_external_cost_usd_total 0',
      ] : []),
      '',
    ].join('\n')
  }
}
