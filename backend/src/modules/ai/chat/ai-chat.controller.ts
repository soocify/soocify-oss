import { Body, Controller, Get, Param, Post, UseGuards, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { User } from '../../users/entities/user.entity';
import { AiChatService } from './ai-chat.service';
import { SendChatMessageDto } from './dto/send-chat-message.dto';

@ApiTags('ai-chat')
@Controller('ai/chat')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class AiChatController {
  constructor(private readonly chat: AiChatService) {}

  @Get('conversations')
  @RequirePermissions('posts:read')
  @ApiOperation({ summary: 'Recent conversations' })
  list(@CurrentUser() user: User) {
    return this.chat.listConversations(user.organizationId);
  }

  @Get('conversations/:id')
  @RequirePermissions('posts:read')
  @ApiOperation({ summary: 'One conversation, with its messages and proposed actions' })
  transcript(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.chat.transcript(user.organizationId, id);
  }

  @Post('messages')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Say something; returns the reply and anything it proposes' })
  send(
    @CurrentUser() user: User,
    @Body() body: SendChatMessageDto,
  ) {
    return this.chat.send(user.organizationId, user.id, body);
  }

  @Post('actions/:id/confirm')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Agree to a proposed action, which then runs' })
  confirm(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.chat.confirm(user.organizationId, user.id, id);
  }

  @Post('actions/:id/always-allow')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Run this action, and stop asking about that tool' })
  async alwaysAllow(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    // The preference is saved before the action runs, deliberately.
    //
    // Confirming throws when the action itself fails — a channel beyond the
    // plan, say — and doing this afterwards meant the answer to "stop asking"
    // was quietly discarded exactly when the user had just given it. What they
    // agreed to was the standing permission, not that particular attempt.
    await this.chat.rememberAlwaysAllow(user.organizationId, id);
    return this.chat.confirm(user.organizationId, user.id, id);
  }

  @Post('actions/:id/reject')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Decline a proposed action' })
  reject(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.chat.reject(user.organizationId, id);
  }
}
