import {
  BadRequestException, Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Req, UseGuards,
} from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger'
import { WebMutationGuard } from '../../common/http/web-mutation.guard'
import { accessCookie } from '../identity/presentation/http/session-cookies'
import { SessionGuard, type IdentityRequest } from '../identity/presentation/http/guards/session.guard'
import {
  CorrectionDto, CorrectionInputDto, ExtractionInputDto, MappingPreviewDto, RunDetailDto, RunSummaryDto, uuid,
} from './extraction.dto'
import { ExtractionService } from './extraction.service'

@ApiTags('extraction')
@ApiCookieAuth(accessCookie)
@UseGuards(SessionGuard)
@Controller('api/v1/organizations/:slug/tenders/:tenderId/extractions')
export class ExtractionController {
  constructor(private readonly extractions: ExtractionService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiQuery({ name: 'lotId', required: false })
  @ApiOkResponse({ type: [RunSummaryDto] })
  list(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Query('lotId') lotId?: string) {
    return this.extractions.list(req.identity.id, slug, tenderId, lotId === undefined ? undefined : uuid(lotId, 'Lot'))
  }

  @Post('mapping-preview')
  @UseGuards(WebMutationGuard)
  @ApiOkResponse({ type: MappingPreviewDto })
  preview(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Body() body: ExtractionInputDto) {
    return this.extractions.preview(req.identity.id, slug, tenderId, body)
  }

  @Post()
  @UseGuards(WebMutationGuard)
  @ApiOkResponse({ type: RunSummaryDto })
  create(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Body() body: ExtractionInputDto) {
    return this.extractions.create(req.identity.id, slug, tenderId, body)
  }

  @Get(':runId')
  @Header('Cache-Control', 'no-store')
  @ApiQuery({ name: 'after', required: false })
  @ApiOkResponse({ type: RunDetailDto })
  detail(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Param('runId', ParseUUIDPipe) runId: string,
    @Query('after') after?: string) {
    if (after !== undefined && !/^\d{1,4}$/.test(after)) throw new BadRequestException('Vị trí checklist không hợp lệ.')
    return this.extractions.detail(req.identity.id, slug, tenderId, runId, Number(after ?? 0))
  }

  @Post(':runId/requirements/:requirementId/corrections')
  @UseGuards(WebMutationGuard)
  @ApiOkResponse({ type: CorrectionDto })
  correct(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Param('runId', ParseUUIDPipe) runId: string,
    @Param('requirementId', ParseUUIDPipe) requirementId: string, @Body() body: CorrectionInputDto) {
    return this.extractions.correct(req.identity.id, slug, tenderId, runId, requirementId, body)
  }

  @Get(':runId/requirements/:requirementId/corrections')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [CorrectionDto] })
  history(@Req() req: IdentityRequest, @Param('slug') slug: string,
    @Param('tenderId', ParseUUIDPipe) tenderId: string, @Param('runId', ParseUUIDPipe) runId: string,
    @Param('requirementId', ParseUUIDPipe) requirementId: string) {
    return this.extractions.history(req.identity.id, slug, tenderId, runId, requirementId)
  }
}
