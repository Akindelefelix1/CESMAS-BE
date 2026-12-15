import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Ada Lovelace' })
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsBoolean()
  loginEmailAlerts?: boolean;
}

export class UnsubscribeLoginAlertsDto {
  @ApiProperty({ description: 'Signed token from the login-alert email.' })
  @IsString() @MinLength(40) @MaxLength(128)
  token!: string;
}
