import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, IsUrl, Length, Matches, Max, Min, MinLength } from 'class-validator';

const blankToUndefined = Transform(({ value }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
});
const normalizedEmail = Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value);

export class OnboardInstitutionDto {
  @ApiProperty({ example: 'Cephas University' }) @IsString() @MinLength(2) institutionName!: string;
  @ApiProperty({ example: 'cephas-university' }) @IsString() @Length(3, 60) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) slug!: string;
  @ApiProperty({ enum: ['UNIVERSITY', 'COLLEGE', 'POLYTECHNIC', 'INSTITUTE', 'OTHER'] }) @IsIn(['UNIVERSITY', 'COLLEGE', 'POLYTECHNIC', 'INSTITUTE', 'OTHER']) institutionType!: string;
  @ApiProperty() @IsString() @MinLength(2) country!: string;
  @ApiProperty({ example: 'NG' }) @IsString() @Length(2, 2) @Matches(/^[A-Za-z]{2}$/) countryCode!: string;
  @ApiProperty() @normalizedEmail @IsEmail() contactEmail!: string;
  @ApiProperty() @IsString() @MinLength(7) phone!: string;
  @ApiProperty({ required: false }) @IsOptional() @blankToUndefined @IsUrl({ require_tld: false }) website?: string;
  @ApiProperty({ required: false }) @IsOptional() @blankToUndefined @IsString() @MinLength(2) legalName?: string;
  @ApiProperty({ required: false }) @IsOptional() @blankToUndefined @IsString() registrationNumber?: string;
  @ApiProperty() @IsString() @MinLength(3) addressLine1!: string;
  @ApiProperty({ required: false }) @IsOptional() @blankToUndefined @IsString() addressLine2?: string;
  @ApiProperty() @IsString() @MinLength(2) city!: string;
  @ApiProperty() @IsString() @MinLength(2) state!: string;
  @ApiProperty({ required: false }) @IsOptional() @blankToUndefined @IsString() postalCode?: string;
  @ApiProperty({ example: 'Africa/Lagos' }) @IsString() timezone!: string;
  @ApiProperty({ example: 'NGN' }) @IsString() @Length(3, 3) @Matches(/^[A-Z]{3}$/) currency!: string;
  @ApiProperty({ example: 9, minimum: 1, maximum: 12 }) @IsInt() @Min(1) @Max(12) academicYearStartMonth!: number;
  @ApiProperty() @IsString() @MinLength(2) ownerName!: string;
  @ApiProperty() @normalizedEmail @IsEmail() ownerEmail!: string;
  @ApiProperty({ minLength: 8 }) @IsString() @MinLength(8) ownerPassword!: string;
}
