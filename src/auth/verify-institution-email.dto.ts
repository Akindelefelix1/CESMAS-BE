import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, Matches } from 'class-validator';

const normalizedEmail = Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value);

export class VerifyInstitutionEmailDto {
  @ApiProperty() @normalizedEmail @IsEmail() contactEmail!: string;
  @ApiProperty() @normalizedEmail @IsEmail() ownerEmail!: string;
  @ApiProperty({ example: '123456' }) @Matches(/^\d{6}$/) ownerCode!: string;
}

export class ResendInstitutionVerificationDto {
  @ApiProperty() @normalizedEmail @IsEmail() contactEmail!: string;
  @ApiProperty() @normalizedEmail @IsEmail() ownerEmail!: string;
}
