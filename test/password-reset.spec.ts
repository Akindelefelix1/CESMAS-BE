import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { PasswordResetService } from '../src/auth/password-reset.service';
import { EmailService } from '../src/auth/email.service';
import { PrismaService } from '../src/database/prisma.service';

const secret = 'password-reset-test-secret-at-least-32-characters';
const hashCode = (email: string, type: string, id: string, code: string) => createHmac('sha256', secret).update(`password-reset:${type}:${email}:${id}:${code}`).digest('hex');

describe('password reset', () => {
  const challengeStore = { findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() };
  const tx = {
    passwordResetChallenge: { deleteMany: jest.fn() },
    user: { updateMany: jest.fn() },
    applicantAccount: { updateMany: jest.fn() },
  };
  const prisma = { passwordResetChallenge: challengeStore, $transaction: jest.fn((callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)) };
  const email = { sendPasswordResetCode: jest.fn() };
  const service = new PasswordResetService(prisma as unknown as PrismaService, { getOrThrow: () => secret } as unknown as ConfigService, email as unknown as EmailService);

  beforeEach(() => {
    jest.clearAllMocks();
    challengeStore.findUnique.mockResolvedValue(null);
    challengeStore.create.mockResolvedValue({});
    challengeStore.updateMany.mockResolvedValue({ count: 1 });
    challengeStore.deleteMany.mockResolvedValue({ count: 1 });
    tx.passwordResetChallenge.deleteMany.mockResolvedValue({ count: 1 });
    tx.user.updateMany.mockResolvedValue({ count: 1 });
    tx.applicantAccount.updateMany.mockResolvedValue({ count: 1 });
    email.sendPasswordResetCode.mockResolvedValue(undefined);
  });

  it('stores only a keyed hash and emails a six-digit, expiring code', async () => {
    await service.request('student@example.edu', 'applicant', 'account-id', 'student');
    const created = challengeStore.create.mock.calls[0]?.[0].data;
    expect(created.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(created.codeHash).not.toBe('');
    expect(created.expiresAt.getTime()).toBeGreaterThan(Date.now());
    const sentCode = email.sendPasswordResetCode.mock.calls[0]?.[2];
    expect(sentCode).toMatch(/^\d{6}$/);
    expect(created.codeHash).toBe(hashCode('student@example.edu', 'applicant', 'account-id', sentCode));
  });

  it('atomically consumes a valid code, changes the matching password, and revokes sessions', async () => {
    challengeStore.findUnique.mockResolvedValue({ id: 'challenge-id', accountId: 'admin-id', codeHash: hashCode('admin@example.edu', 'institution', 'admin-id', '654321'), expiresAt: new Date(Date.now() + 60_000), attempts: 0 });
    await service.reset('admin@example.edu', 'institution', '654321', 'argon-hash');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.passwordResetChallenge.deleteMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'challenge-id' }) }));
    expect(tx.user.updateMany).toHaveBeenCalledWith({ where: { id: 'admin-id', email: 'admin@example.edu', active: true }, data: { passwordHash: 'argon-hash', refreshHash: null } });
  });

  it('counts incorrect code attempts and does not update the account', async () => {
    challengeStore.findUnique.mockResolvedValue({ id: 'challenge-id', accountId: 'student-id', codeHash: hashCode('student@example.edu', 'applicant', 'student-id', '654321'), expiresAt: new Date(Date.now() + 60_000), attempts: 0 });
    await expect(service.reset('student@example.edu', 'applicant', '000000', 'argon-hash')).rejects.toBeInstanceOf(BadRequestException);
    expect(challengeStore.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ attempts: { lt: 5 } }), data: { attempts: { increment: 1 } } }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects expired reset codes', async () => {
    challengeStore.findUnique.mockResolvedValue({ id: 'challenge-id', accountId: 'admin-id', codeHash: hashCode('admin@example.edu', 'institution', 'admin-id', '654321'), expiresAt: new Date(Date.now() - 1), attempts: 0 });
    await expect(service.reset('admin@example.edu', 'institution', '654321', 'argon-hash')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
