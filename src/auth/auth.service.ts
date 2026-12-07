import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly config: ConfigService) {}

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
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
    if (await this.prisma.user.findUnique({ where: { email: key } })) return;
    const institution = await this.prisma.institution.upsert({ where: { slug: 'cephas-university' }, update: {}, create: { name: 'Cephas University', slug: 'cephas-university' } });
    await this.prisma.user.create({ data: { institutionId: institution.id, email: key, name: 'CESMAS Organization Administrator', role: 'Institution Administrator', passwordHash: await argon2.hash(password) } });
  }

  private hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
}
