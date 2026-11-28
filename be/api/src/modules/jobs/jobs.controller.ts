import { Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { WebMutationGuard } from '../../common/http/web-mutation.guard'
import { AnalysisJobDto } from '../analysis/analysis.dto'
import { accessCookie } from '../identity/presentation/http/session-cookies'
import { SessionGuard, type IdentityRequest } from '../identity/presentation/http/guards/session.guard'
import { JobsService } from './jobs.service'

@ApiTags('jobs')
@ApiCookieAuth(accessCookie)
@UseGuards(SessionGuard)
@Controller('api/v1/organizations/:slug/jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get(':jobId')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AnalysisJobDto })
  get(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.jobs.get(req.identity.id, slug, jobId)
  }

  @Post(':jobId/cancel')
  @HttpCode(200)
  @UseGuards(WebMutationGuard)
  @ApiOkResponse({ type: AnalysisJobDto })
  cancel(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.jobs.cancel(req.identity.id, slug, jobId)
  }
}
