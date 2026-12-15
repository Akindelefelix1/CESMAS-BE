import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../src/auth/auth.service';
import { EmailService } from '../src/auth/email.service';
import { OnboardInstitutionDto } from '../src/auth/onboard.dto';
import { PrismaService } from '../src/database/prisma.service';
import { PasswordResetService } from '../src/auth/password-reset.service';

describe('institution onboarding email validation', () => {
  const prisma = { institution: { findUnique: jest.fn() } };
  let auth: AuthService;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: {} },
        { provide: ConfigService, useValue: {} },
        { provide: EmailService, useValue: {} },
        { provide: PasswordResetService, useValue: {} },
      ],
    }).compile();
    auth = moduleRef.get(AuthService);
  });

  afterEach(() => jest.clearAllMocks());

  const onboardingRequest = (contactEmail: string, ownerEmail: string): OnboardInstitutionDto => ({
    institutionName: 'Example Institution',
    slug: 'example-institution',
    institutionType: 'UNIVERSITY',
    country: 'US',
    countryCode: 'US',
    contactEmail,
    phone: '123456789',
    addressLine1: '1 University Road',
    city: 'Example City',
    state: 'Example State',
    timezone: 'UTC',
    currency: 'USD',
    academicYearStartMonth: 9,
    ownerName: 'Example Administrator',
    ownerEmail,
    ownerPassword: 'a-long-safe-password',
  });

  it.each([
    ['contact email', 'contact@mailinator.com', 'admin@cephas.edu.ng'],
    ['administrator email', 'contact@cephas.edu.ng', 'admin@mailinator.com'],
  ])('rejects disposable %s before creating an institution', async (_label, contactEmail, ownerEmail) => {
    await expect(auth.onboardInstitution(onboardingRequest(contactEmail, ownerEmail))).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.institution.findUnique).not.toHaveBeenCalled();
  });
});
