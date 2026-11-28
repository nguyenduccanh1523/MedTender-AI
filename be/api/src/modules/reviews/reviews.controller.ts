import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { WebMutationGuard } from '../../common/http/web-mutation.guard'
import { SessionGuard, type IdentityRequest } from '../identity/presentation/http/guards/session.guard'
import { accessCookie } from '../identity/presentation/http/session-cookies'
import { ReviewDecisionDto, ReviewNoteDto, ReviewOverrideDto, ReviewQueueEntryDto, ReviewStateDto } from './reviews.dto'
import { ReviewsService } from './reviews.service'

@ApiTags('reviews')
@ApiCookieAuth(accessCookie)
@UseGuards(SessionGuard)
@Controller('api/v1/organizations/:slug')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('review-queue')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [ReviewQueueEntryDto] })
  queue(@Req() req: IdentityRequest, @Param('slug') slug: string) {
    return this.reviews.queue(req.identity.id, slug)
  }

  @Get('tenders/:tenderId/analyses/:runId/reviews')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: ReviewStateDto })
  read(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string) {
    return this.reviews.read({ user: req.identity, slug, tenderId, runId })
  }

  @Post('tenders/:tenderId/analyses/:runId/submit-review')
  @UseGuards(WebMutationGuard)
  @HttpCode(200)
  @ApiOkResponse({ type: ReviewStateDto })
  submit(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string, @Body() body: ReviewNoteDto) {
    return this.reviews.submit({ user: req.identity, slug, tenderId, runId }, body)
  }

  @Post('tenders/:tenderId/analyses/:runId/reviews')
  @UseGuards(WebMutationGuard)
  @HttpCode(200)
  @ApiOkResponse({ type: ReviewStateDto })
  decide(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string, @Body() body: ReviewDecisionDto) {
    return this.reviews.decide({ user: req.identity, slug, tenderId, runId }, body)
  }

  @Post('tenders/:tenderId/analyses/:runId/review-overrides')
  @UseGuards(WebMutationGuard)
  @HttpCode(200)
  @ApiOkResponse({ type: ReviewStateDto })
  override(@Req() req: IdentityRequest, @Param('slug') slug: string, @Param('tenderId', ParseUUIDPipe) tenderId: string,
    @Param('runId', ParseUUIDPipe) runId: string, @Body() body: ReviewOverrideDto) {
    return this.reviews.override({ user: req.identity, slug, tenderId, runId }, body)
  }
}
