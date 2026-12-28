import { Body, Controller, Get, Param, Post, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Public } from '../auth/decorators/public.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { InvitationsService } from './invitations.service';
import { OrganizationMembersService } from './organization-members.service';

/**
 * Answering an invitation.
 *
 * The token routes are public on purpose: the invitee may have no account yet, or not be
 * signed in when they open the email. The token is the credential, it identifies exactly
 * one invitation, and it is cleared once answered so a link cannot be replayed.
 */
@ApiTags('invitations')
@Controller('invitations')
/**
 * Unauthenticated and addressed by a token, so it is worth a ceiling even though the
 * token itself is 192 bits: this bounds how fast anyone can hammer the endpoint, and
 * keeps a stolen link from being replayed against every organization at speed.
 */
@Throttle({ default: { limit: 20, ttl: 60000 } })
export class InvitationsController {
  constructor(
    private readonly invitations: InvitationsService,
    private readonly members: OrganizationMembersService,
  ) {}

  @Public()
  @Get(':token')
  @ApiOperation({ summary: 'What an invitation link is offering' })
  async preview(@Param('token') token: string) {
    return this.invitations.preview(token);
  }

  @Public()
  @Post(':token/accept')
  @ApiOperation({ summary: 'Accept an invitation with an existing account' })
  async accept(@Param('token') token: string) {
    return this.invitations.respond(token, true);
  }

  /**
   * Accept and create the account at the same time.
   *
   * For an invitation sent to an address with no account: the invitee supplies their own
   * name and password here rather than the inviter guessing them, and gets their own
   * workspace alongside the organization they were invited to.
   */
  @Public()
  @Post(':token/accept-new')
  @ApiOperation({ summary: 'Create an account and accept the invitation' })
  async acceptAsNewUser(
    @Param('token') token: string,
    @Body() body: { firstName: string; lastName: string; password: string },
  ) {
    return this.invitations.acceptAsNewUser(token, body);
  }

  @Public()
  @Post(':token/reject')
  @ApiOperation({ summary: 'Decline an invitation' })
  async reject(@Param('token') token: string) {
    return this.invitations.respond(token, false);
  }

  // ---- From inside the app, for someone already signed in ----

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get()
  @ApiOperation({ summary: 'Invitations waiting for your answer' })
  async listMine(@CurrentUser() user: User) {
    const pending = await this.members.findPendingForUser(user.id);

    return pending.map(invitation => ({
      id: invitation.id,
      organizationName: invitation.organization?.name ?? null,
      role: invitation.role,
      invitedAt: invitation.invitedAt,
    }));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post(':id/respond')
  @ApiOperation({ summary: 'Accept or decline an invitation from inside the app' })
  async respond(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { accepted: boolean },
    @CurrentUser() user: User,
  ) {
    return this.invitations.respondAsUser(user.id, id, body?.accepted === true);
  }
}
