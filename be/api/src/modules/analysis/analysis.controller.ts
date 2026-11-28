import { Body, Controller, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger'
import { WebMutationGuard } from '../../common/http/web-mutation.guard'
import { accessCookie } from '../identity/presentation/http/session-cookies'
import { SessionGuard, type IdentityRequest } from '../identity/presentation/http/guards/session.guard'
import { uuidInput } from './analysis-domain'
import { AnalysisDetailDto, AnalysisInputDto, AnalysisOptionsDto, AnalysisPreviewDto, AnalysisRunDto, CreateAnalysisDto } from './analysis.dto'
import { AnalysisService } from './analysis.service'

@ApiTags('analysis')
@ApiCookieAuth(accessCookie)
@UseGuards(SessionGuard)
@Controller('api/v1/organizations/:slug/tenders/:tenderId/analyses')
export class AnalysisController {
  constructor(private readonly analyses: AnalysisService) {}

  @Get('options')
  @Header('Cache-Control', 'no-store')
  @ApiQuery({ name: 'lotId', required: false })
  @ApiQuery({ name: 'q', required: false })
  @ApiOkResponse({ type: AnalysisOptionsDto })
  options(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Query('lotId') lotId?: string, @Query('q') query?: string) {
    return this.analyses.options(req.identity.id, slug, tenderId,
      lotId === undefined ? undefined : uuidInput(lotId, 'Lot'), typeof query === 'string' ? query : '')
  }

  @Post('preview')
  @HttpCode(200)
  @UseGuards(WebMutationGuard)
  @ApiOkResponse({ type: AnalysisPreviewDto })
  preview(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Body() body: AnalysisInputDto) {
    return this.analyses.preview(req.identity.id, slug, tenderId, body)
  }

  @Post()
  @HttpCode(200)
  @UseGuards(WebMutationGuard)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOkResponse({ type: AnalysisRunDto })
  create(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Body() body: CreateAnalysisDto, @Headers('idempotency-key') key: string) {
    return this.analyses.create(req.identity.id, slug, tenderId, body, key)
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [AnalysisRunDto] })
  list(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string) {
    return this.analyses.list(req.identity.id, slug, tenderId)
  }

  @Get(':runId')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AnalysisDetailDto })
  detail(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Param('runId', ParseUUIDPipe) runId: string) {
    return this.analyses.detail(req.identity.id, slug, tenderId, runId)
  }
}
