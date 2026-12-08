import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../src/auth/auth.service';
import { EmailService } from '../src/auth/email.service';
import { systemModules } from '../src/auth/role-permissions';
import { PrismaService } from '../src/database/prisma.service';

describe('institution role permissions', () => {
  const prisma = {
    user: { findUnique: jest.fn(), findFirst: jest.fn() },
    institutionRolePermission: { findMany: jest.fn(), findUnique: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
    institutionAcademicConfig: { findUnique: jest.fn(), upsert: jest.fn() },
    $transaction: jest.fn(),
  };
  const auth = new AuthService(prisma as unknown as PrismaService, {} as JwtService, {} as ConfigService, {} as EmailService);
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

  it('saves one complete tab matrix atomically for the selected role', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId: 'institution-1', active: true, role: 'Institution Administrator' });
    const modules = systemModules.map((module) => ({ ...module, view: module.path !== '/finance', create: false, approve: false, export: false }));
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
