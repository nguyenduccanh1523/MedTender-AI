import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { jobStages, jobStatuses } from './analysis-domain'

export class AnalysisCandidateInputDto {
  @ApiProperty({ format: 'uuid' }) itemId!: string
  @ApiProperty({ format: 'uuid' }) productVersionId!: string
}

export class AnalysisInputDto {
  @ApiProperty({ format: 'uuid' }) lotId!: string
  @ApiProperty({ format: 'uuid' }) extractionRunId!: string
  @ApiPropertyOptional({ format: 'uuid' }) parentRunId?: string
  @ApiProperty({ type: [AnalysisCandidateInputDto] }) candidates!: AnalysisCandidateInputDto[]
}

export class CreateAnalysisDto extends AnalysisInputDto {
  @ApiProperty() previewHash!: string
}

export class CatalogVersionOptionDto {
  @ApiProperty() id!: string
  @ApiProperty() productName!: string
  @ApiProperty() sku!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty() modelCode!: string
}

export class ChecklistOptionDto {
  @ApiProperty() id!: string
  @ApiProperty() lotId!: string
  @ApiProperty() documentTitle!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty() total!: number
}

export class AnalysisOptionsDto {
  @ApiProperty({ type: [ChecklistOptionDto] }) checklists!: ChecklistOptionDto[]
  @ApiProperty({ type: [CatalogVersionOptionDto] }) versions!: CatalogVersionOptionDto[]
}

export class AnalysisPairItemDto {
  @ApiProperty() itemId!: string
  @ApiProperty() itemNo!: string
  @ApiProperty() itemName!: string
  @ApiProperty() candidateCount!: number
  @ApiProperty() requirementCount!: number
  @ApiProperty() pairCount!: number
  @ApiProperty({ type: [CatalogVersionOptionDto] }) candidateVersions!: CatalogVersionOptionDto[]
}

export class AnalysisLimitsDto {
  @ApiProperty() perItem!: number
  @ApiProperty() candidates!: number
  @ApiProperty() pairs!: number
  @ApiProperty() requirements!: number
}

export class AnalysisPreviewDto {
  @ApiProperty() previewHash!: string
  @ApiProperty() pairCount!: number
  @ApiProperty() commonCount!: number
  @ApiProperty() candidateCount!: number
  @ApiProperty() documentTitle!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty({ type: [AnalysisPairItemDto] }) items!: AnalysisPairItemDto[]
  @ApiProperty({ type: AnalysisLimitsDto }) limits!: AnalysisLimitsDto
}

export class AnalysisJobDto {
  @ApiProperty() id!: string
  @ApiProperty() runId!: string
  @ApiProperty({ enum: jobStatuses }) status!: string
  @ApiProperty({ enum: jobStages }) stage!: string
  @ApiProperty() attempts!: number
  @ApiProperty() completedPairs!: number
  @ApiProperty() cancelRequested!: boolean
  @ApiProperty({ type: String, nullable: true }) errorCode!: string | null
  @ApiProperty() updatedAt!: Date
}

export class AnalysisRunDto {
  @ApiProperty() id!: string
  @ApiProperty() tenderId!: string
  @ApiProperty() lotId!: string
  @ApiProperty() lotCode!: string
  @ApiProperty() lotName!: string
  @ApiProperty() extractionRunId!: string
  @ApiProperty() pairCount!: number
  @ApiProperty() candidateCount!: number
  @ApiPropertyOptional({ type: String, nullable: true }) parentRunId?: string | null
  @ApiProperty() canCancel!: boolean
  @ApiProperty() createdAt!: Date
  @ApiProperty({ type: AnalysisJobDto }) job!: AnalysisJobDto
}

export class AnalysisDetailDto extends AnalysisRunDto {
  @ApiProperty() documentTitle!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty() documentCount!: number
  @ApiProperty({ type: [AnalysisPairItemDto] }) items!: AnalysisPairItemDto[]
}

export class AnalysisDashboardDto {
  @ApiProperty() tenders!: number
  @ApiProperty() runs!: number
  @ApiProperty() active!: number
  @ApiProperty() failed!: number
  @ApiProperty() ready!: number
  @ApiProperty() pendingReview!: number
  @ApiPropertyOptional({ type: String, nullable: true }) lastActivity!: string | null
}
