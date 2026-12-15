import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../src/auth/auth.service';
import { EmailService } from '../src/auth/email.service';
import { PrismaService } from '../src/database/prisma.service';
import { PasswordResetService } from '../src/auth/password-reset.service';

describe('institution academic structure', () => {
  const institutionId = 'institution-one';
  const existing = {
    units: [{ id: 'unit-1', name: 'Faculty of Science', type: 'Faculty' }],
    departments: [],
    programmes: [{ id: 'programme-1', name: 'Computer Science', unitId: 'unit-1' }],
    tutorAssignments: [
      { tutorUserId: 'tutor-user', tutorName: 'Tutor One', programmes: ['Computer Science'] },
      { tutorUserId: 'tutor-two', tutorName: 'Tutor Two', programmes: ['Computer Science'] },
    ],
  };
  const prisma = {
    user: { findUnique: jest.fn(), findMany: jest.fn() },
    institutionRolePermission: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
    institutionAcademicConfig: { findUnique: jest.fn(), upsert: jest.fn() },
  };
  const auth = new AuthService(
    prisma as unknown as PrismaService,
    {} as JwtService,
    {} as ConfigService,
    {} as EmailService,
    {} as PasswordResetService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('keeps academic data scoped to the authenticated institution and exposes tutor assignments by role', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId, active: true, name: 'Tutor One', role: 'Class Tutor' });
    prisma.institutionAcademicConfig.findUnique.mockResolvedValue({ data: existing });
    prisma.user.findMany.mockResolvedValue([{ id: 'tutor-user', name: 'Tutor One' }, { id: 'tutor-two', name: 'Tutor Two' }]);

    await expect(auth.getAcademicStructure('tutor-user')).resolves.toEqual({
      ...existing,
      tutorAssignments: [existing.tutorAssignments[0]],
    });
    expect(prisma.institutionAcademicConfig.findUnique).toHaveBeenCalledWith({ where: { institutionId } });
  });

  it('merges partial updates without erasing other academic records', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId, active: true, role: 'Registrar' });
    prisma.institutionAcademicConfig.findUnique.mockResolvedValue({ data: existing });
    prisma.user.findMany.mockResolvedValue([{ id: 'tutor-user', name: 'Tutor One' }, { id: 'tutor-two', name: 'Tutor Two' }]);
    prisma.institutionAcademicConfig.upsert.mockImplementation(async (input) => ({ data: input.update.data }));
    const departments = [{ id: 'department-1', name: 'Department of Computing', unitId: 'unit-1' }];

    await auth.updateAcademicStructure('registrar-user', { departments });

    expect(prisma.institutionAcademicConfig.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { institutionId },
      update: { data: { ...existing, departments, teachingOptions: { lectureTitles: [], cohorts: [], locations: [] } } },
    }));
  });

  it('rejects references to units that do not belong to the institution structure', async () => {
    prisma.user.findUnique.mockResolvedValue({ institutionId, active: true, role: 'Institution Administrator' });
    prisma.institutionAcademicConfig.findUnique.mockResolvedValue({ data: existing });
    prisma.user.findMany.mockResolvedValue([{ id: 'tutor-user', name: 'Tutor One' }, { id: 'tutor-two', name: 'Tutor Two' }]);

    await expect(auth.updateAcademicStructure('admin-user', {
      programmes: [{ id: 'programme-1', name: 'Computer Science', unitId: 'foreign-unit' }],
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.institutionAcademicConfig.upsert).not.toHaveBeenCalled();
  });
});
