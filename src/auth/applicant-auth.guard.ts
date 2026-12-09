import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../database/prisma.service';
import type { Request } from 'express';

export type ApplicantIdentity = { sub: string; email: string; name: string };
export interface ApplicantRequest extends Request { applicant: ApplicantIdentity }

@Injectable()
export class ApplicantAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly prisma: PrismaService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ApplicantRequest>();
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) throw new UnauthorizedException();
    try {
      const claims = await this.jwt.verifyAsync<{ sub: string; kind: string; email: string }>(token);
      if (!claims?.sub || claims.kind !== 'applicant') throw new UnauthorizedException();
      const account = await this.prisma.applicantAccount.findUnique({ where: { id: claims.sub }, select: { id: true, email: true, name: true, emailVerifiedAt: true, refreshHash: true } });
      if (!account?.emailVerifiedAt || !account.refreshHash || account.email !== claims.email) throw new UnauthorizedException();
      request.applicant = { sub: account.id, email: account.email, name: account.name };
      return true;
    } catch { throw new UnauthorizedException('Applicant session is invalid or expired. Sign in again.'); }
  }
}