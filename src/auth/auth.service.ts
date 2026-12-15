import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { OnboardInstitutionDto } from './onboard.dto';
import type { ResendInstitutionVerificationDto, VerifyInstitutionEmailDto } from './verify-institution-email.dto';
import type { UpdateProfileDto } from './update-profile.dto';
import { isDisposableEmail } from './disposable-email';
import { EmailService, institutionInvitationLifetimeMs } from './email.service';
import { effectivePermissions, institutionRoles, systemModules, type PermissionFlags } from './role-permissions';
import { PasswordResetService } from './password-reset.service';

const nonStaffRoles = ['Student', 'Applicant', 'Parent / Sponsor', 'Alumnus'];

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthService.name);
  private auditRetentionTimer: NodeJS.Timeout | undefined;
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  onModuleInit() {
    void this.pruneAllExpiredAuditEvents();
    this.auditRetentionTimer = setInterval(() => { void this.pruneAllExpiredAuditEvents(); }, 6 * 60 * 60 * 1000);
    this.auditRetentionTimer.unref();
  }

  onModuleDestroy() {
    if (this.auditRetentionTimer) clearInterval(this.auditRetentionTimer);
  }

  private async pruneInstitutionAuditEvents(institutionId: string, retentionDays: number) {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    await this.prisma.institutionAuditEvent.deleteMany({ where: { institutionId, createdAt: { lt: cutoff } } });
  }

  private async pruneAllExpiredAuditEvents() {
    try {
      const institutions = await this.prisma.institution.findMany({ select: { id: true, auditRetentionDays: true } });
      for (let index = 0; index < institutions.length; index += 20) {
        await Promise.all(institutions.slice(index, index + 20).map((institution) => this.pruneInstitutionAuditEvents(institution.id, institution.auditRetentionDays)));
      }
    } catch (error) {
      this.logger.error(`Could not prune expired audit events: ${error instanceof Error ? error.message : 'unknown database error'}`);
    }
  }

  async login(email: string, password: string, _rememberMe = false, requestContext?: { ipAddress?: string | undefined; userAgent?: string | undefined; requestId?: string | undefined }) {
    const candidates = await this.prisma.user.findMany({
      where: {
        email: email.trim().toLowerCase(),
        active: true,
      },
      include: { institution: true },
    });
    const matches = [];
    for (const candidate of candidates) if (await argon2.verify(candidate.passwordHash, password)) matches.push(candidate);
    if (matches.length === 0) {
      if (candidates.length) await this.prisma.institutionAuditEvent.createMany({ data: candidates.map((candidate) => ({
        id: randomUUID(), institutionId: candidate.institutionId, actorId: null, actorName: 'Unverified sign-in attempt', actorEmail: email.trim().toLowerCase(),
        action: 'Failed sign-in attempt', target: email.trim().toLowerCase(), outcome: 'Blocked', httpStatus: 401,
        ipAddress: requestContext?.ipAddress?.slice(0, 64) ?? null, userAgent: requestContext?.userAgent?.slice(0, 512) ?? null,
        requestId: requestContext?.requestId?.slice(0, 120) ?? null,
      })) }).catch((error: unknown) => this.logger.error(`Could not persist failed sign-in audit event: ${error instanceof Error ? error.message : 'unknown database error'}`));
      throw new UnauthorizedException('Invalid email or password');
    }
    if (matches.length > 1) throw new BadRequestException('This email and password match more than one institution account. Contact CESMAS support for help signing in.');
    const user = matches[0];
    if (!user) throw new UnauthorizedException('Invalid email or password');
    const session = await this.issue(user);
    await this.prisma.institutionAuditEvent.create({ data: {
      id: randomUUID(),
      institutionId: user.institutionId, actorId: user.id, actorName: user.name, actorEmail: user.email,
      action: 'Signed in', target: 'Institution account', outcome: 'Success', httpStatus: 200,
      ipAddress: requestContext?.ipAddress?.slice(0, 64) ?? null, userAgent: requestContext?.userAgent?.slice(0, 512) ?? null,
      requestId: requestContext?.requestId?.slice(0, 120) ?? null,
    } }).catch((error: unknown) => this.logger.error(`Could not persist sign-in audit event: ${error instanceof Error ? error.message : 'unknown database error'}`));
    if (user.loginEmailAlerts) void this.sendLoginAlert(user.id, user.email, user.name, user.institution.name);
    return session;
  }

  async issueAcceptedStudentSession(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.active || user.role !== 'Student') throw new UnauthorizedException('The student account is not active. Contact your institution.');
    const session = await this.issue(user);
    await this.prisma.institutionAuditEvent.create({ data: {
      institutionId: user.institutionId, actorId: user.id, actorName: user.name, actorEmail: user.email,
      action: 'Accepted applicant activated student access', target: 'Student portal', outcome: 'Success', httpStatus: 200,
    } }).catch((error: unknown) => this.logger.error(`Could not persist student activation audit event: ${error instanceof Error ? error.message : 'unknown database error'}`));
    return session;
  }

  async requestPasswordReset(input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    const institutionId = typeof input?.institutionId === 'string' ? input.institutionId.trim() : '';
    if (institutionId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(institutionId)) throw new BadRequestException('Choose a valid institution account.');
    const user = await this.prisma.user.findFirst({
      where: { email, active: true, ...(institutionId ? { institutionId } : {}) },
      include: { institution: { select: { name: true } } }, orderBy: { institutionId: 'asc' },
    });
    if (user) await this.passwordReset.request(email, institutionId ? 'institution:' + institutionId : 'institution', user.id, user.institution.name);
    return { message: 'If an active account matches that email, a password reset code has been sent.' };
  }

  async resetPassword(input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const code = typeof input?.code === 'string' ? input.code.trim() : '';
    const password = typeof input?.password === 'string' ? input.password : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) throw new BadRequestException('Enter a valid email address and six-digit reset code.');
    if (password.length < 8 || password.length > 1024) throw new BadRequestException('Password must contain at least 8 characters and no more than 1024.');
    const institutionId = typeof input?.institutionId === 'string' ? input.institutionId.trim() : '';
    if (institutionId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(institutionId)) throw new BadRequestException('Choose a valid institution account.');
    const accountType = institutionId ? 'institution:' + institutionId : 'institution';
    await this.passwordReset.validate(email, accountType, code);
    const passwordHash = await argon2.hash(password);
    await this.passwordReset.reset(email, accountType, code, passwordHash);
    return { success: true };
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { institution: { select: { name: true } } } });
    if (!user || !user.active) throw new UnauthorizedException();
    return this.profileResponse(user);
  }

  async getInstitutionSettings(userId: string) {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') throw new ForbiddenException('Only an Institution Administrator can manage institution settings.');
    const [institution, config] = await Promise.all([
      this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { name: true, timezone: true, currency: true, academicYearStartMonth: true, auditRetentionDays: true } }),
      this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }),
    ]);
    if (!institution) throw new NotFoundException('Institution not found.');
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const month = Number(new Intl.DateTimeFormat('en', { timeZone: institution.timezone, month: 'numeric' }).format(new Date()));
    const year = Number(new Intl.DateTimeFormat('en', { timeZone: institution.timezone, year: 'numeric' }).format(new Date()));
    const start = month >= institution.academicYearStartMonth ? year : year - 1;
    const configuredSession = typeof data.currentAcademicSession === 'string' && /^\d{4}\/\d{4}$/.test(data.currentAcademicSession) && Number(data.currentAcademicSession.slice(5)) === Number(data.currentAcademicSession.slice(0, 4)) + 1 ? data.currentAcademicSession : `${start}/${start + 1}`;
    return { institution: institution.name, currency: institution.currency, timezone: institution.timezone, academicSession: configuredSession, auditRetentionDays: institution.auditRetentionDays };
  }

  async updateInstitutionSettings(userId: string, input: Record<string, unknown>) {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') throw new ForbiddenException('Only an Institution Administrator can manage institution settings.');
    const institution = typeof input.institution === 'string' ? input.institution.trim() : '';
    const currency = typeof input.currency === 'string' ? input.currency : '';
    const timezone = typeof input.timezone === 'string' ? input.timezone : '';
    const academicSession = typeof input.academicSession === 'string' ? input.academicSession : '';
    const auditRetentionDays = input.auditRetentionDays;
    if (institution.length < 2 || institution.length > 160) throw new BadRequestException('Institution name must contain 2 to 160 characters.');
    if (!/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Currency must be a three-letter ISO code such as NGN.');
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(new Date()); } catch { throw new BadRequestException('Choose a valid timezone.'); }
    if (!/^\d{4}\/\d{4}$/.test(academicSession) || Number(academicSession.slice(5)) !== Number(academicSession.slice(0, 4)) + 1) throw new BadRequestException('Academic session must use consecutive years, such as 2026/2027.');
    if (auditRetentionDays !== undefined && (!Number.isInteger(auditRetentionDays) || Number(auditRetentionDays) < 15 || Number(auditRetentionDays) > 90)) throw new BadRequestException('Audit retention must be a whole number of days between 15 and 90.');
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
      const data = current?.data && typeof current.data === 'object' && !Array.isArray(current.data) ? current.data as Record<string, unknown> : {};
      await tx.institution.update({ where: { id: actor.institutionId }, data: { name: institution, currency, timezone, ...(auditRetentionDays === undefined ? {} : { auditRetentionDays: Number(auditRetentionDays) }) } });
      await tx.institutionAcademicConfig.upsert({ where: { institutionId: actor.institutionId }, create: { institutionId: actor.institutionId, data: { currentAcademicSession: academicSession } }, update: { data: { ...data, currentAcademicSession: academicSession } } });
    });
    const savedSettings = await this.getInstitutionSettings(userId);
    await this.pruneInstitutionAuditEvents(actor.institutionId, savedSettings.auditRetentionDays);
    return savedSettings;
  }

  async getAccessPolicy(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    const saved = await this.prisma.institutionRolePermission.findMany({ where: { institutionId: user.institutionId, role: user.role }, select: { modulePath: true, view: true, create: true, approve: true, export: true } });
    return { role: user.role, modules: effectivePermissions(user.role, saved) };
  }

  async getRolePermissions(userId: string, role: string) {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') throw new ForbiddenException('Only an Institution Administrator can manage role permissions.');
    if (!await this.isKnownRole(actor.institutionId, role)) throw new BadRequestException('Choose a valid institution role.');
    const saved = await this.prisma.institutionRolePermission.findMany({ where: { institutionId: actor.institutionId, role }, select: { modulePath: true, view: true, create: true, approve: true, export: true } });
    return { role, modules: effectivePermissions(role, saved) };
  }

  async listAuditEvents(userId: string, input: { page?: string | undefined; pageSize?: string | undefined; search?: string | undefined; outcome?: string | undefined }) {
    const actor = await this.requireInstitutionAdministrator(userId);
    const page = Math.max(1, Math.min(1_000_000, Number.parseInt(input.page ?? '1', 10) || 1));
    const pageSize = Math.max(1, Math.min(100, Number.parseInt(input.pageSize ?? '10', 10) || 10));
    const search = (input.search ?? '').trim().slice(0, 160);
    const outcome = ['Success', 'Blocked', 'Failed'].includes(input.outcome ?? '') ? input.outcome : undefined;
    const where = {
      institutionId: actor.institutionId,
      ...(outcome ? { outcome } : {}),
      ...(search ? { OR: [
        { actorName: { contains: search, mode: 'insensitive' as const } },
        { actorEmail: { contains: search, mode: 'insensitive' as const } },
        { action: { contains: search, mode: 'insensitive' as const } },
        { target: { contains: search, mode: 'insensitive' as const } },
      ] } : {}),
    };
    const [events, total] = await Promise.all([
      this.prisma.institutionAuditEvent.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, select: { id: true, actorName: true, actorEmail: true, action: true, target: true, details: true, outcome: true, httpStatus: true, ipAddress: true, userAgent: true, requestId: true, createdAt: true } }),
      this.prisma.institutionAuditEvent.count({ where }),
    ]);
    return { events, total, page, pageSize, pages: Math.ceil(total / pageSize) };
  }

  async authorizeAuditExport(userId: string) {
    await this.requireInstitutionAdministrator(userId);
    return { success: true };
  }

  async updateRolePermissions(userId: string, input: { role?: unknown; modules?: unknown }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid role permission request.');
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') throw new ForbiddenException('Only an Institution Administrator can manage role permissions.');
    const role = typeof input.role === 'string' ? input.role : '';
    if (!await this.isKnownRole(actor.institutionId, role)) throw new BadRequestException('Choose a valid institution role.');
    if (!Array.isArray(input.modules) || input.modules.length !== systemModules.length) throw new BadRequestException('Provide permission settings for every system tab.');
    const modules = input.modules as unknown[];
    const allowedPaths = new Set<string>(systemModules.map((item) => item.path));
    const seen = new Set<string>();
    const rows = modules.map((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException(`modules[${index}] must be an object.`);
      const row = value as Record<string, unknown>;
      if (typeof row.path !== 'string' || !allowedPaths.has(row.path) || seen.has(row.path)) throw new BadRequestException(`modules[${index}].path is invalid or duplicated.`);
      for (const field of ['view', 'create', 'approve', 'export']) if (typeof row[field] !== 'boolean') throw new BadRequestException(`modules[${index}].${field} must be a boolean.`);
      if (row.view === false && (row.create === true || row.approve === true || row.export === true)) throw new BadRequestException(`modules[${index}] cannot grant actions when view access is disabled.`);
      seen.add(row.path);
      return { institutionId: actor.institutionId, role, modulePath: row.path, view: row.view as boolean, create: row.create as boolean, approve: row.approve as boolean, export: row.export as boolean };
    });
    if (seen.size !== systemModules.length) throw new BadRequestException('Permission settings must include every system tab exactly once.');
    if (role === 'Institution Administrator') {
      const adminAccess = rows.find((row) => row.modulePath === '/administration');
      if (adminAccess?.view !== true || adminAccess.create !== true) throw new BadRequestException('The Institution Administrator role must retain view and user-management access to Administration.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.institutionRolePermission.deleteMany({ where: { institutionId: actor.institutionId, role } });
      await tx.institutionRolePermission.createMany({ data: rows });
    });
    return { role, modules: rows.map((item) => ({ path: item.modulePath, label: systemModules.find((module) => module.path === item.modulePath)?.label ?? item.modulePath, view: item.view, create: item.create, approve: item.approve, export: item.export })) };
  }

  async listInstitutionRoles(userId: string) {
    const actor = await this.requireInstitutionAdministrator(userId);
    const [members, customRoles, definitions] = await Promise.all([
      this.prisma.user.findMany({ where: { institutionId: actor.institutionId }, select: { id: true, name: true, email: true, role: true, active: true }, orderBy: { name: 'asc' } }),
      this.prisma.institutionCustomRole.findMany({ where: { institutionId: actor.institutionId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.institutionSystemRoleDefinition.findMany({ where: { institutionId: actor.institutionId }, select: { roleKey: true, displayName: true, enabled: true } }),
    ]);
    const allRoles = [...institutionRoles.flatMap((key) => {
      const definition = definitions.find((item) => item.roleKey === key);
      return definition?.enabled === false ? [] : [{ id: `system:${key}`, key, name: definition?.displayName ?? key, builtIn: true }];
    }), ...customRoles.map((role) => ({ ...role, key: role.name, builtIn: false }))];
    return { roles: allRoles.map((role) => ({ ...role, users: members.filter((member) => member.role === role.key) })) };
  }

  async createInstitutionRole(userId: string, input: { name?: unknown }) {
    const actor = await this.requireInstitutionAdministrator(userId);
    const name = this.validateCustomRoleName(input?.name);
    await this.assertUniqueCustomRoleName(actor.institutionId, name);
    try {
      const role = await this.prisma.institutionCustomRole.create({ data: { institutionId: actor.institutionId, name }, select: { id: true, name: true } });
      return { ...role, builtIn: false, users: [] };
    } catch (error) {
      if (this.isPrismaUniqueConstraint(error)) throw new ConflictException('A role with this name already exists.');
      throw error;
    }
  }

  async renameInstitutionRole(userId: string, roleId: string, input: { name?: unknown }) {
    const actor = await this.requireInstitutionAdministrator(userId);
    const name = this.validateCustomRoleName(input?.name);
    if (roleId.startsWith('system:')) {
      const roleKey = roleId.slice('system:'.length);
      if (!institutionRoles.includes(roleKey as typeof institutionRoles[number])) throw new BadRequestException('This system role cannot be renamed.');
      await this.assertUniqueSystemRoleDisplayName(actor.institutionId, name, roleKey);
      try {
        await this.prisma.institutionSystemRoleDefinition.upsert({ where: { institutionId_roleKey: { institutionId: actor.institutionId, roleKey } }, create: { institutionId: actor.institutionId, roleKey, displayName: name }, update: { displayName: name, enabled: true } });
        return { id: roleId, key: roleKey, name, builtIn: true };
      } catch (error) {
        if (this.isPrismaUniqueConstraint(error)) throw new ConflictException('A role with this name already exists.');
        throw error;
      }
    }
    const current = await this.prisma.institutionCustomRole.findFirst({ where: { id: roleId, institutionId: actor.institutionId } });
    if (!current) throw new BadRequestException('Only custom roles can be renamed.');
    await this.assertUniqueCustomRoleName(actor.institutionId, name, roleId);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.institutionCustomRole.update({ where: { id: roleId }, data: { name } });
        await tx.user.updateMany({ where: { institutionId: actor.institutionId, role: current.name }, data: { role: name } });
        await tx.invitation.updateMany({ where: { institutionId: actor.institutionId, role: current.name, acceptedAt: null }, data: { role: name } });
        await tx.institutionRolePermission.updateMany({ where: { institutionId: actor.institutionId, role: current.name }, data: { role: name } });
      });
      return { id: roleId, name, builtIn: false };
    } catch (error) {
      if (this.isPrismaUniqueConstraint(error)) throw new ConflictException('A role with this name already exists.');
      throw error;
    }
  }

  async deleteInstitutionRole(userId: string, roleId: string) {
    const actor = await this.requireInstitutionAdministrator(userId);
    if (roleId.startsWith('system:')) {
      const roleKey = roleId.slice('system:'.length);
      if (!institutionRoles.includes(roleKey as typeof institutionRoles[number]) || roleKey === 'Institution Administrator') throw new BadRequestException('The Institution Administrator role cannot be deleted.');
      const [members, invitations] = await Promise.all([
        this.prisma.user.count({ where: { institutionId: actor.institutionId, role: roleKey } }),
        this.prisma.invitation.count({ where: { institutionId: actor.institutionId, role: roleKey, acceptedAt: null } }),
      ]);
      if (members || invitations) throw new ConflictException('Reassign all members and cancel pending invitations before deleting this role.');
      await this.prisma.$transaction(async (tx) => {
        await tx.institutionSystemRoleDefinition.upsert({ where: { institutionId_roleKey: { institutionId: actor.institutionId, roleKey } }, create: { institutionId: actor.institutionId, roleKey, displayName: roleKey, enabled: false }, update: { enabled: false } });
        await tx.institutionRolePermission.deleteMany({ where: { institutionId: actor.institutionId, role: roleKey } });
      });
      return { success: true };
    }
    const role = await this.prisma.institutionCustomRole.findFirst({ where: { id: roleId, institutionId: actor.institutionId } });
    if (!role) throw new BadRequestException('Only custom roles can be deleted.');
    const members = await this.prisma.user.count({ where: { institutionId: actor.institutionId, role: role.name } });
    if (members) throw new ConflictException('Reassign all members before deleting this role.');
    await this.prisma.$transaction(async (tx) => {
      await tx.invitation.deleteMany({ where: { institutionId: actor.institutionId, role: role.name, acceptedAt: null } });
      await tx.institutionRolePermission.deleteMany({ where: { institutionId: actor.institutionId, role: role.name } });
      await tx.institutionCustomRole.delete({ where: { id: roleId } });
    });
    return { success: true };
  }

  private async assertModulePermission(userId: string, modulePath: string, action: keyof PermissionFlags) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath } }, select: { view: true, create: true, approve: true, export: true } });
    const flags = override ?? effectivePermissions(user.role, []).find((item) => item.path === modulePath);
    if (!flags?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to ${systemModules.find((item) => item.path === modulePath)?.label ?? modulePath}.`);
  }

  private async hasModulePermission(userId: string, modulePath: string, action: keyof PermissionFlags): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath } }, select: { view: true, create: true, approve: true, export: true } });
    const flags = override ?? effectivePermissions(user.role, []).find((item) => item.path === modulePath);
    return Boolean(flags?.[action]);
  }

  async listInstitutionMembers(userId: string, query: { page?: string; pageSize?: string; search?: string; invitationPage?: string; invitationPageSize?: string }) {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') await this.assertModulePermission(userId, '/administration', 'view');
    const search = (query.search ?? '').trim().slice(0, 100);
    const memberWhere = { institutionId: actor.institutionId, ...(search ? { OR: [ { name: { contains: search, mode: 'insensitive' as const } }, { email: { contains: search, mode: 'insensitive' as const } }, { role: { contains: search, mode: 'insensitive' as const } } ] } : {}) };
    const invitationWhere = { institutionId: actor.institutionId, acceptedAt: null, ...(search ? { email: { contains: search, mode: 'insensitive' as const } } : {}) };
    const page = Number.parseInt(query.page ?? '', 10);
    const invitationPage = Number.parseInt(query.invitationPage ?? '', 10);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize ?? '10', 10) || 10));
    const invitationPageSize = Math.min(100, Math.max(1, Number.parseInt(query.invitationPageSize ?? String(pageSize), 10) || pageSize));
    const [members, totalMembers, activeCount, invitations, totalInvitations] = await Promise.all([
      this.prisma.user.findMany({ where: memberWhere, select: { id: true, name: true, email: true, role: true, active: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...(Number.isInteger(page) && page > 0 ? { skip: (page - 1) * pageSize, take: pageSize } : {}) }),
      this.prisma.user.count({ where: memberWhere }),
      this.prisma.user.count({ where: { institutionId: actor.institutionId, active: true } }),
      this.prisma.invitation.findMany({ where: invitationWhere, select: { id: true, email: true, role: true, expiresAt: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...(Number.isInteger(invitationPage) && invitationPage > 0 ? { skip: (invitationPage - 1) * invitationPageSize, take: invitationPageSize } : {}) }),
      this.prisma.invitation.count({ where: invitationWhere }),
    ]);
    return { members, invitations, totalMembers, activeCount, page: Number.isInteger(page) && page > 0 ? page : 1, pageSize, totalPages: Math.ceil(totalMembers / pageSize), totalInvitations, invitationPage: Number.isInteger(invitationPage) && invitationPage > 0 ? invitationPage : 1, invitationPageSize, invitationTotalPages: Math.ceil(totalInvitations / invitationPageSize) };
  }

  async inviteInstitutionMember(userId: string, input: { email?: unknown; role?: unknown }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid invitation request.');
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, include: { institution: { select: { id: true, name: true } } } });
    if (!actor?.active) throw new UnauthorizedException();
    await this.assertModulePermission(userId, '/administration', 'create');
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const role = typeof input.role === 'string' ? input.role.trim() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    if (!await this.isAssignableRole(actor.institutionId, role)) throw new BadRequestException('Choose a valid institution role.');
    if (role === 'Institution Administrator' && actor.role !== 'Institution Administrator') throw new ForbiddenException('Only an Institution Administrator can invite another administrator.');
    const member = await this.prisma.user.findUnique({ where: { institutionId_email: { institutionId: actor.institutionId, email } } });
    if (member) throw new ConflictException(member.active ? 'This person is already an institution member.' : 'This email already has an inactive account. Enable it in Administration.');
    const existing = await this.prisma.invitation.findFirst({ where: { institutionId: actor.institutionId, email, acceptedAt: null, expiresAt: { gt: new Date() } } });
    if (existing) throw new ConflictException('An active invitation has already been sent to this email.');
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + institutionInvitationLifetimeMs);
    const invitation = await this.prisma.invitation.create({ data: { institutionId: actor.institutionId, inviterId: actor.id, email, role, tokenHash: this.hash(token), expiresAt } });
    try { await this.email.sendInstitutionInvitation(email, actor.institution.name, actor.name, role, token); }
    catch (error) { await this.prisma.invitation.delete({ where: { id: invitation.id } }); throw error; }
    return { id: invitation.id, email, role, expiresAt: invitation.expiresAt };
  }

  async resendInstitutionInvitation(userId: string, invitationId: string) {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, include: { institution: { select: { id: true, name: true } } } });
    if (!actor?.active) throw new UnauthorizedException();
    await this.assertModulePermission(userId, '/administration', 'create');
    const invitation = await this.prisma.invitation.findFirst({ where: { id: invitationId, institutionId: actor.institutionId, acceptedAt: null } });
    if (!invitation) throw new NotFoundException('This invitation is no longer pending.');
    const token = randomBytes(32).toString('hex');
    const tokenHash = this.hash(token);
    const expiresAt = new Date(Date.now() + institutionInvitationLifetimeMs);
    const updated = await this.prisma.invitation.updateMany({ where: { id: invitation.id, acceptedAt: null, tokenHash: invitation.tokenHash }, data: { tokenHash, expiresAt, inviterId: actor.id } });
    if (updated.count !== 1) throw new ConflictException('This invitation changed while it was being resent. Refresh the directory and try again.');
    try {
      if (invitation.role === 'Student') {
        const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: invitation.email, mode: 'insensitive' } }, select: { name: true, studentNumber: true, programme: true } });
        if (!student) throw new NotFoundException('The student record linked to this setup email could not be found.');
        await this.email.sendStudentWelcome(invitation.email, actor.institution.name, student.name, student.studentNumber, student.programme, token);
      } else await this.email.sendInstitutionInvitation(invitation.email, actor.institution.name, actor.name, invitation.role, token);
    }
    catch (error) {
      await this.prisma.invitation.updateMany({ where: { id: invitation.id, acceptedAt: null, tokenHash }, data: { tokenHash: invitation.tokenHash, expiresAt: invitation.expiresAt, inviterId: invitation.inviterId } });
      throw error;
    }
    return { id: invitation.id, email: invitation.email, role: invitation.role, createdAt: invitation.createdAt, expiresAt };
  }

  async updateInstitutionMember(actorId: string, memberId: string, input: { role?: unknown; active?: unknown }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid member update.');
    const actor = await this.prisma.user.findUnique({ where: { id: actorId }, select: { institutionId: true, active: true, role: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') await this.assertModulePermission(actorId, '/administration', 'create');
    const data: { role?: string; active?: boolean } = {};
    if (input.role !== undefined) {
      if (typeof input.role !== 'string' || !await this.isAssignableRole(actor.institutionId, input.role)) throw new BadRequestException('Choose a valid institution role.');
      data.role = input.role;
    }
    if (input.active !== undefined) {
      if (typeof input.active !== 'boolean') throw new BadRequestException('active must be a boolean.');
      data.active = input.active;
    }
    if (!Object.keys(data).length) throw new BadRequestException('Provide a role or account status update.');
    const target = await this.prisma.user.findFirst({ where: { id: memberId, institutionId: actor.institutionId } });
    if (!target) throw new BadRequestException('This member does not belong to your institution.');
    if (target.role === 'Institution Administrator' && actor.role !== 'Institution Administrator') throw new ForbiddenException('Only an Institution Administrator can change another administrator account.');
    if (actorId === memberId && (data.active === false || (data.role && data.role !== 'Institution Administrator'))) throw new BadRequestException('You cannot remove your own administrator access.');
    if (target.role === 'Institution Administrator' && (data.active === false || (data.role && data.role !== 'Institution Administrator'))) {
      const otherAdmins = await this.prisma.user.count({ where: { institutionId: actor.institutionId, role: 'Institution Administrator', active: true, id: { not: memberId } } });
      if (otherAdmins === 0) throw new BadRequestException('The institution must retain at least one active administrator.');
    }
    const updated = await this.prisma.user.update({ where: { id: memberId }, data, select: { id: true, name: true, email: true, role: true, active: true } });
    return updated;
  }

  async acceptInstitutionInvitation(input: { token?: unknown; name?: unknown; password?: unknown }) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid invitation response.');
    const token = typeof input.token === 'string' ? input.token.trim() : '';
    let name = typeof input.name === 'string' ? input.name.trim() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    if (token.length !== 64 || !/^[a-f0-9]{64}$/.test(token)) throw new BadRequestException('This invitation link is invalid.');
    if (password.length < 8) throw new BadRequestException('Password must contain at least 8 characters.');
    if (password.length > 1024) throw new BadRequestException('Password must be no longer than 1024 characters.');
    const invitation = await this.prisma.invitation.findUnique({ where: { tokenHash: this.hash(token) }, include: { institution: { select: { name: true } } } });
    if (!invitation || invitation.acceptedAt || invitation.expiresAt <= new Date()) throw new BadRequestException('This invitation was already used, has expired, or is no longer valid. Ask your institution administrator to resend it from Administration; the new link is valid for seven days.');
    if (invitation.role === 'Student') {
      const student = await this.prisma.student.findFirst({ where: { institutionId: invitation.institutionId, email: { equals: invitation.email, mode: 'insensitive' } }, select: { name: true } });
      if (!student) throw new ConflictException('The student record linked to this account could not be found. Contact your institution.');
      name = student.name;
    } else if (name.length < 2 || name.length > 120) throw new BadRequestException('Enter your full name.');
    const passwordHash = await argon2.hash(password);
    const user = await this.prisma.$transaction(async (tx) => {
      let account = await tx.user.findUnique({ where: { institutionId_email: { institutionId: invitation.institutionId, email: invitation.email } } });
      if (account) {
        if (invitation.role !== 'Student' || account.role !== 'Student' || !account.active) throw new ConflictException('An account already exists for this invitation email. Sign in or contact your institution administrator.');
        account = await tx.user.update({ where: { id: account.id }, data: { name, passwordHash, refreshHash: null } });
      } else account = await tx.user.create({ data: { institutionId: invitation.institutionId, email: invitation.email, name, role: invitation.role, passwordHash, active: true } });
      const accepted = await tx.invitation.updateMany({ where: { id: invitation.id, tokenHash: this.hash(token), acceptedAt: null, expiresAt: { gt: new Date() } }, data: { acceptedAt: new Date() } });
      if (accepted.count !== 1) throw new ConflictException('This invitation has already been used or expired. Ask your institution to send another.');
      return account;
    }).catch((error: unknown) => { if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('An account already exists for this invitation email. Sign in or contact your institution administrator.'); throw error; });
    return { ...(await this.issue(user)), institutionName: invitation.institution.name };
  }

  async getAcademicStructure(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, name: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    await this.assertModulePermission(userId, '/academics', 'view');
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: user.institutionId } });
    const data = (config?.data ?? { units: [], departments: [], programmes: [], tutorAssignments: [] }) as Record<string, unknown>;
    const storedAssignments = Array.isArray(data.tutorAssignments) ? data.tutorAssignments : [];
    const assignmentIds = storedAssignments.map((item) => item && typeof item === 'object' ? (item as Record<string, unknown>).tutorUserId : undefined).filter((id): id is string => typeof id === 'string');
    const institutionTutors = assignmentIds.length ? await this.prisma.user.findMany({ where: { institutionId: user.institutionId, active: true, role: { notIn: nonStaffRoles }, id: { in: assignmentIds } }, select: { id: true, name: true } }) : [];
    const tutorNamesById = new Map(institutionTutors.map((item) => [item.id, item.name]));
    const assignments = storedAssignments.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const row = item as Record<string, unknown>;
      return typeof row.tutorUserId === 'string' && tutorNamesById.has(row.tutorUserId);
    }).map((item) => ({ ...(item as Record<string, unknown>), tutorName: tutorNamesById.get((item as Record<string, unknown>).tutorUserId as string) }));
    const canViewAssignments = ['Institution Administrator', 'Registrar'].includes(user.role);
    const tutorAssignments = canViewAssignments ? assignments : user.role === 'Class Tutor'
      ? assignments.filter((assignment) => Boolean(assignment && typeof assignment === 'object' && 'tutorUserId' in assignment && assignment.tutorUserId === userId))
      : [];
    return { ...data, tutorAssignments };
  }

  async updateAcademicStructure(userId: string, input: unknown) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Academic structure must be an object.');
    const data = input as Record<string, unknown>;
    const current = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: user.institutionId } });
    const existing = current?.data && typeof current.data === 'object' && !Array.isArray(current.data) ? current.data as Record<string, unknown> : {};
    if (!(await this.hasModulePermission(userId, '/academics', 'create'))) {
      if (user.role === 'Class Tutor' && await this.hasModulePermission(userId, '/teaching-staff', 'create')) return this.updateOwnTutorSchedule(userId, user.institutionId, data, existing);
      await this.assertModulePermission(userId, '/academics', 'create');
    }
    const keys = ['units', 'departments', 'programmes', 'tutorAssignments'] as const;
    for (const key of keys) {
      if (data[key] !== undefined && !Array.isArray(data[key])) throw new BadRequestException(`${key} must be a list.`);
      const maximum = key === 'departments' || key === 'programmes' ? 5000 : key === 'units' ? 500 : 1000;
      if (Array.isArray(data[key]) && data[key].length > maximum) throw new BadRequestException(`${key} cannot contain more than ${maximum} records.`);
    }
    const units = (data.units ?? existing.units ?? []) as unknown[];
    const departments = (data.departments ?? existing.departments ?? []) as unknown[];
    const programmes = (data.programmes ?? existing.programmes ?? []) as unknown[];
    let assignments = (data.tutorAssignments ?? existing.tutorAssignments ?? []) as unknown[];
    if (data.tutorAssignments === undefined && assignments.length) {
      const candidates = assignments.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item) && typeof (item as Record<string, unknown>).tutorUserId === 'string'));
      const memberIds = candidates.map((item) => item.tutorUserId as string);
      const activeTutors = memberIds.length ? await this.prisma.user.findMany({ where: { institutionId: user.institutionId, active: true, role: { notIn: nonStaffRoles }, id: { in: memberIds } }, select: { id: true, name: true } }) : [];
      const names = new Map(activeTutors.map((item) => [item.id, item.name]));
      assignments = candidates.filter((item) => names.has(item.tutorUserId as string)).map((item) => ({ ...item, tutorName: names.get(item.tutorUserId as string) }));
    }
    const rows = (values: unknown[], key: string, required: string[]) => values.map((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException(`${key}[${index}] must be an object.`);
      const row = value as Record<string, unknown>;
      for (const field of required) if (typeof row[field] !== 'string' || !(row[field] as string).trim() || (row[field] as string).length > 200) throw new BadRequestException(`${key}[${index}].${field} must be a non-empty string of at most 200 characters.`);
      return row;
    });
    const unitRows = rows(units, 'units', ['id', 'name', 'type']);
    const departmentRows = rows(departments, 'departments', ['id', 'name']);
    const programmeRows = rows(programmes, 'programmes', ['id', 'name']);
    const assignmentRows = rows(assignments, 'tutorAssignments', ['tutorUserId', 'tutorName']);
    const uniqueNames = (records: Record<string, unknown>[], key: string) => {
      const names = records.map((row) => String(row.name).trim().toLowerCase());
      if (new Set(names).size !== names.length) throw new BadRequestException(`${key} names must be unique.`);
    };
    uniqueNames(unitRows, 'units'); uniqueNames(departmentRows, 'departments'); uniqueNames(programmeRows, 'programmes');
    const uniqueIds = (records: Record<string, unknown>[], key: string) => {
      const ids = records.map((row) => row.id);
      if (new Set(ids).size !== ids.length) throw new BadRequestException(`${key} record IDs must be unique.`);
    };
    uniqueIds(unitRows, 'units'); uniqueIds(departmentRows, 'departments'); uniqueIds(programmeRows, 'programmes');
    const unitIds = new Set(unitRows.map((row) => row.id));
    const departmentIds = new Set(departmentRows.map((row) => row.id));
    const programmeNames = new Set(programmeRows.map((row) => String(row.name).trim().toLowerCase()));
    const tutorIds = assignmentRows.map((row) => row.tutorUserId);
    if (tutorIds.some((id) => typeof id !== 'string') || new Set(tutorIds).size !== tutorIds.length) throw new BadRequestException('Tutor assignments must have unique institution member IDs.');
    const tutors = await this.prisma.user.findMany({ where: { institutionId: user.institutionId, active: true, id: { in: tutorIds as string[] }, role: { notIn: nonStaffRoles } }, select: { id: true, name: true } });
    if (tutors.length !== tutorIds.length) throw new BadRequestException('Every assigned tutor must be an active staff member in this institution. Invite them through Administration or Teaching staff first.');
    const tutorById = new Map(tutors.map((tutor) => [tutor.id, tutor]));
    for (const row of assignmentRows) row.tutorName = tutorById.get(row.tutorUserId as string)?.name;
    for (const row of unitRows) {
      const id = row.parentUnitId;
      if (id !== undefined && id !== null && id !== '' && (typeof id !== 'string' || !unitIds.has(id))) throw new BadRequestException('units.parentUnitId refers to an unknown unit.');
      if (id === row.id) throw new BadRequestException('An organizational unit cannot be its own parent.');
    }
    for (const row of departmentRows) {
      const id = row.unitId;
      if (id !== undefined && id !== null && id !== '' && (typeof id !== 'string' || !unitIds.has(id))) throw new BadRequestException('departments.unitId refers to an unknown unit.');
    }
    for (const row of programmeRows) {
      const unitId = row.unitId;
      const departmentId = row.departmentId;
      if (unitId !== undefined && unitId !== null && unitId !== '' && (typeof unitId !== 'string' || !unitIds.has(unitId))) throw new BadRequestException('programmes.unitId refers to an unknown unit.');
      if (departmentId !== undefined && departmentId !== null && departmentId !== '' && (typeof departmentId !== 'string' || !departmentIds.has(departmentId))) throw new BadRequestException('programmes.departmentId refers to an unknown department.');
      if (row.type !== undefined && row.type !== 'Academic' && row.type !== 'Professional') throw new BadRequestException('Programme type must be Academic or Professional.');
      if (row.type === 'Professional' && (!Number.isInteger(row.durationValue) || Number(row.durationValue) < 1 || Number(row.durationValue) > 120 || (row.durationUnit !== 'Weeks' && row.durationUnit !== 'Months'))) throw new BadRequestException('Professional programmes need a duration of 1 to 120 weeks or months.');
    }
    for (const unit of unitRows) {
      const seen = new Set([unit.id]);
      let parentId = unit.parentUnitId;
      while (typeof parentId === 'string') {
        if (seen.has(parentId)) throw new BadRequestException('Organizational unit parent relationships cannot contain a cycle.');
        seen.add(parentId);
        parentId = unitRows.find((candidate) => candidate.id === parentId)?.parentUnitId;
      }
    }
    for (const programme of programmeRows) if (programme.departmentId && programme.unitId) throw new BadRequestException('A programme can belong to a department or a unit, not both.');
    for (const [index, row] of assignmentRows.entries()) {
      if (!Array.isArray(row.programmes) || row.programmes.some((name) => typeof name !== 'string' || !name.trim() || name.length > 200)) throw new BadRequestException(`tutorAssignments[${index}].programmes must be a list of programme names.`);
      if (new Set((row.programmes as string[]).map((name) => name.trim().toLowerCase())).size !== (row.programmes as string[]).length || (row.programmes as string[]).some((name) => !programmeNames.has(name.trim().toLowerCase()))) throw new BadRequestException(`tutorAssignments[${index}].programmes must reference unique existing programmes.`);
      if (row.fixedLectureTimes !== undefined && !Array.isArray(row.fixedLectureTimes)) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes must be a list.`);
      const slots = (row.fixedLectureTimes ?? []) as unknown[];
      for (const [slotIndex, slot] of slots.entries()) {
        if (!slot || typeof slot !== 'object' || Array.isArray(slot)) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes[${slotIndex}] must be an object.`);
        const lecture = slot as Record<string, unknown>;
        for (const field of ['id', 'title', 'programme', 'cohort', 'day', 'startTime', 'endTime', 'location']) if (typeof lecture[field] !== 'string' || !(lecture[field] as string).trim() || (lecture[field] as string).length > 200) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes[${slotIndex}].${field} must be a non-empty string of at most 200 characters.`);
        if (!programmeNames.has((lecture.programme as string).trim().toLowerCase()) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(lecture.startTime as string) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(lecture.endTime as string) || (lecture.endTime as string) <= (lecture.startTime as string)) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes[${slotIndex}] has an invalid programme or time range.`);
      }
    }
    const teachingOptions = data.teachingOptions ?? existing.teachingOptions ?? { lectureTitles: [], cohorts: [], locations: [] };
    if (!teachingOptions || typeof teachingOptions !== 'object' || Array.isArray(teachingOptions)) throw new BadRequestException('teachingOptions must be an object.');
    for (const key of ['lectureTitles', 'cohorts', 'locations']) { const values = (teachingOptions as Record<string, unknown>)[key]; if (!Array.isArray(values) || values.length > 500 || values.some((value) => typeof value !== 'string' || !value.trim() || value.length > 200) || new Set((values as string[]).map((value) => value.trim().toLowerCase())).size !== values.length) throw new BadRequestException(`teachingOptions.${key} must contain up to 500 unique non-empty names.`); }
    const json = JSON.parse(JSON.stringify({ ...existing, units, departments, programmes, tutorAssignments: assignments, teachingOptions }));
    const saved = (await this.prisma.institutionAcademicConfig.upsert({ where: { institutionId: user.institutionId }, create: { institutionId: user.institutionId, data: json }, update: { data: json } })).data;
    const previous = Array.isArray(existing.tutorAssignments) ? existing.tutorAssignments as Record<string, unknown>[] : [];
    const createdSlots = (assignments as Record<string, unknown>[]).flatMap((assignment) => {
      const prior = previous.find((item) => item.tutorUserId === assignment.tutorUserId);
      const oldIds = new Set(Array.isArray(prior?.fixedLectureTimes) ? (prior!.fixedLectureTimes as Record<string, unknown>[]).map((slot) => slot.id) : []);
      const slots = Array.isArray(assignment.fixedLectureTimes) ? assignment.fixedLectureTimes as Record<string, unknown>[] : [];
      return slots.filter((slot) => !oldIds.has(slot.id)).map((slot) => ({ assignment, slot }));
    });
    for (const { assignment, slot } of createdSlots) {
      const recipient = await this.prisma.user.findFirst({ where: { id: String(assignment.tutorUserId), institutionId: user.institutionId, active: true }, select: { email: true, name: true } });
      if (!recipient) continue;
      const subject = 'New teaching assignment';
      const body = `Hello ${recipient.name}, you have been assigned ${String(slot.title)} (${String(slot.programme)}, ${String(slot.cohort)}) on ${String(slot.day)} from ${String(slot.startTime)} to ${String(slot.endTime)} at ${String(slot.location)}.`;
      const institution = await this.prisma.institution.findUnique({ where: { id: user.institutionId }, select: { name: true } });
      const notice = await this.prisma.announcement.create({ data: { institutionId: user.institutionId, createdById: userId, createdByName: 'CESMAS', subject, body, audience: 'Assigned staff', channel: 'Email and in-app notification', status: 'SENDING', recipients: { create: [{ email: recipient.email, channel: 'IN_APP', status: 'DELIVERED', deliveredAt: new Date() }, { email: recipient.email, channel: 'EMAIL', status: 'PENDING' }] } } });
      try {
        await this.email.sendAnnouncement(recipient.email, institution?.name ?? 'CESMAS', subject, body);
        await this.prisma.announcementRecipient.update({ where: { announcementId_email_channel: { announcementId: notice.id, email: recipient.email, channel: 'EMAIL' } }, data: { status: 'DELIVERED', deliveredAt: new Date(), failureReason: null } });
        await this.prisma.announcement.update({ where: { id: notice.id }, data: { status: 'SENT', sentAt: new Date() } });
      } catch (error) {
        const reason = error instanceof Error ? error.message.slice(0, 500) : 'Email delivery failed.';
        await this.prisma.announcementRecipient.update({ where: { announcementId_email_channel: { announcementId: notice.id, email: recipient.email, channel: 'EMAIL' } }, data: { status: 'FAILED', failureReason: reason } });
        await this.prisma.announcement.update({ where: { id: notice.id }, data: { status: 'PARTIAL', sentAt: new Date() } });
        this.logger.warn(`Teaching assignment email failed for ${recipient.email}: ${reason}`);
      }
    }
    return saved;
  }

  private async updateOwnTutorSchedule(userId: string, institutionId: string, input: Record<string, unknown>, existing: Record<string, unknown>) {
    for (const key of ['units', 'departments', 'programmes']) {
      if (input[key] !== undefined && JSON.stringify(input[key]) !== JSON.stringify(existing[key] ?? [])) throw new ForbiddenException('Class Tutors can only update their own fixed lecture times.');
    }
    const stored = Array.isArray(existing.tutorAssignments) ? existing.tutorAssignments : [];
    const own = stored.find((item) => Boolean(item && typeof item === 'object' && (item as Record<string, unknown>).tutorUserId === userId)) as Record<string, unknown> | undefined;
    if (!own) throw new ForbiddenException('You do not have an active tutor assignment.');
    if (!Array.isArray(input.tutorAssignments) || input.tutorAssignments.length !== 1) throw new BadRequestException('Update only your own tutor schedule.');
    const submitted = input.tutorAssignments[0] as Record<string, unknown>;
    if (!submitted || submitted.tutorUserId !== userId || JSON.stringify(submitted.programmes) !== JSON.stringify(own.programmes)) throw new ForbiddenException('Class Tutors cannot change tutor identity or programme assignments.');
    if (!Array.isArray(submitted.fixedLectureTimes) || submitted.fixedLectureTimes.length > 1000) throw new BadRequestException('fixedLectureTimes must be a valid list.');
    const programmes = Array.isArray(own.programmes) ? own.programmes as string[] : [];
    const slotIds = new Set<string>();
    const slots = submitted.fixedLectureTimes.map((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException(`fixedLectureTimes[${index}] must be an object.`);
      const slot = value as Record<string, unknown>;
      for (const field of ['id', 'title', 'programme', 'cohort', 'day', 'startTime', 'endTime', 'location']) if (typeof slot[field] !== 'string' || !(slot[field] as string).trim() || (slot[field] as string).length > 200) throw new BadRequestException(`fixedLectureTimes[${index}].${field} is invalid.`);
      if (slotIds.has(slot.id as string)) throw new BadRequestException('Lecture time IDs must be unique.');
      slotIds.add(slot.id as string);
      if (!programmes.includes(slot.programme as string) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot.startTime as string) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot.endTime as string) || (slot.endTime as string) <= (slot.startTime as string)) throw new BadRequestException(`fixedLectureTimes[${index}] has an invalid programme or time range.`);
      return slot;
    });
    const member = await this.prisma.user.findFirst({ where: { id: userId, institutionId, active: true, role: 'Class Tutor' }, select: { name: true } });
    if (!member) throw new UnauthorizedException();
    const updatedOwn = { ...own, tutorName: member.name, fixedLectureTimes: slots };
    const tutorAssignments = stored.map((item) => (item as Record<string, unknown>).tutorUserId === userId ? updatedOwn : item);
    const json = JSON.parse(JSON.stringify({ ...existing, tutorAssignments }));
    await this.prisma.institutionAcademicConfig.upsert({ where: { institutionId }, create: { institutionId, data: json }, update: { data: json } });
    return { ...json, tutorAssignments: [updatedOwn] };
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

  private async requireInstitutionAdministrator(userId: string) {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, active: true, role: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') throw new ForbiddenException('Only an Institution Administrator can manage institution roles.');
    return actor;
  }

  private validateCustomRoleName(value: unknown): string {
    if (typeof value !== 'string') throw new BadRequestException('Enter a role name.');
    const name = value.trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 60 || !/^[\p{L}\p{N}][\p{L}\p{N} .&'()_-]*$/u.test(name)) throw new BadRequestException('Use 2–60 letters, numbers, spaces or basic punctuation for the role name.');
    return name;
  }

  private async isKnownRole(institutionId: string, role: string): Promise<boolean> {
    if (institutionRoles.includes(role as typeof institutionRoles[number])) {
      const definition = await this.prisma.institutionSystemRoleDefinition.findUnique({ where: { institutionId_roleKey: { institutionId, roleKey: role } }, select: { enabled: true } });
      return definition?.enabled !== false;
    }
    return Boolean(await this.prisma.institutionCustomRole.findUnique({ where: { institutionId_name: { institutionId, name: role } }, select: { id: true } }));
  }

  private async assertUniqueCustomRoleName(institutionId: string, name: string, excludeId?: string) {
    const definitions = await this.prisma.institutionSystemRoleDefinition.findMany({ where: { institutionId }, select: { displayName: true } });
    if (institutionRoles.some((role) => role.toLocaleLowerCase() === name.toLocaleLowerCase()) || definitions.some((role) => role.displayName.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new ConflictException('That name is reserved for a system role.');
    const roles = await this.prisma.institutionCustomRole.findMany({ where: { institutionId }, select: { id: true, name: true } });
    if (roles.some((role) => role.id !== excludeId && role.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new ConflictException('A role with this name already exists.');
  }

  private async isAssignableRole(institutionId: string, role: string): Promise<boolean> {
    const assignableBuiltIns = institutionRoles.filter((name) => !['Applicant', 'Student', 'Parent / Sponsor', 'Alumnus'].includes(name));
    if (assignableBuiltIns.includes(role as typeof assignableBuiltIns[number])) return this.isKnownRole(institutionId, role);
    return Boolean(await this.prisma.institutionCustomRole.findUnique({ where: { institutionId_name: { institutionId, name: role } }, select: { id: true } }));
  }

  private async assertUniqueSystemRoleDisplayName(institutionId: string, name: string, roleKey: string) {
    if (institutionRoles.some((role) => role !== roleKey && role.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new ConflictException('That name is reserved for another system role.');
    const [definitions, customRoles] = await Promise.all([
      this.prisma.institutionSystemRoleDefinition.findMany({ where: { institutionId, roleKey: { not: roleKey } }, select: { displayName: true } }),
      this.prisma.institutionCustomRole.findMany({ where: { institutionId }, select: { name: true } }),
    ]);
    if (definitions.some((role) => role.displayName.toLocaleLowerCase() === name.toLocaleLowerCase()) || customRoles.some((role) => role.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new ConflictException('A role with this name already exists.');
  }

  private isPrismaUniqueConstraint(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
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

  private async issue(user: { id: string; email: string; name: string; role: string; institutionId?: string }, sessionExpiresAt = Date.now() + 24 * 60 * 60_000) {
    const remainingSeconds = Math.floor((sessionExpiresAt - Date.now()) / 1000);
    if (remainingSeconds <= 0) throw new UnauthorizedException('Your 24-hour session has expired. Sign in again to continue.');
    const payload = { sub: user.id, email: user.email, role: user.role, sessionExpiresAt };
    const accessToken = await this.jwt.signAsync(payload, { expiresIn: Math.min(15 * 60, remainingSeconds) });
    const refreshToken = await this.jwt.signAsync(payload, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'), expiresIn: remainingSeconds });
    await this.prisma.user.update({ where: { id: user.id }, data: { refreshHash: this.hash(refreshToken) } });
    return { accessToken, refreshToken, sessionExpiresAt: new Date(sessionExpiresAt).toISOString(), ...(user.institutionId ? { institutionId: user.institutionId } : {}), user: { id: user.id, email: user.email, name: user.name, role: user.role } };
  }

  async refresh(token: string) {
    try {
      const data = await this.jwt.verifyAsync<{ sub: string; sessionExpiresAt?: number; iat?: number }>(token, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET') });
      const user = await this.prisma.user.findUnique({ where: { id: data.sub } });
      if (!user?.active || user.refreshHash !== this.hash(token)) throw new UnauthorizedException();
      const sessionExpiresAt = data.sessionExpiresAt ?? (data.iat ? (data.iat + 24 * 60 * 60) * 1000 : Date.now() + 24 * 60 * 60_000);
      return this.issue(user, sessionExpiresAt);
    } catch { throw new UnauthorizedException('Refresh token is invalid or expired'); }
  }

  async logout(userId: string) {
    await this.prisma.user.updateMany({ where: { id: userId }, data: { refreshHash: null } });
    return { success: true };
  }

  async onboardInstitution(input: OnboardInstitutionDto) {
    const slug = input.slug.trim().toLowerCase();
    const email = input.ownerEmail.trim().toLowerCase();
    const contactEmail = input.contactEmail.trim().toLowerCase();
    try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }).format(new Date()); }
    catch { throw new BadRequestException('Choose a valid institution timezone.'); }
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
