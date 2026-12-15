import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import { AuthService } from '../src/auth/auth.service';
import { EmailService } from '../src/auth/email.service';
import { PrismaService } from '../src/database/prisma.service';
import { PasswordResetService } from '../src/auth/password-reset.service';

const secret = 'email-verification-test-secret-at-least-32-chars';
const hashCode = (code: string) => createHmac('sha256', secret).update(`institution-email-verification:${code}`).digest('hex');

describe('institution email verification', () => {
  const institution = { id: 'institution-id', name: 'Example University', slug: 'example-university' };
  const user = { id: 'administrator-id', email: 'admin@example.edu', name: 'Example Admin', role: 'Institution Administrator', loginEmailAlerts: true };
  const verification = {
    id: 'verification-id',
    institutionId: institution.id,
    contactEmail: 'contact@example.edu',
    ownerEmail: user.email,
    ownerCodeHash: hashCode('654321'),
    expiresAt: new Date(Date.now() + 15 * 60_000),
    attempts: 0,
    institution,
  };
  const tx = {
    institutionEmailVerification: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    institution: { update: jest.fn() },
    user: { update: jest.fn().mockResolvedValue(user) },
  };
  const prisma = {
    institutionEmailVerification: {
      findFirst: jest.fn().mockResolvedValue(verification),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
    user: { update: jest.fn() },
  };
  const jwt = { signAsync: jest.fn().mockResolvedValueOnce('access-token').mockResolvedValueOnce('refresh-token') };
  const email = { sendLoginAlert: jest.fn().mockResolvedValue(undefined) };
  let auth: AuthService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwt },
        { provide: ConfigService, useValue: { getOrThrow: () => secret } },
        { provide: EmailService, useValue: email },
        { provide: PasswordResetService, useValue: {} },
      ],
    }).compile();
    auth = moduleRef.get(AuthService);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    tx.institutionEmailVerification.deleteMany.mockResolvedValue({ count: 1 });
    tx.user.update.mockResolvedValue(user);
    prisma.institutionEmailVerification.findFirst.mockResolvedValue(verification);
    jwt.signAsync.mockResolvedValueOnce('access-token').mockResolvedValueOnce('refresh-token');
    email.sendLoginAlert.mockClear();
  });

  it('activates the institution and administrator after the administrator code matches', async () => {
    const result = await auth.verifyInstitutionEmail({
      contactEmail: verification.contactEmail,
      ownerEmail: verification.ownerEmail,
      ownerCode: '654321',
    });

    expect(tx.institutionEmailVerification.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.institution.update).toHaveBeenCalledWith({ where: { id: institution.id }, data: { status: 'ACTIVE' } });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { institutionId_email: { institutionId: institution.id, email: verification.ownerEmail } },
      data: { active: true },
    });
    expect(result).toMatchObject({ accessToken: 'access-token', institution });
    expect(email.sendLoginAlert).toHaveBeenCalledWith(user.email, user.name, institution.name, expect.stringMatching(/^administrator-id\./));
  });

  it('does not activate either record when one code is incorrect', async () => {
    await expect(auth.verifyInstitutionEmail({
      contactEmail: verification.contactEmail,
      ownerEmail: verification.ownerEmail,
      ownerCode: '000000',
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.institutionEmailVerification.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
