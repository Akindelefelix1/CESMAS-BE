import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MinLength } from 'class-validator';

export class OnboardInstitutionDto {
  @ApiProperty() @IsString() @MinLength(2) institutionName!: string;
  @ApiProperty() @IsString() @MinLength(3) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) slug!: string;
  @ApiProperty() @IsEmail() contactEmail!: string;
  @ApiProperty() @IsString() @MinLength(2) ownerName!: string;
  @ApiProperty() @IsEmail() ownerEmail!: string;
  @ApiProperty() @IsString() @MinLength(12) ownerPassword!: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() phone?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() country?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() website?: string;
}
