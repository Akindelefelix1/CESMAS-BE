import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHmac } from 'node:crypto';
import { AuthService } from '../src/auth/auth.service';
import { EmailService } from '../src/auth/email.service';
import { PrismaService } from '../src/database/prisma.service';
import { PasswordResetService } from '../src/auth/password-reset.service';

describe('institution administrator login', () => {
  const secret = 'login-tests-refresh-secret-at-least-32-characters';
  const prisma = {
    user: {
      findMany: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn(),
    },
    institutionAuditEvent: {
      create: jest.fn().mockResolvedValue({}),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed-token') };
  const email = { sendLoginAlert: jest.fn().mockResolvedValue(undefined) };
  const config = { getOrThrow: jest.fn().mockReturnValue(secret) };
  let auth: AuthService;
  let firstUser: Awaited<ReturnType<typeof makeUser>>;
  let secondUser: Awaited<ReturnType<typeof makeUser>>;

  async function makeUser(id: string, password: string, slug: string) {
    return {
      id,
      institutionId: `institution-${id}`,
      email: 'admin@example.edu',
      name: 'Example Administrator',
      role: 'Institution Administrator',
      active: true,
      passwordHash: await argon2.hash(password),
      loginEmailAlerts: true,
      institution: { id: `institution-${id}`, name: `Institution ${slug}`, slug },
    };
  }

  beforeAll(async () => {
    firstUser = await makeUser('user-one', 'first-account-password', 'first-university');
    secondUser = await makeUser('user-two', 'second-account-password', 'second-university');
    auth = new AuthService(
      prisma as unknown as PrismaService,
      jwt as unknown as JwtService,
      config as unknown as ConfigService,
      email as unknown as EmailService,
      {} as PasswordResetService,
    );
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.update.mockResolvedValue({});
    jwt.signAsync.mockResolvedValue('signed-token');
    email.sendLoginAlert.mockResolvedValue(undefined);
    prisma.institutionAuditEvent.create.mockResolvedValue({});
    prisma.institutionAuditEvent.createMany.mockResolvedValue({ count: 1 });
  });

  it('checks all active accounts with the same email and signs into the matching institution', async () => {
    prisma.user.findMany.mockResolvedValue([firstUser, secondUser]);

    const session = await auth.login(' ADMIN@example.edu ', 'second-account-password');

    expect(session.user.id).toBe(secondUser.id);
    expect(prisma.institutionAuditEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ institutionId: secondUser.institutionId, actorId: secondUser.id, action: 'Signed in', outcome: 'Success' }) }));
    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: secondUser.id } }));
    expect(email.sendLoginAlert).toHaveBeenCalledWith(secondUser.email, secondUser.name, secondUser.institution.name, expect.stringMatching(/^user-two\./));
  });

  it('asks CESMAS support to resolve identical credentials shared by multiple institution accounts', async () => {
    const sharedPassword = 'shared-account-password';
    const userA = await makeUser('user-a', sharedPassword, 'university-a');
    const userB = await makeUser('user-b', sharedPassword, 'university-b');
    prisma.user.findMany.mockResolvedValue([userA, userB]);

    await expect(auth.login(userA.email, sharedPassword)).rejects.toThrow('Contact CESMAS support');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('authenticates with email and password without an institution workspace field', async () => {
    prisma.user.findMany.mockResolvedValue([secondUser]);

    const session = await auth.login(secondUser.email, 'second-account-password');

    expect(session.user.id).toBe(secondUser.id);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { email: secondUser.email, active: true },
    }));
  });

  it('records failed credentials against matching institution accounts', async () => {
    prisma.user.findMany.mockResolvedValue([secondUser]);

    await expect(auth.login(secondUser.email, 'incorrect-password', false, { ipAddress: '127.0.0.1' })).rejects.toThrow('Invalid email or password');

    expect(prisma.institutionAuditEvent.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ institutionId: secondUser.institutionId, actorId: null, action: 'Failed sign-in attempt', outcome: 'Blocked', httpStatus: 401, ipAddress: '127.0.0.1' })] }));
  });

  it('issues a thirty day rotating refresh token when remember me is selected', async () => {
    prisma.user.findMany.mockResolvedValue([secondUser]);
    await auth.login(secondUser.email, 'second-account-password', true);
    expect(jwt.signAsync).toHaveBeenNthCalledWith(2, expect.objectContaining({ sub: secondUser.id, rememberMe: true }), expect.objectContaining({ expiresIn: '30d' }));
  });

  it('rejects profile names containing only whitespace', async () => {
    await expect(auth.updateProfile('user-one', { name: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('turns off login alerts only when the email link signature is valid', async () => {
    const userId = '23b2b2a3-4a16-4e21-b09e-61b6a2b078fd';
    const signature = createHmac('sha256', secret).update(`login-alert-unsubscribe:${userId}`).digest('hex');
    prisma.user.updateMany.mockResolvedValue({ count: 1 });

    await expect(auth.unsubscribeLoginAlerts(`${userId}.${signature}`)).resolves.toEqual({ success: true });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({ where: { id: userId }, data: { loginEmailAlerts: false } });
    await expect(auth.unsubscribeLoginAlerts(`${userId}.${'0'.repeat(64)}`)).rejects.toBeInstanceOf(BadRequestException);
  });
});
