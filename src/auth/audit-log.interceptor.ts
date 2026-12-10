import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { from, Observable, throwError } from 'rxjs';
import { catchError, map, mergeMap } from 'rxjs/operators';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { AuthenticatedRequest } from './authenticated-request';
import type { ApplicantRequest } from './applicant-auth.guard';

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditLogInterceptor.name);
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest & Partial<ApplicantRequest>>();
    const method = request.method.toUpperCase();
    const applicant = request.applicant;
    const accountUser = request.authUser;
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || (!accountUser?.sub && !applicant?.sub)) return next.handle();

    const routePath = (`${request.baseUrl ?? ''}${request.route?.path ?? request.path ?? '/'}`.split('?')[0] ?? '/').replace(/^\/api\/v\d+/, '');
    const action = this.actionFor(method, routePath);
    const target = this.targetFor(routePath, request.params as Record<string, string | undefined> | undefined);
    const body = request.body;
    const changedFields = body && typeof body === 'object' && !Array.isArray(body)
      ? Object.keys(body as Record<string, unknown>).filter((key) => /^[a-zA-Z0-9_.-]{1,64}$/.test(key)).slice(0, 20)
      : [];
    const requestId = request.header('x-request-id')?.slice(0, 120) ?? randomUUID();
    const contextData = {
      actorId: accountUser?.sub ?? applicant?.sub ?? '',
      actorName: applicant?.name,
      actorEmail: applicant?.email,
      applicant: Boolean(applicant),
      cycleSlug: typeof request.params?.slug === 'string' ? request.params.slug : undefined,
      changedFields,
      action,
      target,
      ipAddress: request.ip?.slice(0, 64) ?? null,
      userAgent: request.header('user-agent')?.slice(0, 512) ?? null,
      requestId,
    };
    const persist = (outcome: string, httpStatus: number) => this.record(contextData, outcome, httpStatus).catch((error: unknown) => {
      this.logger.error(`Could not persist audit event for ${contextData.action}: ${error instanceof Error ? error.message : 'unknown database error'}`);
    });

    return next.handle().pipe(
      mergeMap((value) => from(persist('Success', http.getResponse().statusCode)).pipe(map(() => value))),
      catchError((error: unknown) => {
        const status = typeof error === 'object' && error !== null && 'getStatus' in error && typeof error.getStatus === 'function' ? error.getStatus() as number : 500;
        const outcome = status >= 500 ? 'Failed' : 'Blocked';
        return from(persist(outcome, status)).pipe(mergeMap(() => throwError(() => error)));
      }),
    );
  }

  private async record(context: { actorId: string; actorName?: string | undefined; actorEmail?: string | undefined; applicant: boolean; cycleSlug?: string | undefined; changedFields: string[]; action: string; target: string; ipAddress: string | null; userAgent: string | null; requestId: string }, outcome: string, httpStatus: number) {
    let actor: { institutionId: string; name: string; email: string } | null;
    if (context.applicant) {
      const cycle = context.cycleSlug ? await this.prisma.admissionCycle.findUnique({ where: { slug: context.cycleSlug }, select: { institutionId: true } }) : null;
      if (!cycle) return;
      actor = { institutionId: cycle.institutionId, name: context.actorName ?? 'Applicant', email: context.actorEmail ?? '' };
    } else {
      actor = await this.prisma.user.findUnique({ where: { id: context.actorId }, select: { institutionId: true, name: true, email: true } });
    }
    if (!actor) return;
    await this.prisma.institutionAuditEvent.create({
      data: {
        id: randomUUID(), institutionId: actor.institutionId, actorId: context.actorId,
        actorName: actor.name, actorEmail: actor.email, action: context.action, target: context.target,
        details: { changedFields: context.changedFields },
        outcome, httpStatus, ipAddress: context.ipAddress, userAgent: context.userAgent, requestId: context.requestId,
      },
    });
  }

  private actionFor(method: string, path: string): string {
    const known: Record<string, string> = {
      'POST /auth/invitations': 'Invited institution member',
      'POST /auth/institution-roles': 'Created institution role',
      'PATCH /auth/institution-roles/:roleId': 'Renamed institution role',
      'DELETE /auth/institution-roles/:roleId': 'Deleted institution role',
      'PATCH /auth/institution-members/:memberId': 'Updated institution member',
      'PATCH /auth/role-permissions': 'Updated role permissions',
      'PATCH /auth/institution-settings': 'Updated institution settings',
      'PATCH /auth/profile': 'Updated profile settings',
      'POST /auth/logout': 'Signed out',
      'POST /auth/audit-log/export': 'Exported audit log',
      'POST /admissions/public/cycles/:slug/applications': 'Submitted admission application',
      'POST /admissions/public/applicants/logout': 'Applicant signed out',
    };
    const key = `${method} ${path}`;
    if (known[key]) return known[key];
    const verb = method === 'POST' ? 'Created' : method === 'DELETE' ? 'Deleted' : method === 'PATCH' || method === 'PUT' ? 'Updated' : 'Changed';
    const segment = path.split('/').filter(Boolean).at(-1)?.replace(/s$/, '').replace(/[-_]/g, ' ') ?? 'record';
    return `${verb} ${segment}`.replace(/\b\w/g, (letter) => letter.toUpperCase()).slice(0, 240);
  }

  private targetFor(path: string, params?: Record<string, string | undefined>): string {
    return path.replace(/:([\w]+)/g, (placeholder, key: string) => params?.[key] ?? placeholder).slice(0, 240);
  }
}
