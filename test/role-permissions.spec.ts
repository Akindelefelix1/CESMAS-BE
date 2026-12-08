import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../src/auth/auth.service';
import { EmailService } from '../src/auth/email.service';
import { defaultPermissions, systemModules } from '../src/auth/role-permissions';
import { PrismaService } from '../src/database/prisma.service';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';

describe('institution role permissions', () => {
  const prisma = {
    user: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    institutionRolePermission: { findMany: jest.fn(), findUnique: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
    institutionAcademicConfig: { findUnique: jest.fn(), upsert: jest.fn() },
    invitation: { findFirst: jest.fn(), create: jest.fn(), delete: jest.fn() },
    $transaction: jest.fn(),
  };
  const email = { sendInstitutionInvitation: jest.fn().mockResolvedValue(undefined) };
  const auth = new AuthService(prisma as unknown as PrismaService, {} as JwtService, {} as ConfigService, email as unknown as EmailService);
  beforeEach(() => { jest.clearAllMocks(); prisma.institutionRolePermission.findMany.mockResolvedValue([]); prisma.institutionRolePermission.findUnique.mockResolvedValue(null); prisma.$transaction.mockImplementation((callback) => callback(prisma)); });

  it('returns persisted permissions for the active account role', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Class Tutor' });
    prisma.institutionRolePermission.findMany.mockResolvedValue([{ modulePath: '/academics', view: false, create: false, approve: false, export: false }]);
    const result = await auth.getAccessPolicy('tutor-1');
    expect(result.role).toBe('Class Tutor');
    expect(result.modules).toHaveLength(systemModules.length);
    expect(result.modules.find((module) => module.path === '/academics')?.view).toBe(false);
    expect(result.modules.find((module) => module.path === '/attendance')?.view).toBe(true);
  });

  it('fails closed for unknown roles and rejects actions without view access', async () => {
    expect(defaultPermissions('Unexpected Role').every((module) => !module.view && !module.create && !module.approve && !module.export)).toBe(true);
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    const modules: Array<Record<string, unknown>> = systemModules.map((module) => ({ ...module, view: false, create: false, approve: false, export: false }));
    modules[0] = { ...modules[0], create: true };
    await expect(auth.updateRolePermissions('admin-1', { role: 'Lecturer', modules })).rejects.toBeInstanceOf(BadRequestException);
    await expect(auth.updateRolePermissions('admin-1', null as never)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('prevents administrators from removing their user-management access', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    const modules = systemModules.map((module) => ({ ...module, view: true, create: false, approve: false, export: false }));
    await expect(auth.updateRolePermissions('admin-1', { role: 'Institution Administrator', modules })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows an active institution administrator to update member roles even if an old tab permission override removed create access', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    prisma.user.findFirst.mockResolvedValue({ id: 'member-1', institutionId: 'institution-1', role: 'Class Tutor', active: true });
    prisma.user.update.mockResolvedValue({ id: 'member-1', name: 'Tutor', email: 'tutor@example.edu', role: 'Lecturer', active: true });
    await expect(auth.updateInstitutionMember('admin-1', 'member-1', { role: 'Lecturer' })).resolves.toMatchObject({ role: 'Lecturer' });
    expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'member-1' }, data: { role: 'Lecturer' } }));
  });

  it('rejects malformed invitation bodies and accepts normal email syntax for valid requests', async () => {
    await expect(auth.inviteInstitutionMember('admin-1', null as never)).rejects.toBeInstanceOf(BadRequestException);
    await expect(auth.acceptInstitutionInvitation(null as never)).rejects.toBeInstanceOf(BadRequestException);
    await expect(auth.updateInstitutionMember('admin-1', 'member-1', null as never)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts a standard Gmail address for a Class Tutor invitation', async () => {
    const actor = { id: 'admin-1', institutionId: 'institution-1', active: true, role: 'Institution Administrator', name: 'Admin', institution: { id: 'institution-1', name: 'Cephas University' } };
    prisma.user.findUnique.mockResolvedValueOnce(actor).mockResolvedValueOnce(actor).mockResolvedValueOnce(null);
    prisma.invitation.findFirst.mockResolvedValue(null);
    prisma.invitation.create.mockResolvedValue({ id: 'invite-1', expiresAt: new Date('2026-12-15T00:00:00Z') });
    const result = await auth.inviteInstitutionMember('admin-1', { email: 'hisgrace2705@gmail.com', role: 'Class Tutor' });
    expect(result.email).toBe('hisgrace2705@gmail.com');
    expect(email.sendInstitutionInvitation).toHaveBeenCalledWith('hisgrace2705@gmail.com', 'Cephas University', 'Admin', 'Class Tutor', expect.any(String));
  });

  it('saves one complete tab matrix atomically for the selected role', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    const modules = systemModules.map((module) => ({ ...module, view: module.path !== '/finance', create: module.path === '/administration', approve: false, export: false }));
    const result = await auth.updateRolePermissions('admin-1', { role: 'Lecturer', modules });
    expect(prisma.institutionRolePermission.deleteMany).toHaveBeenCalledWith({ where: { institutionId: 'institution-1', role: 'Lecturer' } });
    expect(prisma.institutionRolePermission.createMany).toHaveBeenCalledWith({ data: expect.arrayContaining([expect.objectContaining({ modulePath: '/finance', role: 'Lecturer', view: false })]) });
    expect(result.modules).toHaveLength(systemModules.length);
  });

  it('rejects incomplete permission matrices and non-administrator updates', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    await expect(auth.updateRolePermissions('admin-1', { role: 'Lecturer', modules: [] })).rejects.toBeInstanceOf(BadRequestException);
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Registrar' });
    await expect(auth.updateRolePermissions('registrar-1', { role: 'Lecturer', modules: systemModules })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a Class Tutor change only their own fixed schedule, preserving other tutor assignments', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Class Tutor' });
    prisma.user.findFirst.mockResolvedValue({ name: 'Tutor One' });
    const units = [{ id: 'unit-1', name: 'Faculty', type: 'Faculty' }];
    const programmes = [{ id: 'programme-1', name: 'Computing' }];
    const slot = { id: 'lecture-1', title: 'Programming', programme: 'Computing', cohort: 'Year 1', day: 'Monday', startTime: '09:00', endTime: '10:00', location: 'Room 1' };
    const current = { units, departments: [], programmes, tutorAssignments: [{ tutorUserId: 'tutor-1', tutorName: 'Tutor One', programmes: ['Computing'], fixedLectureTimes: [] }, { tutorUserId: 'tutor-2', tutorName: 'Tutor Two', programmes: ['Computing'], fixedLectureTimes: [] }] };
    prisma.institutionAcademicConfig.findUnique.mockResolvedValue({ data: current });
    prisma.institutionAcademicConfig.upsert.mockImplementation(async (input) => ({ data: input.update.data }));
    const result = await auth.updateAcademicStructure('tutor-1', { ...current, tutorAssignments: [{ ...current.tutorAssignments[0], fixedLectureTimes: [slot] }] });
    const persisted = prisma.institutionAcademicConfig.upsert.mock.calls[0]?.[0].update.data;
    expect(persisted.tutorAssignments).toHaveLength(2);
    expect(persisted.tutorAssignments[0].fixedLectureTimes).toEqual([slot]);
    expect(result.tutorAssignments).toHaveLength(1);
  });
});

describe('JWT account state enforcement', () => {
  const jwt = { verifyAsync: jest.fn() };
  const prisma = { user: { findFirst: jest.fn() } };
  const guard = new JwtAuthGuard(jwt as never, prisma as never);
  const contextFor = (authorization = 'Bearer signed-token') => ({
    switchToHttp: () => ({ getRequest: () => ({ headers: { authorization } }) }),
  }) as never;
  beforeEach(() => jest.clearAllMocks());

  it('uses current database role and email for an active session', async () => {
    jwt.verifyAsync.mockResolvedValue({ sub: 'member-1', email: 'old@example.com', role: 'Lecturer' });
    prisma.user.findFirst.mockResolvedValue({ id: 'member-1', email: 'new@example.com', role: 'Registrar' });
    const request: any = { headers: { authorization: 'Bearer signed-token' } };
    const context: any = { switchToHttp: () => ({ getRequest: () => request }) };
    expect(await guard.canActivate(context)).toBe(true);
    expect(request.authUser).toEqual({ sub: 'member-1', email: 'new@example.com', role: 'Registrar' });
  });

  it('revokes tokens as soon as the account is disabled or missing', async () => {
    jwt.verifyAsync.mockResolvedValue({ sub: 'member-1', email: 'member@example.com', role: 'Lecturer' });
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(guard.canActivate(contextFor())).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
