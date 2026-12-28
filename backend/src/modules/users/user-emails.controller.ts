import { Controller, Get, Post, Delete, Body, Param, UseGuards, ParseUUIDPipe, Request } from '@nestjs/common';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Public } from '../auth/decorators/public.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from './entities/user.entity';
import { UserEmailsService } from './user-emails.service';

class AddEmailDto {
  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  label?: string;

  /** 'primary' only changes the wording of the verification email. */
  @IsOptional()
  @IsIn(['contact', 'primary'])
  intent?: 'contact' | 'primary';
}

class SetPrimaryEmailDto {
  /** Moving the sign-in address moves the account; the password confirms it is its owner. */
  @IsString()
  @MaxLength(200)
  currentPassword: string;
}

class VerifyEmailDto {
  @IsString()
  token: string;
}

@ApiTags('user-emails')
@Controller('users/me/emails')
@UseGuards(JwtAuthGuard)
export class UserEmailsController {
  constructor(private readonly userEmails: UserEmailsService) {}

  @Get()
  @ApiOperation({ summary: 'Every email address on the signed-in account' })
  async list(@CurrentUser() user: User) {
    return this.userEmails.list(user.id);
  }

  @Post()
  @ApiOperation({ summary: 'Add an address and mail it a verification link' })
  async add(@CurrentUser() user: User, @Body() body: AddEmailDto) {
    await this.userEmails.add(user.id, body.email, {
      label: body.label,
      intent: body.intent,
    });
    // The list, not the new row: the client renders the whole set either way.
    return this.userEmails.list(user.id);
  }

  @Post(':id/resend')
  @ApiOperation({ summary: 'Send another verification link' })
  async resend(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    await this.userEmails.resend(user.id, id);
    return this.userEmails.list(user.id);
  }

  @Post(':id/primary')
  @ApiOperation({ summary: 'Make a verified address the sign-in address' })
  async setPrimary(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetPrimaryEmailDto,
    @Request() req: any,
  ) {
    const token = (req.headers?.authorization || '').replace(/^Bearer /, '') || undefined;
    return this.userEmails.setPrimary(user.id, id, body.currentPassword, token);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Detach an address that is not the sign-in address' })
  async remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.userEmails.remove(user.id, id);
  }
}

/**
 * Opening a verification link is deliberately outside the session: the link is
 * usually followed on whichever device happens to have the mailbox open, which
 * is often not the one that is signed in. The token is the whole credential.
 */
@ApiTags('user-emails')
@Controller('emails')
export class EmailVerificationController {
  constructor(private readonly userEmails: UserEmailsService) {}

  @Public()
  @Post('verify')
  @ApiOperation({ summary: 'Confirm an address from its emailed link' })
  async verify(@Body() body: VerifyEmailDto) {
    const result = await this.userEmails.verify(body.token);
    return {
      ...result,
      message: result.isPrimary
        ? 'Your sign-in address is confirmed.'
        : 'This address is confirmed and added to your account.',
    };
  }
}
