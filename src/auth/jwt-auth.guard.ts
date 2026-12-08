import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../database/prisma.service';
import type { AuthenticatedRequest, AuthUser } from './authenticated-request';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly prisma: PrismaService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = request.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) throw new UnauthorizedException();
    try {
      const claims = await this.jwt.verifyAsync<AuthUser>(token);
      if (!claims?.sub) throw new UnauthorizedException();
      const user = await this.prisma.user.findFirst({ where: { id: claims.sub, active: true }, select: { id: true, email: true, role: true } });
      if (!user) throw new UnauthorizedException();
      request.authUser = { sub: user.id, email: user.email, role: user.role };
      return true;
    }
    catch { throw new UnauthorizedException(); }
  }
}
