import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, StreamableFile, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { WebMutationGuard } from '../../common/http/web-mutation.guard'
import { SessionGuard, type IdentityRequest } from '../identity/presentation/http/guards/session.guard'
import { accessCookie } from '../identity/presentation/http/session-cookies'
import { ExportInputDto, ReportExportDto, ReportsDto } from './reports.dto'
import { ReportsService } from './reports.service'

@ApiTags('reports')
@ApiCookieAuth(accessCookie)
@UseGuards(SessionGuard)
@Controller('api/v1/organizations/:slug/tenders/:tenderId/analyses/:runId/exports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: ReportsDto })
  list(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string) {
    return this.reports.list(req.identity.id, { slug, tenderId, runId })
  }

  @Post()
  @HttpCode(200)
  @UseGuards(WebMutationGuard)
  @ApiOkResponse({ type: ReportExportDto })
  create(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string, @Body() body: ExportInputDto) {
    return this.reports.create(req.identity, { slug, tenderId, runId }, body)
  }

  @Get(':exportId/download')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async download(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string, @Param('exportId', ParseUUIDPipe) exportId: string) {
    const file = await this.reports.download(req.identity.id, { slug, tenderId, runId }, exportId)
    return new StreamableFile(file.content, { type: file.mime, disposition: `attachment; filename="${file.filename}"` })
  }
}
