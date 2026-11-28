import { Module } from '@nestjs/common'
import { DatabaseModule } from '../../database/database.module'
import { ObjectStorageModule } from '../../integrations/object-storage/object-storage.module'
import { HealthController } from './health.controller'
import { OperationsController } from './operations.controller'

@Module({ imports: [DatabaseModule, ObjectStorageModule], controllers: [HealthController, OperationsController] })
export class HealthModule {}
