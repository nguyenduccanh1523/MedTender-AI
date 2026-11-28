import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { matchStatuses } from '../matching/matching-domain'
import { reviewActions } from './review-domain'

export class ReviewNoteDto {
  @ApiPropertyOptional() reason?: string
}

export class ReviewDecisionDto {
  @ApiProperty({ enum: ['APPROVE', 'REQUEST_CHANGES'] }) decision!: string
  @ApiProperty() reviewRevision!: number
  @ApiPropertyOptional() reason?: string
}

export class OverrideSourceDto {
  @ApiProperty({ enum: ['REQUIREMENT', 'PRODUCT'] }) kind!: string
  @ApiProperty() versionId!: string
  @ApiProperty() ordinal!: number
}

export class ReviewOverrideDto {
  @ApiProperty() position!: number
  @ApiProperty({ enum: matchStatuses }) status!: string
  @ApiProperty({ type: OverrideSourceDto }) evidence!: OverrideSourceDto
  @ApiProperty() reason!: string
}

export class ReviewEventDto {
  @ApiProperty() revision!: number
  @ApiProperty({ enum: reviewActions }) action!: string
  @ApiProperty() actorName!: string
  @ApiProperty() actorRole!: string
  @ApiProperty() reason!: string
  @ApiProperty() createdAt!: Date
  @ApiProperty({ type: Number, nullable: true }) position!: number | null
  @ApiProperty({ type: String, nullable: true }) overrideStatus!: string | null
}

export class ReviewStateDto {
  @ApiProperty() reviewRevision!: number
  @ApiProperty() submitted!: boolean
  @ApiProperty() canSubmit!: boolean
  @ApiProperty() canDecide!: boolean
  @ApiProperty() canOverride!: boolean
  @ApiProperty({ type: String, nullable: true }) decisionBlock!: string | null
  @ApiProperty({ type: [ReviewEventDto] }) events!: ReviewEventDto[]
}

export class ReviewQueueEntryDto {
  @ApiProperty() runId!: string
  @ApiProperty() tenderId!: string
  @ApiProperty() tenderTitle!: string
  @ApiProperty() lotName!: string
  @ApiProperty() submittedBy!: string
  @ApiProperty() submittedAt!: Date
  @ApiProperty() pairCount!: number
}
