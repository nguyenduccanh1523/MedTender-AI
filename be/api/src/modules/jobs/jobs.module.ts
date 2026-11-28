import { Module } from '@nestjs/common'
import { IdentityModule } from '../identity/identity.module'
import { OrganizationsModule } from '../organizations/organizations.module'
import { JobsController } from './jobs.controller'
import { JobsService } from './jobs.service'

@Module({ imports: [IdentityModule, OrganizationsModule], controllers: [JobsController], providers: [JobsService] })
export class JobsModule {}
