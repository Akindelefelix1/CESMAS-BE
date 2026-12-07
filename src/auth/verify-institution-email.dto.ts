import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, Matches } from 'class-validator';

export class VerifyInstitutionEmailDto {
  @ApiProperty() @IsEmail() contactEmail!: string;
  @ApiProperty() @IsEmail() ownerEmail!: string;
  @ApiProperty({ example: '123456' }) @Matches(/^\d{6}$/) ownerCode!: string;
}

export class ResendInstitutionVerificationDto {
  @ApiProperty() @IsEmail() contactEmail!: string;
  @ApiProperty() @IsEmail() ownerEmail!: string;
}
