import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const validStatuses = ['ACTIVE', 'PENDING', 'ON_LEAVE'] as const;
const validLevels = ['100 Level', '200 Level', '300 Level', '400 Level', '500 Level', '600 Level', 'Postgraduate'];
const optionalTextFields = ['phone', 'gender', 'faculty', 'entrySession', 'adviser', 'adviserEmail', 'emergencyContactName', 'emergencyContactRelationship', 'emergencyContactPhone', 'residence'] as const;

@Injectable()
export class StudentsService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string, action: 'view' | 'create' | 'export') {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    if (user.role !== 'Institution Administrator') {
      const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/students' } }, select: { view: true, create: true, export: true } });
      const permission = override ?? defaultPermissions(user.role).find((item) => item.path === '/students');
      if (!permission?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to Students.`);
    }
    return user;
  }

  private async hasPermission(institutionId: string, role: string, action: 'create' | 'export') {
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId, role, modulePath: '/students' } }, select: { create: true, export: true } });
    return (override ?? defaultPermissions(role).find((item) => item.path === '/students'))?.[action] ?? false;
  }

  private normalize(student: any) {
    return { id: student.studentNumber, name: student.name, email: student.email, phone: student.phone, programme: student.programme, level: student.level, status: ({ ACTIVE: 'Active', PENDING: 'Pending', ON_LEAVE: 'On leave' } as Record<string, string>)[student.status] ?? student.status, balance: student.outstandingBalance === null ? null : Number(student.outstandingBalance), dateOfBirth: student.dateOfBirth?.toISOString().slice(0, 10) ?? null, gender: student.gender, faculty: student.faculty, entrySession: student.entrySession, gpa: student.gpa === null ? null : Number(student.gpa), completedCredits: student.completedCredits, adviser: student.adviser, adviserEmail: student.adviserEmail, emergencyContactName: student.emergencyContactName, emergencyContactRelationship: student.emergencyContactRelationship, emergencyContactPhone: student.emergencyContactPhone, residence: student.residence, createdAt: student.createdAt.toISOString(), updatedAt: student.updatedAt.toISOString() };
  }

  private async tutorProgrammes(institutionId: string, userId: string) {
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const assignments = Array.isArray(data.tutorAssignments) ? data.tutorAssignments : [];
    const assignment = assignments.find((item) => item && typeof item === 'object' && (item as Record<string, unknown>).tutorUserId === userId) as Record<string, unknown> | undefined;
    return new Set(Array.isArray(assignment?.programmes) ? assignment.programmes.filter((item): item is string => typeof item === 'string') : []);
  }

  private async programmeOptions(institutionId: string) {
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const options = Array.isArray(data.programmes) ? data.programmes.flatMap((item) => {
      if (!item || typeof item !== 'object' || !('name' in item) || typeof item.name !== 'string' || !item.name.trim()) return [];
      const value = item as Record<string, unknown>;
      if (value.type === 'Professional' && (!Number.isInteger(value.durationValue) || Number(value.durationValue) < 1 || !['Weeks', 'Months'].includes(String(value.durationUnit)))) return [];
      return [{ name: item.name.trim(), type: value.type === 'Professional' ? 'Professional' : 'Academic', ...(value.type === 'Professional' ? { durationValue: Number(value.durationValue), durationUnit: value.durationUnit as 'Weeks' | 'Months' } : {}) }];
    }) : [];
    return [...new Map(options.map((item) => [item.name, item])).values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  private async programmeNames(institutionId: string) { return (await this.programmeOptions(institutionId)).map((item) => item.name); }

  async list(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId, 'view');
    const page = Number(query.page ?? 1); const pageSize = Number(query.pageSize ?? 10);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const statusMap: Record<string, string> = { Active: 'ACTIVE', Pending: 'PENDING', 'On leave': 'ON_LEAVE' };
    if (query.status && !statusMap[query.status]) throw new BadRequestException('Choose a valid student status.');
    const search = (query.search ?? '').trim().slice(0, 200); const programme = (query.programme ?? '').trim();
    const allowedProgrammes = actor.role === 'Class Tutor' ? await this.tutorProgrammes(actor.institutionId, actor.id) : null;
    const selectedProgramme = programme && programme !== 'All programmes' ? programme : undefined;
    const programmeFilter = allowedProgrammes
      ? { in: selectedProgramme && allowedProgrammes.has(selectedProgramme) ? [selectedProgramme] : selectedProgramme ? [] : [...allowedProgrammes] }
      : selectedProgramme;
    const where: Prisma.StudentWhereInput = { institutionId: actor.institutionId, ...(query.status ? { status: statusMap[query.status] } : {}), ...(programmeFilter ? { programme: programmeFilter } : {}), ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { studentNumber: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }, { programme: { contains: search, mode: 'insensitive' } }] } : {}) };
    const [students, total, active, pending, overallTotal, programmeOptions] = await Promise.all([
      this.prisma.student.findMany({ where, orderBy: [{ createdAt: 'desc' }, { name: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.student.count({ where }),
      this.prisma.student.count({ where: { institutionId: actor.institutionId, status: 'ACTIVE', ...(allowedProgrammes ? { programme: { in: [...allowedProgrammes] } } : {}) } }),
      this.prisma.student.count({ where: { institutionId: actor.institutionId, status: 'PENDING', ...(allowedProgrammes ? { programme: { in: [...allowedProgrammes] } } : {}) } }),
      this.prisma.student.count({ where: { institutionId: actor.institutionId, ...(allowedProgrammes ? { programme: { in: [...allowedProgrammes] } } : {}) } }),
      this.programmeOptions(actor.institutionId),
    ]);
    const permissions = actor.role === 'Institution Administrator'
      ? { canManage: true, canExport: true }
      : { canManage: await this.hasPermission(actor.institutionId, actor.role, 'create'), canExport: await this.hasPermission(actor.institutionId, actor.role, 'export') };
    const availableProgrammes = allowedProgrammes ? programmeOptions.filter((item) => allowedProgrammes.has(item.name)) : programmeOptions;
    return { students: students.map((student) => this.normalize(student)), total, page, pageSize, totalPages: Math.ceil(total / pageSize), summary: { total: overallTotal, active, pending }, programmes: availableProgrammes.map((item) => item.name), programmeOptions: availableProgrammes, permissions };
  }

  private async scopedStudent(institutionId: string, userId: string, role: string, studentNumber: string) {
    const student = await this.prisma.student.findFirst({ where: { institutionId, studentNumber } });
    if (!student) throw new NotFoundException('Student record not found.');
    if (role === 'Class Tutor' && !(await this.tutorProgrammes(institutionId, userId)).has(student.programme)) throw new NotFoundException('Student record not found.');
    return student;
  }

  async get(userId: string, studentNumber: string) {
    const actor = await this.actor(userId, 'view');
    return this.normalize(await this.scopedStudent(actor.institutionId, actor.id, actor.role, studentNumber));
  }

  private requiredText(input: Record<string, unknown>, field: string, label: string, min = 1, max = 180) {
    const value = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
    if (value.length < min || value.length > max) throw new BadRequestException(`${label} must be ${min} to ${max} characters.`);
    return value;
  }

  private async validateProgramme(institutionId: string, programme: string) {
    if (!(await this.programmeNames(institutionId)).includes(programme)) throw new BadRequestException('Choose a programme from the institution academic structure.');
  }

  private async profileData(input: Record<string, unknown>, creating: boolean) {
    const data: Record<string, unknown> = {};
    if (creating || input.name !== undefined) data.name = this.requiredText(input, 'name', 'Student name', 3, 120);
    if (creating || input.email !== undefined) {
      const email = this.requiredText(input, 'email', 'Student email', 3, 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid student email address.');
      data.email = email;
    }
    if (creating || input.programme !== undefined) { data.programme = this.requiredText(input, 'programme', 'Programme', 2, 180); }
    if (input.level === undefined) { if (creating) data.level = null; }
    else {
      if (input.level === null || input.level === '') data.level = null;
      else { const level = this.requiredText(input, 'level', 'Academic level', 2, 40); if (!validLevels.includes(level)) throw new BadRequestException('Choose a valid academic level.'); data.level = level; }
    }
    for (const field of optionalTextFields) if (input[field] !== undefined) data[field] = input[field] === null || input[field] === '' ? null : this.requiredText(input, field, field, 1, field.toLowerCase().includes('email') ? 254 : 180);
    if (input.phone !== undefined && input.phone !== null && !/^[+\d][\d\s().-]{5,38}$/.test(String(input.phone))) throw new BadRequestException('Enter a valid phone number.');
    if (input.adviserEmail !== undefined && input.adviserEmail !== null && input.adviserEmail !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(input.adviserEmail))) throw new BadRequestException('Enter a valid adviser email address.');
    if (input.dateOfBirth !== undefined) { if (input.dateOfBirth === null || input.dateOfBirth === '') data.dateOfBirth = null; else { const parsed = new Date(`${input.dateOfBirth}T00:00:00.000Z`); if (typeof input.dateOfBirth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.dateOfBirth) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input.dateOfBirth) throw new BadRequestException('Enter a valid date of birth.'); data.dateOfBirth = parsed; } }
    if (input.gpa !== undefined) { if (input.gpa === null || input.gpa === '') data.gpa = null; else if (typeof input.gpa !== 'number' || !Number.isFinite(input.gpa) || input.gpa < 0 || input.gpa > 5) throw new BadRequestException('GPA must be between 0 and 5.'); else data.gpa = new Prisma.Decimal(input.gpa); }
    if (input.completedCredits !== undefined) { if (input.completedCredits === null || input.completedCredits === '') data.completedCredits = null; else if (!Number.isSafeInteger(input.completedCredits) || (input.completedCredits as number) < 0) throw new BadRequestException('Completed credits must be a non-negative whole number.'); else data.completedCredits = input.completedCredits; }
    if (input.status !== undefined) { const mapped = typeof input.status === 'string' ? input.status.replaceAll(' ', '_').toUpperCase() : ''; if (!validStatuses.includes(mapped as typeof validStatuses[number])) throw new BadRequestException('Choose a valid student status.'); data.status = mapped; }
    return data;
  }

  private rethrowConflict(error: unknown): never {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') throw new ConflictException('A student with this email or student ID already exists in this institution.');
    throw error;
  }

  async create(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const data = await this.profileData(input, true); await this.validateProgramme(actor.institutionId, String(data.programme));
    const programme = (await this.programmeOptions(actor.institutionId)).find((item) => item.name === data.programme)!;
    if (programme.type === 'Professional') data.level = null;
    else if (!data.level) throw new BadRequestException('Choose an academic level for this programme.');
    const institution = await this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { timezone: true } });
    const academicYear = new Intl.DateTimeFormat('en', { timeZone: institution?.timezone ?? 'Africa/Lagos', year: 'numeric' }).format(new Date());
    const studentNumber = `CES/${academicYear}/${randomBytes(10).toString('hex').toUpperCase()}`;
    try { return this.normalize(await this.prisma.student.create({ data: { ...data, institutionId: actor.institutionId, studentNumber } as Prisma.StudentUncheckedCreateInput })); }
    catch (error) { return this.rethrowConflict(error); }
  }

  async update(userId: string, studentNumber: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const student = await this.scopedStudent(actor.institutionId, actor.id, actor.role, studentNumber);
    const data = await this.profileData(input, false); if (!Object.keys(data).length) throw new BadRequestException('Provide at least one student field to update.');
    if (data.programme) await this.validateProgramme(actor.institutionId, String(data.programme));
    if (data.programme !== undefined || Object.hasOwn(data, 'level')) {
      const programmeName = typeof data.programme === 'string' ? data.programme : student.programme;
      const programme = (await this.programmeOptions(actor.institutionId)).find((item) => item.name === programmeName);
      if (!programme) throw new BadRequestException('Choose a programme from the institution academic structure.');
      if (programme.type === 'Professional') data.level = null;
      else if (Object.hasOwn(data, 'level') && !data.level) throw new BadRequestException('Choose an academic level for this programme.');
      else if (data.programme && !Object.hasOwn(data, 'level') && student.level === null) throw new BadRequestException('Choose an academic level for this programme.');
    }
    try { return this.normalize(await this.prisma.student.update({ where: { id: student.id }, data: data as Prisma.StudentUpdateInput })); }
    catch (error) { return this.rethrowConflict(error); }
  }

  async remove(userId: string, studentNumber: string) {
    const actor = await this.actor(userId, 'create'); const student = await this.scopedStudent(actor.institutionId, actor.id, actor.role, studentNumber);
    await this.prisma.student.delete({ where: { id: student.id } }); return { success: true };
  }

  async removeMany(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create'); const ids = input && Array.isArray(input.ids) ? [...new Set(input.ids.filter((id): id is string => typeof id === 'string' && id.length > 0))] : [];
    if (!ids.length || ids.length > 100) throw new BadRequestException('Select between 1 and 100 student records.');
    const allowedProgrammes = actor.role === 'Class Tutor' ? await this.tutorProgrammes(actor.institutionId, actor.id) : null;
    const scope = { institutionId: actor.institutionId, studentNumber: { in: ids }, ...(allowedProgrammes ? { programme: { in: [...allowedProgrammes] } } : {}) };
    return this.prisma.$transaction(async (transaction) => {
      const found = await transaction.student.findMany({ where: scope, select: { studentNumber: true } });
      if (found.length !== ids.length) throw new NotFoundException('One or more selected student records were not found.');
      const result = await transaction.student.deleteMany({ where: scope });
      return { success: true, deleted: result.count };
    });
  }
}
