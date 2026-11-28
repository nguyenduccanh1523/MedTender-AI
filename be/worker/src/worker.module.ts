import { Module } from '@nestjs/common'

import { ReportExportStage } from './processors/report-export.processor'
import { AnalysisOrchestrator } from './orchestrators/analysis-orchestrator'
import { QueueConnectionService } from './queues/queue-connection.service'

import { ExtractRequirementsStage } from './stages/extract-requirements.stage'
import { ParseDocumentStage } from './stages/parse-document.stage'

@Module({ providers: [QueueConnectionService, ParseDocumentStage, ExtractRequirementsStage, AnalysisOrchestrator, ReportExportStage] })
export class WorkerModule {}
