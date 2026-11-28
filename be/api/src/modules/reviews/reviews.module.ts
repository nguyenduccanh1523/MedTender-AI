import { Module } from '@nestjs/common'
import { IdentityModule } from '../identity/identity.module'
import { OrganizationsModule } from '../organizations/organizations.module'
import { ReviewsController } from './reviews.controller'
import { ReviewsService } from './reviews.service'

@Module({ imports: [IdentityModule, OrganizationsModule], controllers: [ReviewsController], providers: [ReviewsService] })
export class ReviewsModule {}
