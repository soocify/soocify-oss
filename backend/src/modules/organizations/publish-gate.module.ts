import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Organization } from './entities/organization.entity';
import { PublishGateService } from './publish-gate.service';

@Module({
  imports: [TypeOrmModule.forFeature([Organization])],
  providers: [PublishGateService],
  exports: [PublishGateService],
})
export class PublishGateModule {}
