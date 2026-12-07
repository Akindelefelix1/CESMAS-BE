import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { OnboardInstitutionDto } from '../src/auth/onboard.dto';

describe('institution onboarding DTO', () => {
  it('accepts blank optional fields from the onboarding form', () => {
    const dto = plainToInstance(OnboardInstitutionDto, {
      institutionName: 'Example Institution',
      slug: 'example-institution',
      institutionType: 'UNIVERSITY',
      country: 'Nigeria',
      countryCode: 'NG',
      contactEmail: 'contact@example.edu',
      phone: '123456789',
      website: '',
      legalName: '',
      registrationNumber: '   ',
      addressLine1: '1 University Road',
      addressLine2: '',
      city: 'Lagos',
      state: 'Lagos',
      postalCode: '',
      timezone: 'Africa/Lagos',
      currency: 'NGN',
      academicYearStartMonth: 9,
      ownerName: 'Example Administrator',
      ownerEmail: 'admin@example.edu',
      ownerPassword: 'a-long-safe-password',
    });

    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.website).toBeUndefined();
    expect(dto.legalName).toBeUndefined();
    expect(dto.registrationNumber).toBeUndefined();
    expect(dto.addressLine2).toBeUndefined();
    expect(dto.postalCode).toBeUndefined();
  });
});
