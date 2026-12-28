import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BootstrapService } from './bootstrap.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

/**
 * One call that returns everything a client needs to draw its first screen.
 *
 * Mounted at `/me` rather than under a feature, because it belongs to no feature:
 * it is the session's own summary, and every client asks for it before it asks
 * for anything else.
 */
@ApiTags('bootstrap')
@Controller('me')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class BootstrapController {
  constructor(private readonly service: BootstrapService) {}

  @Get('bootstrap')
  @ApiOperation({
    summary: 'User, organization, memberships, permissions, sidebar, plan and credits',
  })
  bootstrap(@CurrentUser() user: User) {
    return this.service.bootstrap(user.id);
  }
}
