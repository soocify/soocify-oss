import { IsString, IsEmail, IsOptional, Length, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateClientDto {
  @ApiProperty({ description: 'Client contact person name' })
  @IsString()
  @Length(2, 255)
  name: string;

  @ApiProperty({ description: 'Client company name' })
  @IsString()
  @Length(2, 255)
  companyName: string;

  @ApiProperty({ description: 'Client organization slug (auto-generated if not provided)', required: false })
  @IsOptional()
  @IsString()
  @Length(3, 50)
  @Matches(/^[a-z0-9-]+$/, {
    message: 'Slug must contain only lowercase letters, numbers, and hyphens',
  })
  slug?: string;

  @ApiProperty({ description: 'Client industry', required: false })
  @IsOptional()
  @IsString()
  @Length(2, 100)
  industry?: string;

  @ApiProperty({ description: 'Client contact email' })
  @IsEmail()
  contactEmail: string;

  @ApiProperty({ description: 'Client contact phone', required: false })
  @IsOptional()
  @IsString()
  contactPhone?: string;

  @ApiProperty({ description: 'Client website', required: false })
  @IsOptional()
  @IsString()
  website?: string;

  @ApiProperty({ description: 'Client company size', required: false })
  @IsOptional()
  @IsString()
  companySize?: string;

  @ApiProperty({ description: 'VAT number for billing', required: false })
  @IsOptional()
  @IsString()
  @Length(3, 100)
  vatNumber?: string;

  @ApiProperty({ description: 'PAN number for billing', required: false })
  @IsOptional()
  @IsString()
  @Length(3, 100)
  panNumber?: string;

  @ApiProperty({ description: 'Billing address for invoices', required: false })
  @IsOptional()
  @IsString()
  billingAddress?: string;
}