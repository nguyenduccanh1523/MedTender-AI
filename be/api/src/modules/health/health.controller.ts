import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common'
import { ApiExcludeEndpoint, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger'
import { DatabaseService } from '../../database/database.service'
import { verifyMalwareScanner } from '../../integrations/malware-scanner/clamav'
import { ObjectStorageService } from '../../integrations/object-storage/object-storage.service'
import { CacheService } from '../cache/cache.service'

class HealthResponse {
  @ApiProperty({ enum: ['api'] })
  service = 'api' as const
  @ApiProperty({ enum: ['ok'] })
  status = 'ok' as const
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService, private readonly cache: CacheService,
    private readonly storage: ObjectStorageService) {}

  @Get('live')
  @ApiOkResponse({ type: HealthResponse })
  liveness(): HealthResponse {
    return new HealthResponse()
  }

  @Get('ready')
  @ApiExcludeEndpoint()
  @Header('Cache-Control', 'no-store')
  async readiness() {
    if (!/^[a-f0-9]{64}$/i.test(process.env.AUTH_JWT_SECRET ?? '')) {
      throw new ServiceUnavailableException({ status: 'unavailable', unavailable: ['session-signing'] })
    }
    const probes = [
      ['database', this.db.db.$queryRaw`SELECT 1`],
      ['redis', this.cache.verifyRedis()],
      ['storage', this.storage.verifyStorage()],
      ['scanner', verifyMalwareScanner()],
      ['ai', this.verifyAi()],
    ] as const
    const result = await Promise.allSettled(probes.map(([, check]) => check))
    const unavailable = probes.flatMap(([name], index) => result[index].status === 'rejected' ? [name] : [])
    if (unavailable.length) throw new ServiceUnavailableException({ status: 'unavailable', unavailable })
    return { status: 'ready' }
  }

  private async verifyAi() {
    if ((process.env.DOCUMENT_PARSER_TOKEN?.length ?? 0) < 32) throw new Error('Internal token is not configured')
    const response = await fetch(new URL('/internal/v1/health/ready', process.env.DOCUMENT_PARSER_ORIGIN ||
      'http://127.0.0.1:8000'), { signal: AbortSignal.timeout(2000), redirect: 'error' })
    await response.body?.cancel()
    if (!response.ok) throw new Error('AI is unavailable')
  }
}
