import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { OnboardInstitutionDto } from './onboard.dto';

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly config: ConfigService) {}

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
    if (await this.prisma.institution.findUnique({ where: { slug } })) throw new ConflictException('Institution URL is already in use');
    const passwordHash = await argon2.hash(input.ownerPassword);
    const result = await this.prisma.$transaction(async (tx) => {
      const institution = await tx.institution.create({ data: { name: input.institutionName.trim(), slug, institutionType: input.institutionType, contactEmail: input.contactEmail.trim().toLowerCase(), phone: input.phone.trim(), addressLine1: input.addressLine1.trim(), city: input.city.trim(), state: input.state.trim(), country: input.country.trim(), countryCode: input.countryCode.toUpperCase(), timezone: input.timezone, currency: input.currency, academicYearStartMonth: input.academicYearStartMonth, ...(input.legalName ? { legalName: input.legalName.trim() } : {}), ...(input.website ? { website: input.website.trim() } : {}), ...(input.addressLine2 ? { addressLine2: input.addressLine2.trim() } : {}), ...(input.postalCode ? { postalCode: input.postalCode.trim() } : {}), ...(input.registrationNumber ? { registrationNumber: input.registrationNumber.trim() } : {}) } });
      const user = await tx.user.create({ data: { institutionId: institution.id, email, name: input.ownerName.trim(), role: 'Institution Administrator', passwordHash } });
      return { institution, user };
    }).catch((error: unknown) => {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('Institution or administrator email already exists');
      throw error;
    });
    const tokens = await this.issue(result.user);
    return { ...tokens, institution: { id: result.institution.id, name: result.institution.name, slug: result.institution.slug } };
  }

  private hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
}
