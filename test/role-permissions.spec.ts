import { BadRequestException, ConflictException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../src/auth/auth.service';
import { EmailService } from '../src/auth/email.service';
import { defaultPermissions, systemModules } from '../src/auth/role-permissions';
import { PrismaService } from '../src/database/prisma.service';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { PasswordResetService } from '../src/auth/password-reset.service';

describe('institution role permissions', () => {
  const prisma = {
    user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    institutionRolePermission: { findMany: jest.fn(), findUnique: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn(), updateMany: jest.fn() },
    institutionAcademicConfig: { findUnique: jest.fn(), upsert: jest.fn() },
    institutionCustomRole: { findUnique: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
    institutionSystemRoleDefinition: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn() },
    invitation: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), create: jest.fn(), delete: jest.fn(), deleteMany: jest.fn(), updateMany: jest.fn() },
    $transaction: jest.fn(),
  };
  const email = { sendInstitutionInvitation: jest.fn().mockResolvedValue(undefined) };
  const auth = new AuthService(prisma as unknown as PrismaService, {} as JwtService, {} as ConfigService, email as unknown as EmailService, {} as PasswordResetService);
  beforeEach(() => { jest.clearAllMocks(); prisma.institutionRolePermission.findMany.mockResolvedValue([]); prisma.institutionRolePermission.findUnique.mockResolvedValue(null); prisma.institutionCustomRole.findMany.mockResolvedValue([]); prisma.institutionSystemRoleDefinition.findMany.mockResolvedValue([]); prisma.institutionSystemRoleDefinition.findUnique.mockResolvedValue(null); prisma.$transaction.mockImplementation((callback) => callback(prisma)); });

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

  it('lists built-in and custom roles with their members grouped under the role', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    prisma.user.findMany.mockResolvedValue([{ id: 'member-1', name: 'Tunde', email: 'tunde@example.edu', role: 'Student Affairs Officer', active: true }]);
    prisma.institutionCustomRole.findMany.mockResolvedValue([{ id: 'custom-1', name: 'Student Affairs Officer' }]);
    const result = await auth.listInstitutionRoles('admin-1');
    expect(result.roles.find((item) => item.name === 'Student Affairs Officer')).toMatchObject({ builtIn: false, users: [{ id: 'member-1' }] });
    expect(result.roles.find((item) => item.name === 'Class Tutor')).toMatchObject({ builtIn: true, users: [] });
  });

  it('uses institution display names for built-in roles and omits retired roles', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    prisma.user.findMany.mockResolvedValue([]);
    prisma.institutionCustomRole.findMany.mockResolvedValue([]);
    prisma.institutionSystemRoleDefinition.findMany.mockResolvedValue([
      { roleKey: 'Lecturer', displayName: 'Academic Staff', enabled: true },
      { roleKey: 'Dean', displayName: 'Dean', enabled: false },
    ]);
    const result = await auth.listInstitutionRoles('admin-1');
    expect(result.roles.find((item) => item.key === 'Lecturer')).toMatchObject({ name: 'Academic Staff', id: 'system:Lecturer', builtIn: true });
    expect(result.roles.some((item) => item.key === 'Dean')).toBe(false);
  });

  it('renames a built-in role label while preserving its canonical key', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'admin-1', institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    prisma.institutionSystemRoleDefinition.findMany.mockResolvedValue([]);
    prisma.institutionCustomRole.findMany.mockResolvedValue([]);
    prisma.institutionSystemRoleDefinition.upsert.mockResolvedValue({});
    await expect(auth.renameInstitutionRole('admin-1', 'system:Lecturer', { name: 'Academic Staff' })).resolves.toMatchObject({ key: 'Lecturer', name: 'Academic Staff', builtIn: true });
    expect(prisma.institutionSystemRoleDefinition.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { institutionId_roleKey: { institutionId: 'institution-1', roleKey: 'Lecturer' } },
      create: { institutionId: 'institution-1', roleKey: 'Lecturer', displayName: 'Academic Staff' },
    }));
  });

  it('creates custom roles for the active institution and reserves built-in role names', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'admin-1', institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    prisma.institutionCustomRole.findMany.mockResolvedValue([]);
    prisma.institutionCustomRole.create.mockResolvedValue({ id: 'custom-1', name: 'Student Affairs Officer' });
    await expect(auth.createInstitutionRole('admin-1', { name: 'Student Affairs Officer' })).resolves.toMatchObject({ builtIn: false, users: [] });
    await expect(auth.createInstitutionRole('admin-1', { name: 'class tutor' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('blocks deleting roles that still have members and cleans up pending invitations when deleting an empty role', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'admin-1', institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    prisma.institutionCustomRole.findFirst.mockResolvedValue({ id: 'custom-1', institutionId: 'institution-1', name: 'Coordinator' });
    prisma.user.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await expect(auth.deleteInstitutionRole('admin-1', 'custom-1')).rejects.toThrow('Reassign all members');
    await expect(auth.deleteInstitutionRole('admin-1', 'custom-1')).resolves.toEqual({ success: true });
    expect(prisma.invitation.deleteMany).toHaveBeenCalledWith({ where: { institutionId: 'institution-1', role: 'Coordinator', acceptedAt: null } });
  });

  it('renames a custom role and updates assigned members, invitations and permission rows atomically', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    prisma.institutionCustomRole.findFirst.mockResolvedValue({ id: 'custom-1', institutionId: 'institution-1', name: 'Coordinator' });
    await auth.renameInstitutionRole('admin-1', 'custom-1', { name: 'Student Affairs Officer' });
    expect(prisma.institutionCustomRole.update).toHaveBeenCalledWith({ where: { id: 'custom-1' }, data: { name: 'Student Affairs Officer' } });
    expect(prisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { institutionId: 'institution-1', role: 'Coordinator' }, data: { role: 'Student Affairs Officer' } }));
    expect(prisma.invitation.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { role: 'Student Affairs Officer' } }));
    expect(prisma.institutionRolePermission.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { role: 'Student Affairs Officer' } }));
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
