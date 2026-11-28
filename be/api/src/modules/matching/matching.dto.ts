import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { matchReasons, matchStatuses } from './matching-domain'

export class EvidenceReferenceDto {
  @ApiProperty() documentId!: string
  @ApiProperty() versionId!: string
  @ApiProperty() title!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty() ordinal!: number
  @ApiProperty() unitIndex!: number
  @ApiProperty({ type: 'object', additionalProperties: true }) locator!: Record<string, unknown>
  @ApiProperty() quote!: string
}

export class ProductEvidenceDto extends EvidenceReferenceDto {
  @ApiProperty() specId!: string
}

export class MatchTraceDto {
  @ApiProperty() index!: number
  @ApiPropertyOptional() attribute?: string
  @ApiProperty({ enum: matchStatuses }) status!: string
  @ApiProperty({ enum: matchReasons }) reason!: string
  @ApiProperty({ type: String, nullable: true }) comparison!: string | null
  @ApiProperty({ type: [String] }) specIds!: string[]
}

export class ReviewedMatchDto {
  @ApiProperty({ enum: matchStatuses }) status!: string
  @ApiProperty() reason!: string
  @ApiProperty() actorName!: string
  @ApiProperty({ type: EvidenceReferenceDto }) evidence!: EvidenceReferenceDto
}

export class MatchRowDto {
  @ApiProperty() position!: number
  @ApiProperty() itemId!: string
  @ApiProperty() itemNo!: string
  @ApiProperty() itemName!: string
  @ApiProperty() requirementId!: string
  @ApiProperty() requirementNo!: number
  @ApiProperty() requirementRevision!: number
  @ApiProperty() requirementText!: string
  @ApiProperty() productVersionId!: string
  @ApiProperty() productName!: string
  @ApiProperty() productVersionLabel!: string
  @ApiProperty() sku!: string
  @ApiProperty() modelCode!: string
  @ApiProperty({ enum: matchStatuses }) status!: string
  @ApiProperty({ enum: matchReasons }) reason!: string
  @ApiProperty({ type: [MatchTraceDto] }) trace!: MatchTraceDto[]
  @ApiProperty({ type: [EvidenceReferenceDto] }) requirementEvidence!: EvidenceReferenceDto[]
  @ApiProperty({ type: [ProductEvidenceDto] }) productEvidence!: ProductEvidenceDto[]
  @ApiPropertyOptional({ type: ReviewedMatchDto }) review?: ReviewedMatchDto
}

export class MatchSummaryDto {
  @ApiProperty() engine!: string
  @ApiProperty() PASS!: number
  @ApiProperty() FAIL!: number
  @ApiProperty() UNKNOWN!: number
  @ApiProperty() NEEDS_REVIEW!: number
  @ApiProperty({ enum: ['POLICY_BLOCKED_EXTERNAL_AI', 'NO_APPROVED_PROVIDER'] }) externalPolicy!: string
}

export class MatchPageDto {
  @ApiProperty({ type: [MatchRowDto] }) rows!: MatchRowDto[]
  @ApiProperty({ type: MatchSummaryDto }) summary!: MatchSummaryDto
  @ApiProperty({ type: Number, nullable: true }) nextCursor!: number | null
  @ApiProperty() total!: number
}
