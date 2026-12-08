import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty() @IsString() @MinLength(1) password!: string;
  @ApiProperty({ required: false, description: 'Institution workspace URL slug, used when this email belongs to multiple institutions.' })
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100)
  institutionSlug?: string;
}
