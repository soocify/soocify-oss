import { IsIn, IsOptional, IsUUID } from 'class-validator';

const ACCESS_ROLES = ['manager', 'editor', 'viewer'] as const;
type AccessRole = (typeof ACCESS_ROLES)[number];

export class AddClientTeamMemberDto {
  @IsUUID()
  userId: string;

  @IsOptional()
  @IsIn(ACCESS_ROLES as unknown as string[])
  accessRole?: AccessRole;
}

export class UpdateClientTeamMemberDto {
  @IsIn(ACCESS_ROLES as unknown as string[])
  accessRole: AccessRole;
}
