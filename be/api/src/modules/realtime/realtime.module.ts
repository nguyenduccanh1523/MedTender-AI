import { Controller, Get, Header, Module, type OnModuleDestroy, Param, Req, Sse, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { catchError, concat, EMPTY, exhaustMap, map, of, ReplaySubject, takeUntil, timer } from 'rxjs'
import { AnalysisModule } from '../analysis/analysis.module'
import { AnalysisService } from '../analysis/analysis.service'
import { AnalysisDashboardDto } from '../analysis/analysis.dto'
import { IdentityModule } from '../identity/identity.module'
import { SessionGuard, type IdentityRequest } from '../identity/presentation/http/guards/session.guard'
import { accessCookie } from '../identity/presentation/http/session-cookies'

@ApiTags('analysis')
@ApiCookieAuth(accessCookie)
@UseGuards(SessionGuard)
@Controller('api/v1/organizations/:slug')
class AnalysisEventsController implements OnModuleDestroy {
  private readonly shutdown = new ReplaySubject<void>(1)

  constructor(private readonly analyses: AnalysisService) {}

  onModuleDestroy() {
    this.shutdown.next()
    this.shutdown.complete()
  }

  @Get('analysis-dashboard')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AnalysisDashboardDto })
  dashboard(@Req() req: IdentityRequest, @Param('slug') slug: string) {
    return this.analyses.dashboard(req.identity.id, slug)
  }

  @Sse('analysis-events')
  async events(@Req() req: IdentityRequest, @Param('slug') slug: string) {
    const dashboard = () => this.analyses.dashboard(req.identity.id, slug)
    let previous = JSON.stringify(await dashboard())
    return concat(of({ type: 'changed', data: {} }), timer(5_000, 5_000).pipe(
      exhaustMap(dashboard),
      map(current => {
        const signature = JSON.stringify(current)
        const type = signature === previous ? 'heartbeat' : 'changed'
        previous = signature
        return { type, data: {} }
      }),
      catchError(() => EMPTY),
      takeUntil(timer(55_000)),
    )).pipe(takeUntil(this.shutdown))
  }
}

@Module({ imports: [IdentityModule, AnalysisModule], controllers: [AnalysisEventsController] })
export class RealtimeModule {}
