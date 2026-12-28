import { PendingRegistration } from './entities/pending-registration.entity';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SessionCleanupService } from './session-cleanup.service';
import { GoogleIdentityService } from './google-identity.service';
import { LoginAlertService } from './login-alert.service';
import { UserKnownDevice } from './entities/user-known-device.entity';
import { JwtStrategy } from './strategies/jwt.strategy';
import { LocalStrategy } from './strategies/local.strategy';
import { RefreshTokenStrategy } from './strategies/refresh-token.strategy';
import { User } from '@/modules/users/entities/user.entity';
import { UserSession } from '@/modules/users/entities/user-session.entity';
import { Organization } from '@/modules/organizations/entities/organization.entity';
import { LegalDocument } from '@/modules/platform/entities/legal-document.entity';
import { AccountTypesModule } from '@/modules/account-types/account-types.module';
import { OrganizationsModule } from '@/modules/organizations/organizations.module';

import { RealtimeModule } from '../realtime/realtime.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, UserSession, UserKnownDevice, Organization, PendingRegistration, LegalDocument]),
    AccountTypesModule,
    OrganizationsModule,
    // A signup carrying ?ref= records who brought them in.
    // Its PermissionsVersionService answers /auth/me's permissionsVersion.
    RealtimeModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get('auth.jwt.secret'),
        signOptions: {
          expiresIn: configService.get('auth.jwt.expiresIn'),
        },
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LocalStrategy,
    JwtStrategy,
    RefreshTokenStrategy,
    SessionCleanupService,
    LoginAlertService,
    GoogleIdentityService,
  ],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}