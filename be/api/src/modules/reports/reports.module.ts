import { Module } from '@nestjs/common'
import { ObjectStorageModule } from '../../integrations/object-storage/object-storage.module'
import { IdentityModule } from '../identity/identity.module'
import { OrganizationsModule } from '../organizations/organizations.module'
import { ReportsController } from './reports.controller'
import { ReportsService } from './reports.service'

@Module({ imports: [IdentityModule, OrganizationsModule, ObjectStorageModule], controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}
