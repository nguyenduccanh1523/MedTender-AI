import {
  BadRequestException, ConflictException, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Query, Req, UseGuards,
} from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger'
import { runAccess, uuidInput } from '../analysis/analysis-domain'
import { SessionGuard, type IdentityRequest } from '../identity/presentation/http/guards/session.guard'
import { accessCookie } from '../identity/presentation/http/session-cookies'
import { OrganizationsService } from '../organizations/application/organizations.service'
import { assertAnalysisSourcesAvailable, matchReadyStatuses } from '../reviews/review-domain'
import { matchStatuses, type MatchPayload, type MatchStatus, type MatchSummary } from './matching-domain'
import { MatchPageDto } from './matching.dto'

@ApiTags('matching')
@ApiCookieAuth(accessCookie)
@UseGuards(SessionGuard)
@Controller('api/v1/organizations/:slug/tenders/:tenderId/analyses/:runId/matches')
export class MatchingController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiQuery({ name: 'status', required: false, enum: matchStatuses })
  @ApiQuery({ name: 'itemId', required: false })
  @ApiQuery({ name: 'productVersionId', required: false })
  @ApiQuery({ name: 'after', required: false, type: Number })
  @ApiOkResponse({ type: MatchPageDto })
  list(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string, @Query('after') after?: string, @Query('status') status?: MatchStatus,
    @Query('itemId') itemId?: string, @Query('productVersionId') productVersionId?: string) {
    if (after !== undefined && (typeof after !== 'string' || !/^\d{1,5}$/.test(after) || Number(after) > 10_000)) {
      throw new BadRequestException('Vị trí phân trang không hợp lệ.')
    }
    if (status !== undefined && !matchStatuses.includes(status)) throw new BadRequestException('Trạng thái không hợp lệ.')
    const item = itemId === undefined ? undefined : uuidInput(itemId, 'Dòng hàng')
    const product = productVersionId === undefined ? undefined : uuidInput(productVersionId, 'Phiên bản sản phẩm')
    return this.organizations.withWorkspace(req.identity.id, slug, async (tx, organizationId, role) => {
      const run = await tx.analysisRun.findFirst({
        where: { ...runAccess(organizationId, role), id: runId, tenderId },
        select: { pairCount: true, job: { select: { status: true, matchingSummary: true, reviewRevision: true } } },
      })
      if (!run) throw new NotFoundException('Không tìm thấy lần phân tích.')
      if (!run.job?.matchingSummary || !matchReadyStatuses.some(status => status === run.job!.status)) {
        throw new ConflictException('Bộ kết quả đối chiếu chưa sẵn sàng.')
      }
      await assertAnalysisSourcesAvailable(tx, organizationId, runId)
      const found = await tx.analysisMatch.findMany({
        where: { organizationId, runId, status, itemId: item, productVersionId: product, position: { gt: Number(after ?? 0) } },
        orderBy: { position: 'asc' }, take: 26,
        select: { position: true, itemId: true, productVersionId: true, requirementId: true, status: true, payload: true },
      })
      const page = found.slice(0, 25)
      const overrides = await tx.analysisReviewEvent.findMany({
        where: { organizationId, runId, action: 'OVERRIDDEN', position: { in: page.map(row => row.position) },
          revision: { lte: run.job.reviewRevision } },
        orderBy: { revision: 'desc' }, distinct: ['position'],
        select: { position: true, overrideStatus: true, reason: true, actorName: true, evidence: true },
      })
      const overrideByPosition = new Map(overrides.map(event => [event.position, event]))
      const rows = page.map(({ payload, ...row }) => {
        const override = overrideByPosition.get(row.position)
        return { ...row, ...payload as unknown as MatchPayload, ...(override ? {
          review: { status: override.overrideStatus, reason: override.reason, actorName: override.actorName, evidence: override.evidence },
        } : {}) }
      })
      return {
        total: run.pairCount, summary: run.job.matchingSummary as unknown as MatchSummary,
        rows, nextCursor: found.length > 25 ? rows[rows.length - 1].position : null,
      }
    })
  }
}
