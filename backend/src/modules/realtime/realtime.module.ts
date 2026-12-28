import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { RealtimeGateway } from './realtime.gateway';
import { PermissionsVersionService } from './permissions-version.service';
import { OrgChangesListener } from './org-changes.listener';

@Module({
  imports: [
    ConfigModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get('auth.jwt.secret'),
      }),
      inject: [ConfigService],
    }),
  ],
  providers: [RealtimeGateway, PermissionsVersionService, OrgChangesListener],
  exports: [RealtimeGateway, PermissionsVersionService],
})
export class RealtimeModule {}
