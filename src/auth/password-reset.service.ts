import { BadRequestException, ConflictException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { EmailService } from './email.service';

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService, private readonly email: EmailService) {}

  async request(email: string, accountType: 'institution' | 'applicant', accountId: string, label: string): Promise<void> {
    const now = new Date();
    const current = await this.prisma.passwordResetChallenge.findUnique({ where: { email_accountType: { email, accountType } } });
    if (current && now.getTime() - current.lastSentAt.getTime() < 60_000) return;
    const code = String(randomInt(100_000, 1_000_000));
    const codeHash = this.hash(email, accountType, accountId, code);
    const data = { accountId, codeHash, expiresAt: new Date(now.getTime() + 15 * 60_000), attempts: 0, lastSentAt: now };
    if (current) {
      const claimed = await this.prisma.passwordResetChallenge.updateMany({ where: { id: current.id, lastSentAt: current.lastSentAt }, data });
      if (claimed.count !== 1) return;
    } else {
      try { await this.prisma.passwordResetChallenge.create({ data: { email, accountType, ...data } }); }
      catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') return;
        throw error;
      }
    }
    try { await this.email.sendPasswordResetCode(email, label, code); }
    catch (error) {
      if (current) await this.prisma.passwordResetChallenge.updateMany({ where: { email, accountType, codeHash }, data: { accountId: current.accountId, codeHash: current.codeHash, expiresAt: current.expiresAt, attempts: current.attempts, lastSentAt: current.lastSentAt } });
      else await this.prisma.passwordResetChallenge.deleteMany({ where: { email, accountType, codeHash } });
      this.logger.error(`Could not deliver password reset email: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async reset(email: string, accountType: 'institution' | 'applicant', code: string, passwordHash: string): Promise<void> {
    const challenge = await this.validChallenge(email, accountType, code);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.passwordResetChallenge.deleteMany({ where: { id: challenge.id, codeHash: challenge.codeHash, attempts: { lt: 5 }, expiresAt: { gt: now } } });
      if (removed.count !== 1) throw new ConflictException('This reset code has already been used. Request another code.');
      const updated = accountType === 'institution'
        ? await tx.user.updateMany({ where: { email, active: true }, data: { passwordHash, refreshHash: null } })
        : await tx.applicantAccount.updateMany({ where: { id: challenge.accountId, email }, data: { passwordHash, refreshHash: null } });
      if (updated.count !== 1) throw new UnauthorizedException('This account is unavailable. Request a new reset code.');
    });
  }

  async validate(email: string, accountType: 'institution' | 'applicant', code: string): Promise<void> {
    await this.validChallenge(email, accountType, code);
  }

  private async validChallenge(email: string, accountType: 'institution' | 'applicant', code: string) {
    const challenge = await this.prisma.passwordResetChallenge.findUnique({ where: { email_accountType: { email, accountType } } });
    const now = new Date();
    if (!challenge || challenge.expiresAt <= now || challenge.attempts >= 5) throw new BadRequestException('The reset code is invalid or expired. Request another code.');
    const supplied = Buffer.from(this.hash(email, accountType, challenge.accountId, code), 'hex');
    const expected = Buffer.from(challenge.codeHash, 'hex');
    if (!/^\d{6}$/.test(code) || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      await this.prisma.passwordResetChallenge.updateMany({ where: { id: challenge.id, attempts: { lt: 5 }, expiresAt: { gt: now } }, data: { attempts: { increment: 1 } } });
      throw new BadRequestException('The reset code is incorrect.');
    }
    return challenge;
  }

  private hash(email: string, accountType: string, accountId: string, code: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_REFRESH_SECRET')).update(`password-reset:${accountType}:${email}:${accountId}:${code}`).digest('hex');
  }
}
