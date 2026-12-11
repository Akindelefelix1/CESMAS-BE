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

  private async profileRequestActor(userId: string, reviewer = false, allowReviewerList = false) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, role: true, active: true } });
    if (!user?.active) throw new UnauthorizedException();
    if (reviewer) {
      const permission = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/students' } }, select: { approve: true } });
      const defaultPermission = defaultPermissions(user.role).find((item) => item.path === '/students');
      if (!(permission?.approve ?? defaultPermission?.approve ?? false)) throw new ForbiddenException('Your role cannot review student profile changes.');
    } else if (user.role !== 'Student' && !allowReviewerList) throw new ForbiddenException('Only students can submit profile changes.');
    return user;
  }

  private async profileChangeRequestView(request: any) {
    return { id: request.id, studentId: request.student.studentNumber, studentName: request.student.name, studentEmail: request.student.email, programme: request.student.programme, level: request.student.level, changes: request.changes, reason: request.reason, status: request.status, submittedAt: request.submittedAt.toISOString(), reviewedAt: request.reviewedAt?.toISOString() ?? null, reviewedByName: request.reviewedByName, decisionNote: request.decisionNote, currentProfile: request.previousValues ?? { name: request.student.name, email: request.student.email, phone: request.student.phone, dateOfBirth: request.student.dateOfBirth?.toISOString().slice(0, 10) ?? null, gender: request.student.gender, residence: request.student.residence, emergencyContactName: request.student.emergencyContactName, emergencyContactRelationship: request.student.emergencyContactRelationship, emergencyContactPhone: request.student.emergencyContactPhone } };
  }

  async listProfileChangeRequests(userId: string, status?: string) {
    const actor = await this.profileRequestActor(userId, false, true);
    if (actor.role === 'Student') {
      const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' } }, select: { id: true } });
      if (!student) throw new NotFoundException('Your student record is not linked to this account. Contact your institution administrator.');
      const requests = await this.prisma.studentProfileChangeRequest.findMany({ where: { institutionId: actor.institutionId, studentId: student.id }, include: { student: true }, orderBy: { submittedAt: 'desc' }, take: 50 });
      return { currentProfile: this.normalize(await this.prisma.student.findUniqueOrThrow({ where: { id: student.id } })), requests: requests.map((request) => this.profileChangeRequestView(request)) };
    }
    await this.profileRequestActor(userId, true);
    const validStatus = status && status !== 'All' ? status.toUpperCase() : undefined;
    if (validStatus && !['PENDING', 'APPROVED', 'REJECTED'].includes(validStatus)) throw new BadRequestException('Choose a valid request status.');
    const requests = await this.prisma.studentProfileChangeRequest.findMany({ where: { institutionId: actor.institutionId, ...(validStatus ? { status: validStatus } : {}) }, include: { student: true }, orderBy: { submittedAt: 'desc' }, take: 200 });
    return { requests: requests.map((request) => this.profileChangeRequestView(request)) };
  }

  async submitProfileChangeRequest(userId: string, input: Record<string, unknown>) {
    const actor = await this.profileRequestActor(userId);
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' } } });
    if (!student) throw new NotFoundException('Your student record is not linked to this account. Contact your institution administrator.');
    const allowed = ['name', 'email', 'phone', 'dateOfBirth', 'gender', 'residence', 'emergencyContactName', 'emergencyContactRelationship', 'emergencyContactPhone'];
    const changesInput = input.changes && typeof input.changes === 'object' && !Array.isArray(input.changes) ? input.changes as Record<string, unknown> : {};
    const submitted = Object.fromEntries(Object.entries(changesInput).filter(([key]) => allowed.includes(key)));
    if (!Object.keys(submitted).length || Object.keys(submitted).length !== Object.keys(changesInput).length) throw new BadRequestException('Submit at least one supported profile field.');
    const normalizedChanges = await this.profileData(submitted, false);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 5 || reason.length > 1000) throw new BadRequestException('Explain your requested changes in 5 to 1000 characters.');
    try {
      const request = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "students" WHERE "id" = ${student.id}::uuid FOR UPDATE`);
        const currentStudent = await tx.student.findUniqueOrThrow({ where: { id: student.id } });
        const currentUser = await tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { institutionId: true, email: true, role: true } });
        if (currentUser.role !== 'Student' || currentUser.institutionId !== actor.institutionId || currentStudent.email.toLowerCase() !== currentUser.email.toLowerCase()) throw new ConflictException('Your student record is no longer linked to this sign-in. Contact your institution administrator.');
        const changes = { ...normalizedChanges };
        for (const [key, value] of Object.entries(changes)) {
          const oldValue = currentStudent[key as keyof typeof currentStudent] ?? null;
          const unchanged = key === 'dateOfBirth' && oldValue instanceof Date && value instanceof Date
            ? oldValue.toISOString().slice(0, 10) === value.toISOString().slice(0, 10)
            : (oldValue ?? '') === (value ?? '');
          if (unchanged) delete changes[key];
        }
        if (!Object.keys(changes).length) throw new BadRequestException('Your proposed details match the current profile.');
        const pending = await tx.studentProfileChangeRequest.findFirst({ where: { studentId: student.id, status: 'PENDING' }, select: { id: true } });
        if (pending) throw new ConflictException('You already have a profile change request awaiting review.');
        const previousValues = Object.fromEntries(Object.keys(changes).map((key) => { const value = currentStudent[key as keyof typeof currentStudent]; return [key, value instanceof Date ? value.toISOString().slice(0, 10) : value ?? null]; }));
        return tx.studentProfileChangeRequest.create({ data: { institutionId: actor.institutionId, studentId: student.id, requestedById: actor.id, changes: changes as Prisma.InputJsonValue, previousValues: previousValues as Prisma.InputJsonValue, reason }, include: { student: true } });
      });
      return this.profileChangeRequestView(request);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') throw new ConflictException('You already have a profile change request awaiting review.');
      throw error;
    }
  }

  async reviewProfileChangeRequest(userId: string, requestId: string, input: Record<string, unknown>) {
    const actor = await this.profileRequestActor(userId, true);
    const decision = typeof input.decision === 'string' ? input.decision.toUpperCase() : '';
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw new BadRequestException('Choose approve or reject.');
    const decisionNote = typeof input.decisionNote === 'string' ? input.decisionNote.trim() : '';
    if (decision === 'REJECTED' && decisionNote.length < 3) throw new BadRequestException('Add a short reason when rejecting a request.');
    const request = await this.prisma.studentProfileChangeRequest.findFirst({ where: { id: requestId, institutionId: actor.institutionId }, include: { student: true } });
    if (!request) throw new NotFoundException('Profile change request not found.');
    if (request.status !== 'PENDING') throw new ConflictException('This profile change request has already been reviewed.');
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.studentProfileChangeRequest.updateMany({ where: { id: request.id, status: 'PENDING' }, data: { status: decision, reviewedById: actor.id, reviewedByName: actor.name, decisionNote: decisionNote || null, reviewedAt: new Date() } });
        if (claimed.count !== 1) throw new ConflictException('This profile change request has already been reviewed.');
        if (decision === 'APPROVED') {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "students" WHERE "id" = ${request.studentId}::uuid FOR UPDATE`);
          const currentStudent = await tx.student.findUniqueOrThrow({ where: { id: request.studentId } });
          const changes = request.changes as Record<string, unknown>;
          const previousValues = request.previousValues as Record<string, unknown>;
          for (const key of Object.keys(changes)) {
            const liveValue = currentStudent[key as keyof typeof currentStudent];
            const actual = liveValue instanceof Date ? liveValue.toISOString().slice(0, 10) : liveValue ?? null;
            if (actual !== (previousValues[key] ?? null)) throw new ConflictException('This student profile changed after the request was submitted. Ask the student to review and resubmit the request.');
          }
          const studentChanges = await this.profileData(changes, false);
          await tx.student.update({ where: { id: request.studentId }, data: studentChanges as Prisma.StudentUpdateInput });
          if (typeof studentChanges.email === 'string' || typeof studentChanges.name === 'string') {
            const accountUpdate = await tx.user.updateMany({ where: { institutionId: actor.institutionId, role: 'Student', email: { equals: request.student.email, mode: 'insensitive' } }, data: { ...(typeof studentChanges.email === 'string' ? { email: studentChanges.email } : {}), ...(typeof studentChanges.name === 'string' ? { name: studentChanges.name } : {}) } });
            if (accountUpdate.count !== 1) throw new ConflictException('The linked student sign-in account could not be updated. No profile details were changed.');
          }
        }
        return tx.studentProfileChangeRequest.findUniqueOrThrow({ where: { id: request.id }, include: { student: true } });
      });
      return this.profileChangeRequestView(updated);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') throw new ConflictException('An account already uses the requested email address.');
      return this.rethrowConflict(error);
    }
  }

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

  private async hasPermission(institutionId: string, role: string, action: 'create' | 'export' | 'approve') {
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId, role, modulePath: '/students' } }, select: { create: true, export: true, approve: true } });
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
      ? { canManage: true, canExport: true, canReviewProfileChanges: true }
      : { canManage: await this.hasPermission(actor.institutionId, actor.role, 'create'), canExport: await this.hasPermission(actor.institutionId, actor.role, 'export'), canReviewProfileChanges: await this.hasPermission(actor.institutionId, actor.role, 'approve') };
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
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const saved = await tx.student.update({ where: { id: student.id }, data: data as Prisma.StudentUpdateInput });
        if (typeof data.email === 'string' || typeof data.name === 'string') {
          await tx.user.updateMany({ where: { institutionId: actor.institutionId, role: 'Student', email: { equals: student.email, mode: 'insensitive' } }, data: { ...(typeof data.email === 'string' ? { email: data.email } : {}), ...(typeof data.name === 'string' ? { name: data.name } : {}) } });
        }
        return saved;
      });
      return this.normalize(updated);
    }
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
