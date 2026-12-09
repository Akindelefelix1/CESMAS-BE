import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ format: 'email' }) @IsEmail({}, { message: 'Enter a valid email address.' }) email!: string;
  @ApiProperty({ minLength: 12, maxLength: 1024 }) @IsString() @MinLength(12, { message: 'Password must contain at least 12 characters.' }) @MaxLength(1024, { message: 'Password must be no longer than 1024 characters.' }) password!: string;
  @ApiProperty({ required: false, default: false }) @IsOptional() @IsBoolean() rememberMe?: boolean;
}