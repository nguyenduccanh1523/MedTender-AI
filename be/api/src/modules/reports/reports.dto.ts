import { ApiProperty } from '@nestjs/swagger'
import { reportFormats, reportKinds, reportStatuses } from './report-domain'

export class ExportInputDto {
  @ApiProperty({ enum: reportFormats }) format!: string
  @ApiProperty({ enum: reportKinds }) kind!: string
}

export class ReportExportDto {
  @ApiProperty() id!: string
  @ApiProperty({ enum: reportFormats }) format!: string
  @ApiProperty({ enum: reportKinds }) kind!: string
  @ApiProperty({ enum: reportStatuses }) status!: string
  @ApiProperty() reviewRevision!: number
  @ApiProperty() createdAt!: Date
  @ApiProperty({ type: String, nullable: true }) downloadUrl!: string | null
  @ApiProperty({ type: String, nullable: true }) errorCode!: string | null
}

export class ReportsDto {
  @ApiProperty({ type: [ReportExportDto] }) exports!: ReportExportDto[]
  @ApiProperty() canDraft!: boolean
  @ApiProperty() canApproved!: boolean
}
