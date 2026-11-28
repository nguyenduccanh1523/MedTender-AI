import { Module } from '@nestjs/common'

import { HealthModule } from './modules/health/health.module'
import { IdentityModule } from './modules/identity/identity.module'
import { OrganizationsModule } from './modules/organizations/organizations.module'
import { ProvisioningModule } from './modules/provisioning/provisioning.module'
import { TendersModule } from './modules/tenders/tenders.module'
import { CatalogModule } from './modules/catalog/catalog.module'
import { ExtractionModule } from './modules/extraction/extraction.module'
import { DocumentsModule } from './modules/documents/documents.module'
import { ObjectStorageModule } from './integrations/object-storage/object-storage.module'
import { TurnstileModule } from './integrations/turnstile/turnstile.module'
import { AiPoliciesModule } from './modules/ai-policies/ai-policies.module'
import { AnalysisModule } from './modules/analysis/analysis.module'
import { JobsModule } from './modules/jobs/jobs.module'
import { ReportsModule } from './modules/reports/reports.module'
import { ReviewsModule } from './modules/reviews/reviews.module'
import { MatchingModule } from './modules/matching/matching.module'
import { RealtimeModule } from './modules/realtime/realtime.module'
import { CacheModule } from './modules/cache/cache.module'

@Module({
  imports: [
    CacheModule,
    HealthModule,
    ObjectStorageModule,
    TurnstileModule,
    AiPoliciesModule,
    IdentityModule,
    OrganizationsModule,
    ProvisioningModule,
    TendersModule,
    CatalogModule,
    DocumentsModule,
    ExtractionModule,
    AnalysisModule,
    JobsModule,
    RealtimeModule,
    MatchingModule,
    ReviewsModule,
    ReportsModule,
  ],
})
export class AppModule {}
