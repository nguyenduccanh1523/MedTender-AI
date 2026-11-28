import { Module } from '@nestjs/common'
import { IdentityModule } from '../identity/identity.module'
import { OrganizationsModule } from '../organizations/organizations.module'
import { MatchingController } from './matching.controller'

@Module({ imports: [IdentityModule, OrganizationsModule], controllers: [MatchingController] })
export class MatchingModule {}
