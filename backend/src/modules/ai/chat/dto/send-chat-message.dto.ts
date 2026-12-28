import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class SendChatMessageDto {
  @IsOptional()
  @IsUUID()
  conversationId?: string;

  // The raw value, so implicit conversion cannot turn a number into "12345".
  @Transform(({ obj }) => obj.message)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  message: string;
}
