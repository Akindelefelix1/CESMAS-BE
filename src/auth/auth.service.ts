import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { OnboardInstitutionDto } from './onboard.dto';
import type { ResendInstitutionVerificationDto, VerifyInstitutionEmailDto } from './verify-institution-email.dto';
import type { UpdateProfileDto } from './update-profile.dto';
import { isDisposableEmail } from './disposable-email';
import { EmailService } from './email.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  async login(email: string, password: string, institutionSlug?: string) {
    const candidates = await this.prisma.user.findMany({
      where: {
        email: email.trim().toLowerCase(),
        active: true,
        ...(institutionSlug?.trim() ? { institution: { slug: institutionSlug.trim().toLowerCase() } } : {}),
      },
      include: { institution: true },
    });
    const matches = [];
    for (const candidate of candidates) if (await argon2.verify(candidate.passwordHash, password)) matches.push(candidate);
    if (matches.length === 0) throw new UnauthorizedException('Invalid email or password');
    if (matches.length > 1) throw new BadRequestException('This email and password match more than one institution. Enter your institution workspace URL and try again.');
    const user = matches[0];
    if (!user) throw new UnauthorizedException('Invalid email or password');
    const session = await this.issue(user);
    if (user.loginEmailAlerts) void this.sendLoginAlert(user.id, user.email, user.name, user.institution.name);
    return session;
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { institution: { select: { name: true } } } });
    if (!user || !user.active) throw new UnauthorizedException();
    return this.profileResponse(user);
  }

  async updateProfile(userId: string, input: UpdateProfileDto) {
    const name = input.name?.trim();
    if (input.name !== undefined && (name?.length ?? 0) < 2) throw new BadRequestException('Name must contain at least two non-space characters.');
    const data = {
      ...(name !== undefined ? { name } : {}),
      ...(input.loginEmailAlerts !== undefined ? { loginEmailAlerts: input.loginEmailAlerts } : {}),
    };
    if (Object.keys(data).length === 0) throw new BadRequestException('Provide a profile field to update.');
    const updated = await this.prisma.user.updateMany({ where: { id: userId, active: true }, data });
    if (updated.count !== 1) throw new UnauthorizedException();
    return this.getProfile(userId);
  }

  async unsubscribeLoginAlerts(token: string) {
    const [userId, signature] = token.split('.');
    if (!userId || !signature || !/^[0-9a-f-]{36}$/i.test(userId)) throw new BadRequestException('This login-alert link is invalid.');
    const expected = Buffer.from(this.loginAlertUnsubscribeSignature(userId), 'hex');
    let supplied: Buffer;
    try { supplied = Buffer.from(signature, 'hex'); } catch { throw new BadRequestException('This login-alert link is invalid.'); }
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) throw new BadRequestException('This login-alert link is invalid.');
    const updated = await this.prisma.user.updateMany({ where: { id: userId }, data: { loginEmailAlerts: false } });
    if (updated.count !== 1) throw new BadRequestException('This login-alert link is invalid or expired.');
    return { success: true };
  }

  private profileResponse(user: { id: string; email: string; name: string; role: string; loginEmailAlerts: boolean; institution: { name: string } }) {
    return { id: user.id, email: user.email, name: user.name, role: user.role, institutionName: user.institution.name, loginEmailAlerts: user.loginEmailAlerts };
  }

  private loginAlertUnsubscribeSignature(userId: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_REFRESH_SECRET')).update(`login-alert-unsubscribe:${userId}`).digest('hex');
  }

  private loginAlertUnsubscribeToken(userId: string): string {
    return `${userId}.${this.loginAlertUnsubscribeSignature(userId)}`;
  }

  private async sendLoginAlert(userId: string, email: string, name: string, institutionName: string): Promise<void> {
    try {
      await this.email.sendLoginAlert(email, name, institutionName, this.loginAlertUnsubscribeToken(userId));
    } catch (error) {
      this.logger.warn(`Could not send login alert for user ${userId}: ${error instanceof Error ? error.message : String(error)}`);
    }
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
    if (user.loginEmailAlerts) void this.sendLoginAlert(user.id, user.email, user.name, verification.institution.name);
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
