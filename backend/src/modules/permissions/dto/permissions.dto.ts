import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { UserRole } from '../../../common/enums';

export class PermissionIdsDto {
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  permissionIds: string[];
}

export class CheckPermissionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  resource: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  action: string;
}

export class CreateRoleDto {
  // The raw value: implicit conversion would turn 123 into "123" and pass it.
  @Transform(({ obj }) => obj.name)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsEnum(UserRole)
  baseRole?: UserRole;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  permissionIds?: string[];

  /** Sent by the role editor; the menu is derived from permissions. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  sidebarItemIds?: string[];
}

export class UpdateRoleDto {
  @Transform(({ obj }) => obj.name)
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsEnum(UserRole)
  baseRole?: UserRole;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID('all', { each: true })
  permissionIds?: string[];

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  /** Sent by the role editor; the menu is derived from permissions. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  sidebarItemIds?: string[];
}
