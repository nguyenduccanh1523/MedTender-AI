import { Module } from '@nestjs/common'
import { IdentityModule } from '../identity/identity.module'
import { OrganizationsModule } from '../organizations/organizations.module'
import { AnalysisController } from './analysis.controller'
import { AnalysisService } from './analysis.service'

@Module({
  imports: [IdentityModule, OrganizationsModule],
  controllers: [AnalysisController],
  providers: [AnalysisService],
  exports: [AnalysisService],
})
export class AnalysisModule {}
