import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const levels = ['100 Level', '200 Level', '300 Level', '400 Level', '500 Level', '600 Level', 'Postgraduate'];
const semesters = ['First semester', 'Second semester'];
const studyModes = ['On-site', 'Virtual'];
const registrationStatuses = ['SUBMITTED', 'APPROVED', 'NEEDS_CHANGES'];
const statusLabels: Record<string, string> = { SUBMITTED: 'Submitted', APPROVED: 'Approved', NEEDS_CHANGES: 'Needs changes' };

type Actor = { id: string; institutionId: string; email: string; name: string; role: string };

@Injectable()
export class RegistrationService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string, action: 'view' | 'create' | 'approve' | 'export' = 'view'): Promise<Actor> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    const override = user.role === 'Institution Administrator' ? null : await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/registration' } }, select: { view: true, create: true, approve: true, export: true } });
    const permission = override ?? defaultPermissions(user.role).find((item) => item.path === '/registration');
    if (!permission?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to Course registration.`);
    return user;
  }

  private async assignedProgrammes(actor: Actor) {
    if (actor.role !== 'Class Tutor') return null;
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const assignments = Array.isArray(data.tutorAssignments) ? data.tutorAssignments : [];
    const assignment = assignments.find((item) => item && typeof item === 'object' && (item as Record<string, unknown>).tutorUserId === actor.id) as Record<string, unknown> | undefined;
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

  private async studentRecord(actor: Actor) {
    if (actor.role !== 'Student') return null;
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' } } });
    if (!student) throw new NotFoundException('No student record is linked to this account. Contact your institution.');
    return student;
  }

  private currentSession(timeZone: string, startMonth: number) {
    const month = Number(new Intl.DateTimeFormat('en', { timeZone, month: 'numeric' }).format(new Date()));
    const year = Number(new Intl.DateTimeFormat('en', { timeZone, year: 'numeric' }).format(new Date()));
    const startYear = month >= startMonth ? year : year - 1;
    return `${startYear}/${startYear + 1}`;
  }

  private validateSession(value: unknown) {
    if (typeof value !== 'string' || !/^\d{4}\/\d{4}$/.test(value)) throw new BadRequestException('Choose a valid academic session.');
    const parts = value.split('/').map(Number);
    const start = parts[0] ?? Number.NaN; const end = parts[1] ?? Number.NaN;
    if (!Number.isInteger(start) || !Number.isInteger(end) || end !== start + 1) throw new BadRequestException('Academic session must use consecutive years, such as 2026/2027.');
    return value;
  }

  private normalizeOffering(offering: any, stats = { registered: 0, approved: 0, submitted: 0, changes: 0, onSite: 0, virtual: 0 }) {
    return { id: offering.id, code: offering.code, title: offering.title, programme: offering.programme, level: offering.level, academicSession: offering.academicSession, semester: offering.semester, credits: offering.credits, capacity: offering.capacity, lecturer: offering.lecturer, studyModes: offering.studyModes, isOpen: offering.isOpen, ...stats };
  }

  private normalizeRegistration(registration: any) {
    return { id: registration.id, studentRecordId: registration.student.id, studentId: registration.student.studentNumber, studentName: registration.student.name, programme: registration.student.programme, level: registration.student.level, courseId: registration.offering.id, academicSession: registration.offering.academicSession, semester: registration.offering.semester, status: statusLabels[registration.status] ?? registration.status, studyMode: registration.studyMode, submittedAt: new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }).format(registration.submittedAt), course: { code: registration.offering.code, title: registration.offering.title, credits: registration.offering.credits } };
  }

  async dashboard(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId);
    const [student, assigned, programmeOptions, institution, academicConfig] = await Promise.all([
      this.studentRecord(actor), this.assignedProgrammes(actor), this.programmeOptions(actor.institutionId),
      this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { timezone: true, academicYearStartMonth: true } }),
      this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }),
    ]);
    const configData = academicConfig?.data && typeof academicConfig.data === 'object' && !Array.isArray(academicConfig.data) ? academicConfig.data as Record<string, unknown> : {};
    const currentSession = typeof configData.currentAcademicSession === 'string' ? this.validateSession(configData.currentAcademicSession) : this.currentSession(institution?.timezone ?? 'Africa/Lagos', institution?.academicYearStartMonth ?? 9);
    const academicSession = this.validateSession(query.academicSession ?? currentSession);
    const semester = query.semester ?? 'First semester';
    if (!semesters.includes(semester)) throw new BadRequestException('Choose a valid semester.');
    const requestedProgramme = query.programme && query.programme !== 'All programmes' ? query.programme : undefined;
    const requestedLevel = query.level && query.level !== 'All levels' ? query.level : undefined;
    if (requestedLevel && !levels.includes(requestedLevel)) throw new BadRequestException('Choose a valid academic level.');
    const programme = student?.programme ?? requestedProgramme;
    const level = student ? student.level : requestedLevel;
    if (assigned && requestedProgramme && !assigned.has(requestedProgramme)) throw new ForbiddenException('This programme is outside your tutor assignment.');
    const offeringWhere: Prisma.CourseOfferingWhereInput = {
      institutionId: actor.institutionId, academicSession, semester, isOpen: true,
      ...(programme ? { programme } : assigned ? { programme: { in: [...assigned] } } : {}), ...(student ? { level: student.level } : level ? { level } : {}),
    };
    const [offerings, grouped, matchedCount, distinctStudents, allSessions, permission] = await Promise.all([
      this.prisma.courseOffering.findMany({ where: offeringWhere, orderBy: [{ programme: 'asc' }, { level: 'asc' }, { code: 'asc' }] }),
      this.prisma.courseRegistration.groupBy({ by: ['offeringId', 'status', 'studyMode'], where: { institutionId: actor.institutionId, offering: offeringWhere }, _count: { _all: true } }),
      this.prisma.courseRegistration.count({ where: { institutionId: actor.institutionId, offering: offeringWhere, ...(student ? { studentId: student.id } : {}) } }),
      this.prisma.courseRegistration.groupBy({ by: ['studentId'], where: { institutionId: actor.institutionId, offering: offeringWhere, ...(student ? { studentId: student.id } : {}) } }),
      this.prisma.courseOffering.findMany({ where: { institutionId: actor.institutionId }, distinct: ['academicSession'], select: { academicSession: true }, orderBy: { academicSession: 'desc' } }),
      actor.role === 'Institution Administrator' ? null : this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/registration' } }, select: { create: true, approve: true, export: true } }),
    ]);
    const defaults = defaultPermissions(actor.role).find((item) => item.path === '/registration');
    const statsByOffering = new Map<string, { registered: number; approved: number; submitted: number; changes: number; onSite: number; virtual: number }>();
    for (const row of grouped) {
      const stats = statsByOffering.get(row.offeringId) ?? { registered: 0, approved: 0, submitted: 0, changes: 0, onSite: 0, virtual: 0 };
      const count = row._count._all;
      stats.registered += count;
      if (row.status === 'APPROVED') stats.approved += count;
      if (row.status === 'SUBMITTED') stats.submitted += count;
      if (row.status === 'NEEDS_CHANGES') stats.changes += count;
      if (row.studyMode === 'On-site') stats.onSite += count;
      if (row.studyMode === 'Virtual') stats.virtual += count;
      statsByOffering.set(row.offeringId, stats);
    }
    const registrations = student ? await this.prisma.courseRegistration.findMany({ where: { institutionId: actor.institutionId, studentId: student.id, offering: { institutionId: actor.institutionId, academicSession, semester } }, include: { student: true, offering: true }, orderBy: { submittedAt: 'desc' } }) : [];
    const sessions = [...new Set([academicSession, ...allSessions.map((row) => row.academicSession)])].sort().reverse();
    return {
      student: student ? { id: student.studentNumber, recordId: student.id, name: student.name, email: student.email, programme: student.programme, level: student.level, status: student.status } : null,
      offerings: offerings.map((offering) => this.normalizeOffering(offering, statsByOffering.get(offering.id))),
      registrations: registrations.map((row) => this.normalizeRegistration(row)),
      summary: { registrationCount: matchedCount, studentsRegistered: distinctStudents.length, totalCredits: student ? registrations.reduce((sum, row) => sum + row.offering.credits, 0) : offerings.reduce((sum, offering) => sum + offering.credits * (statsByOffering.get(offering.id)?.registered ?? 0), 0) },
      programmes: assigned ? programmeOptions.filter((item) => assigned.has(item.name)).map((item) => item.name) : programmeOptions.map((item) => item.name),
      programmeOptions: assigned ? programmeOptions.filter((item) => assigned.has(item.name)) : programmeOptions,
      levels, sessions, currentSession,
      permissions: { canManageCourses: actor.role === 'Institution Administrator' || (permission?.create ?? defaults?.create ?? false), canReview: permission?.approve ?? defaults?.approve ?? false, canExport: permission?.export ?? defaults?.export ?? false },
    };
  }

  async createOffering(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const code = typeof input?.code === 'string' ? input.code.trim().toUpperCase().replace(/\s+/g, ' ') : '';
    const title = typeof input?.title === 'string' ? input.title.trim() : '';
    const programme = typeof input?.programme === 'string' ? input.programme.trim() : '';
    const requestedLevel = typeof input?.level === 'string' ? input.level.trim() : '';
    const academicSession = this.validateSession(input?.academicSession);
    const semester = typeof input?.semester === 'string' ? input.semester : '';
    const lecturer = typeof input?.lecturer === 'string' ? input.lecturer.trim() : '';
    const credits = input?.credits;
    const capacity = input?.capacity;
    const modes = Array.isArray(input?.studyModes) ? [...new Set(input.studyModes)] : [];
    if (code.length < 3 || code.length > 24 || !/^[A-Z0-9][A-Z0-9 .\-/]*$/.test(code)) throw new BadRequestException('Enter a valid course code.');
    if (title.length < 3 || title.length > 160) throw new BadRequestException('Course title must be 3 to 160 characters.');
    if (!semesters.includes(semester)) throw new BadRequestException('Choose a valid semester.');
    if (lecturer.length > 120) throw new BadRequestException('Lecturer name cannot exceed 120 characters.');
    if (!Number.isSafeInteger(credits) || (credits as number) < 1 || (credits as number) > 10) throw new BadRequestException('Credit units must be a whole number from 1 to 10.');
    if (!Number.isSafeInteger(capacity) || (capacity as number) < 1 || (capacity as number) > 100_000) throw new BadRequestException('Seat capacity must be a whole number from 1 to 100,000.');
    if (!modes.length || modes.some((mode) => !studyModes.includes(mode as string))) throw new BadRequestException('Choose at least one valid study mode.');
    const programmeOption = (await this.programmeOptions(actor.institutionId)).find((item) => item.name === programme);
    if (!programmeOption) throw new BadRequestException('Choose a programme from the institution academic structure.');
    const level = programmeOption.type === 'Professional' ? null : requestedLevel;
    if (programmeOption.type === 'Professional' && requestedLevel) throw new BadRequestException('Professional programme courses cannot be assigned an academic level.');
    if (programmeOption.type !== 'Professional' && (requestedLevel.length > 40 || !levels.includes(requestedLevel))) throw new BadRequestException('Choose a valid academic level.');
    try {
      const offering = await this.prisma.courseOffering.create({ data: { institutionId: actor.institutionId, code, title, programme, level, academicSession, semester, credits: credits as number, capacity: capacity as number, lecturer, studyModes: modes } });
      return this.normalizeOffering(offering);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('A course with this code already exists for this programme, level, session and semester.');
      throw error;
    }
  }

  async submitSelections(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role !== 'Student') throw new ForbiddenException('Only a student can submit course selections.');
    const student = await this.studentRecord(actor);
    if (!student) throw new NotFoundException('No student record is linked to this account. Contact your institution.');
    const academicSession = this.validateSession(input?.academicSession);
    const semester = typeof input?.semester === 'string' ? input.semester : '';
    const selections = Array.isArray(input?.selections) ? input.selections : [];
    if (!semesters.includes(semester)) throw new BadRequestException('Choose a valid semester.');
    if (!selections.length || selections.length > 20) throw new BadRequestException('Select between 1 and 20 courses.');
    const selected = selections.map((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new BadRequestException('Provide valid course selections.');
      const item = row as Record<string, unknown>;
      if (typeof item.offeringId !== 'string' || typeof item.studyMode !== 'string' || !studyModes.includes(item.studyMode)) throw new BadRequestException('Choose a valid study mode for every selected course.');
      return { offeringId: item.offeringId, studyMode: item.studyMode };
    });
    const ids = [...new Set(selected.map((item) => item.offeringId))];
    if (ids.length !== selected.length) throw new BadRequestException('A course can only be selected once.');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const courses = await tx.courseOffering.findMany({ where: { id: { in: ids }, institutionId: actor.institutionId, programme: student.programme, level: student.level, academicSession, semester, isOpen: true } });
          if (courses.length !== ids.length) throw new BadRequestException('One or more selected courses are not offered for your programme, level, session and semester.');
          const courseById = new Map(courses.map((course) => [course.id, course]));
          for (const selection of selected) if (!(courseById.get(selection.offeringId)!.studyModes as string[]).includes(selection.studyMode)) throw new BadRequestException('A selected study mode is not available for that course.');
          const current = await tx.courseRegistration.findMany({ where: { studentId: student.id, offering: { academicSession, semester } }, include: { offering: true } });
          const currentIds = new Set(current.map((row) => row.offeringId));
          if (current.some((row) => ids.includes(row.offeringId) && row.status !== 'NEEDS_CHANGES')) throw new ConflictException('One or more selected courses are already registered.');
          const credits = current.reduce((sum, row) => sum + row.offering.credits, 0) + courses.filter((course) => !currentIds.has(course.id)).reduce((sum, course) => sum + course.credits, 0);
          if (credits > 24) throw new BadRequestException('Your total course load cannot exceed 24 credits per semester.');
          for (const course of courses) {
            const selection = selected.find((item) => item.offeringId === course.id)!;
            const prior = current.find((row) => row.offeringId === course.id);
            const seatsUsed = await tx.courseRegistration.count({ where: { offeringId: course.id, ...(prior ? { id: { not: prior.id } } : {}) } });
            if (!prior && seatsUsed >= course.capacity) throw new ConflictException(`${course.code} has reached its seat capacity.`);
            if (prior) await tx.courseRegistration.update({ where: { id: prior.id }, data: { studyMode: selection.studyMode, status: 'SUBMITTED', submittedAt: new Date() } });
            else await tx.courseRegistration.create({ data: { institutionId: actor.institutionId, studentId: student.id, offeringId: course.id, studyMode: selection.studyMode, status: 'SUBMITTED' } });
          }
          const rows = await tx.courseRegistration.findMany({ where: { studentId: student.id, offering: { academicSession, semester } }, include: { student: true, offering: true }, orderBy: { submittedAt: 'desc' } });
          return rows.map((row) => this.normalizeRegistration(row));
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034' && attempt < 2) continue;
        throw error;
      }
    }
    throw new ConflictException('Course registration could not be completed. Please retry.');
  }

  async listRegistrations(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId, query.export === 'true' ? 'export' : 'view');
    const page = Number(query.page ?? 1); const pageSize = Number(query.pageSize ?? 50);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const [student, assigned] = await Promise.all([this.studentRecord(actor), this.assignedProgrammes(actor)]);
    if (query.semester && !semesters.includes(query.semester)) throw new BadRequestException('Choose a valid semester.');
    const offeringWhere: Prisma.CourseOfferingWhereInput = { institutionId: actor.institutionId, ...(query.academicSession ? { academicSession: this.validateSession(query.academicSession) } : {}), ...(query.semester ? { semester: query.semester } : {}), ...(query.offeringId ? { id: query.offeringId } : {}), ...(query.programme && query.programme !== 'All programmes' ? { programme: query.programme } : assigned ? { programme: { in: [...assigned] } } : {}), ...(query.level && query.level !== 'All levels' ? { level: query.level } : {}) };
    const where: Prisma.CourseRegistrationWhereInput = { institutionId: actor.institutionId, offering: offeringWhere, ...(student ? { studentId: student.id } : {}) };
    const [rows, total] = await Promise.all([this.prisma.courseRegistration.findMany({ where, include: { student: true, offering: true }, orderBy: { submittedAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }), this.prisma.courseRegistration.count({ where })]);
    return { registrations: rows.map((row) => this.normalizeRegistration(row)), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  async updateStatus(userId: string, registrationId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'approve');
    const status = typeof input?.status === 'string' ? input.status.replaceAll(' ', '_').toUpperCase() : '';
    if (!registrationStatuses.includes(status)) throw new BadRequestException('Choose a valid course registration status.');
    const row = await this.prisma.courseRegistration.findFirst({ where: { id: registrationId, institutionId: actor.institutionId }, include: { student: true, offering: true } });
    if (!row) throw new NotFoundException('Course registration not found.');
    const updated = await this.prisma.courseRegistration.update({ where: { id: row.id }, data: { status } , include: { student: true, offering: true } });
    return this.normalizeRegistration(updated);
  }
}
