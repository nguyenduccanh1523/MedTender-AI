import { Module } from '@nestjs/common'
import { IdentityModule } from '../identity/identity.module'
import { OrganizationsModule } from '../organizations/organizations.module'
import { ExtractionController } from './extraction.controller'
import { ExtractionService } from './extraction.service'

@Module({
  imports: [IdentityModule, OrganizationsModule],
  controllers: [ExtractionController],
  providers: [ExtractionService],
})
export class ExtractionModule {}
