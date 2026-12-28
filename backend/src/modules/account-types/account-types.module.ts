import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountTypesController } from './account-types.controller';
import { AccountTypesService } from './account-types.service';
import { AccountTypeDefinition } from './entities/account-type-definition.entity';
import { Organization } from '../organizations/entities/organization.entity';

@Module({
  imports: [TypeOrmModule.forFeature([AccountTypeDefinition, Organization])],
  controllers: [AccountTypesController],
  providers: [AccountTypesService],
  exports: [AccountTypesService],
})
export class AccountTypesModule {}
