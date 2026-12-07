import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { OnboardInstitutionDto } from './onboard.dto';
import type { ResendInstitutionVerificationDto, VerifyInstitutionEmailDto } from './verify-institution-email.dto';
import { isDisposableEmail } from './disposable-email';
import { EmailService } from './email.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  async login(email: string, password: string) {
    const user = await this.prisma.user.findFirst({ where: { email: email.trim().toLowerCase() } });
    if (!user?.active || !(await argon2.verify(user.passwordHash, password))) throw new UnauthorizedException('Invalid email or password');
    return this.issue(user);
  }

  private async issue(user: { id: string; email: string; name: string; role: string }) {
    const payload = { sub: user.id, email: user.email, role: user.role };
    const accessToken = await this.jwt.signAsync(payload, { expiresIn: '15m' });
    const refreshToken = await this.jwt.signAsync(payload, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'), expiresIn: '7d' });
    await this.prisma.user.update({ where: { id: user.id }, data: { refreshHash: this.hash(refreshToken) } });
    return { accessToken, refreshToken, user: { id: user.id, email: user.email, name: user.name, role: user.role } };
  }

  async refresh(token: string) {
    try {
      const data = await this.jwt.verifyAsync<{ sub: string }>(token, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET') });
      const user = await this.prisma.user.findUnique({ where: { id: data.sub } });
      if (!user?.active || user.refreshHash !== this.hash(token)) throw new UnauthorizedException();
      return this.issue(user);
    } catch { throw new UnauthorizedException('Refresh token is invalid or expired'); }
  }

  async logout(userId: string) {
    await this.prisma.user.updateMany({ where: { id: userId }, data: { refreshHash: null } });
    return { success: true };
  }

  async bootstrapAdmin() {
    const email = this.config.get<string>('BOOTSTRAP_ADMIN_EMAIL');
    const password = this.config.get<string>('BOOTSTRAP_ADMIN_PASSWORD');
    if (!email || !password) return;
    const key = email.trim().toLowerCase();
    return;
  }

  async onboardInstitution(input: OnboardInstitutionDto) {
    const slug = input.slug.trim().toLowerCase();
    const email = input.ownerEmail.trim().toLowerCase();
    const contactEmail = input.contactEmail.trim().toLowerCase();
    if (isDisposableEmail(email) || isDisposableEmail(contactEmail)) {
      throw new BadRequestException('Disposable email addresses are not allowed for institution onboarding.');
    }
    if (await this.prisma.institution.findUnique({ where: { slug } })) throw new ConflictException('Institution URL is already in use');
    const passwordHash = await argon2.hash(input.ownerPassword);
    const ownerCode = this.createVerificationCode();
    const expiresAt = this.verificationExpiry();
    const result = await this.prisma.$transaction(async (tx) => {
      const institution = await tx.institution.create({ data: { name: input.institutionName.trim(), slug, institutionType: input.institutionType, contactEmail, phone: input.phone.trim(), addressLine1: input.addressLine1.trim(), city: input.city.trim(), state: input.state.trim(), country: input.country.trim(), countryCode: input.countryCode.toUpperCase(), timezone: input.timezone, currency: input.currency, academicYearStartMonth: input.academicYearStartMonth, status: 'PENDING_EMAIL_VERIFICATION', ...(input.legalName ? { legalName: input.legalName.trim() } : {}), ...(input.website ? { website: input.website.trim() } : {}), ...(input.addressLine2 ? { addressLine2: input.addressLine2.trim() } : {}), ...(input.postalCode ? { postalCode: input.postalCode.trim() } : {}), ...(input.registrationNumber ? { registrationNumber: input.registrationNumber.trim() } : {}) } });
      await tx.user.create({ data: { institutionId: institution.id, email, name: input.ownerName.trim(), role: 'Institution Administrator', passwordHash, active: false } });
      await tx.institutionEmailVerification.create({ data: { institutionId: institution.id, contactEmail, ownerEmail: email, ownerCodeHash: this.verificationCodeHash(ownerCode), expiresAt } });
      return institution;
    }).catch((error: unknown) => {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('Institution or administrator email already exists');
      throw error;
    });
    try {
      await this.email.sendInstitutionVerificationCode(email, result.name, ownerCode);
    } catch (error) {
      await this.prisma.institution.delete({ where: { id: result.id } });
      throw error;
    }
    return { verificationRequired: true, contactEmail, ownerEmail: email, expiresAt };
  }

  async verifyInstitutionEmail(input: VerifyInstitutionEmailDto) {
    const contactEmail = input.contactEmail.trim().toLowerCase();
    const ownerEmail = input.ownerEmail.trim().toLowerCase();
    const verification = await this.prisma.institutionEmailVerification.findFirst({
      where: { contactEmail, ownerEmail, institution: { status: 'PENDING_EMAIL_VERIFICATION' } },
      include: { institution: true },
    });
    const now = new Date();
    if (!verification || verification.expiresAt <= now || verification.attempts >= 5) {
      throw new BadRequestException('Verification codes are invalid or expired. Request new codes and try again.');
    }

    if (!this.matchesVerificationCode(input.ownerCode, verification.ownerCodeHash)) {
      await this.prisma.institutionEmailVerification.updateMany({
        where: { id: verification.id, attempts: { lt: 5 }, expiresAt: { gt: now } },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('One or more verification codes are incorrect.');
    }

    const user = await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.institutionEmailVerification.deleteMany({
        where: { id: verification.id, attempts: { lt: 5 }, expiresAt: { gt: now } },
      });
      if (consumed.count !== 1) throw new BadRequestException('Verification codes are invalid or expired. Request new codes and try again.');
      await tx.institution.update({ where: { id: verification.institutionId }, data: { status: 'ACTIVE' } });
      return tx.user.update({
        where: { institutionId_email: { institutionId: verification.institutionId, email: ownerEmail } },
        data: { active: true },
      });
    });

    const tokens = await this.issue(user);
    return { ...tokens, institution: { id: verification.institution.id, name: verification.institution.name, slug: verification.institution.slug } };
  }

  async resendInstitutionVerification(input: ResendInstitutionVerificationDto) {
    const contactEmail = input.contactEmail.trim().toLowerCase();
    const ownerEmail = input.ownerEmail.trim().toLowerCase();
    if (isDisposableEmail(contactEmail) || isDisposableEmail(ownerEmail)) {
      throw new BadRequestException('Disposable email addresses are not allowed for institution onboarding.');
    }
    const verification = await this.prisma.institutionEmailVerification.findFirst({
      where: { contactEmail, ownerEmail, institution: { status: 'PENDING_EMAIL_VERIFICATION' } },
      include: { institution: true },
    });
    if (!verification) throw new BadRequestException('No pending institution verification was found.');
    if (verification.resendCount >= 5) throw new HttpException('The verification code resend limit has been reached.', HttpStatus.TOO_MANY_REQUESTS);
    if (Date.now() - verification.lastSentAt.getTime() < 60_000) {
      throw new HttpException('Wait one minute before requesting new verification codes.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const ownerCode = this.createVerificationCode();
    const expiresAt = this.verificationExpiry();
    await this.email.sendInstitutionVerificationCode(ownerEmail, verification.institution.name, ownerCode);
    await this.prisma.institutionEmailVerification.update({
      where: { id: verification.id },
      data: {
        ownerCodeHash: this.verificationCodeHash(ownerCode),
        expiresAt,
        attempts: 0,
        resendCount: { increment: 1 },
        lastSentAt: new Date(),
      },
    });
    return { sent: true, expiresAt };
  }

  private hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
  private createVerificationCode(): string { return String(randomInt(100_000, 1_000_000)); }
  private verificationExpiry(): Date { return new Date(Date.now() + 15 * 60_000); }
  private verificationCodeHash(code: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_REFRESH_SECRET')).update(`institution-email-verification:${code}`).digest('hex');
  }
  private matchesVerificationCode(code: string, expectedHash: string): boolean {
    const providedHash = Buffer.from(this.verificationCodeHash(code), 'hex');
    const storedHash = Buffer.from(expectedHash, 'hex');
    return providedHash.length === storedHash.length && timingSafeEqual(providedHash, storedHash);
  }
}
