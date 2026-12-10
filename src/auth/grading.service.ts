import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const roles = ['Lecturer', 'HOD', 'Dean', 'Registrar', 'Institution Administrator'];
const categories = ['attendance', 'assessment', 'project', 'exam', 'other'];
type Actor = { id: string; institutionId: string; email: string; name: string; role: string; active: boolean };

@Injectable()
export class GradingService {
  constructor(private readonly prisma: PrismaService) {}
  private async actor(userId: string, action: 'view' | 'create' | 'approve' = 'view'): Promise<Actor> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, role: true, active: true } });
    if (!user?.active) throw new UnauthorizedException();
    const saved = user.role === 'Institution Administrator' ? null : await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/grading' } }, select: { view: true, create: true, approve: true, export: true } });
    const permission = saved ?? defaultPermissions(user.role).find((item) => item.path === '/grading');
    if (!permission?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to Grading system.`);
    return user;
  }
  async dashboard(userId: string) {
    const actor = await this.actor(userId);
    const [schemes, policy, academic, institution, permission] = await Promise.all([
      this.prisma.gradingScheme.findMany({ where: { institutionId: actor.institutionId }, orderBy: [{ academicSession: 'desc' }, { programme: 'asc' }, { updatedAt: 'desc' }] }),
      this.prisma.resultApprovalPolicy.findUnique({ where: { institutionId: actor.institutionId }, select: { roles: true } }),
      this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }),
      this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { timezone: true, academicYearStartMonth: true } }),
      this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/grading' } }, select: { create: true, approve: true } }),
    ]);
    const data = academic?.data && typeof academic.data === 'object' && !Array.isArray(academic.data) ? academic.data as Record<string, unknown> : {};
    const programmes = Array.isArray(data.programmes) ? [...new Set(data.programmes.flatMap((item) => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' ? [item.name.trim()] : []).filter(Boolean))].sort() : [];
    const month = Number(new Intl.DateTimeFormat('en', { timeZone: institution?.timezone ?? 'Africa/Lagos', month: 'numeric' }).format(new Date()));
    const year = Number(new Intl.DateTimeFormat('en', { timeZone: institution?.timezone ?? 'Africa/Lagos', year: 'numeric' }).format(new Date()));
    const start = month >= (institution?.academicYearStartMonth ?? 9) ? year : year - 1;
    const defaults = defaultPermissions(actor.role).find((item) => item.path === '/grading');
    const currentSession = typeof data.currentAcademicSession === 'string' && /^\d{4}\/\d{4}$/.test(data.currentAcademicSession) && Number(data.currentAcademicSession.slice(5)) === Number(data.currentAcademicSession.slice(0, 4)) + 1 ? data.currentAcademicSession : `${start}/${start + 1}`;
    const offeringSessions = await this.prisma.courseOffering.findMany({ where: { institutionId: actor.institutionId }, distinct: ['academicSession'], select: { academicSession: true } });
    return { schemes: schemes.map((item) => ({ ...item, criteria: item.criteria })), approvalPolicy: Array.isArray(policy?.roles) ? policy.roles : [], programmes: ['All programmes', ...programmes], currentSession, sessions: [...new Set([currentSession, ...schemes.map((item) => item.academicSession), ...offeringSessions.map((item) => item.academicSession)])].sort().reverse(), permissions: { canManage: actor.role === 'Institution Administrator' || (permission?.create ?? defaults?.create ?? false), canApprove: permission?.approve ?? defaults?.approve ?? false } };
  }

  private async tutorProgrammeScope(actor: Actor): Promise<string[] | null> {
    if (actor.role !== 'Class Tutor') return null;
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const rows = Array.isArray(data.tutorAssignments) ? data.tutorAssignments : [];
    const assignment = rows.find((item) => item && typeof item === 'object' && (item as Record<string, unknown>).tutorUserId === actor.id) as Record<string, unknown> | undefined;
    return Array.isArray(assignment?.programmes) ? assignment.programmes.filter((value): value is string => typeof value === 'string') : [];
  }

  private validateSession(value: string) {
    if (!/^\d{4}\/\d{4}$/.test(value) || Number(value.slice(5)) !== Number(value.slice(0, 4)) + 1) throw new BadRequestException('Choose a valid academic session.');
    return value;
  }

  async courses(userId: string) {
    const actor = await this.actor(userId);
    const programmes = await this.tutorProgrammeScope(actor);
    const where: Prisma.CourseOfferingWhereInput = {
      institutionId: actor.institutionId,
      registrations: { some: { status: 'APPROVED', ...(actor.role === 'Student' ? { student: { email: { equals: actor.email, mode: 'insensitive' } } } : {}) } },
      ...(actor.role === 'Lecturer' ? { lecturer: { equals: actor.name, mode: 'insensitive' } } : {}),
      ...(programmes ? { programme: { in: programmes } } : {}),
    };
    const offerings = await this.prisma.courseOffering.findMany({ where, orderBy: [{ academicSession: 'desc' }, { semester: 'asc' }, { programme: 'asc' }, { code: 'asc' }], select: { id: true, code: true, title: true, programme: true, level: true, academicSession: true, semester: true, credits: true, lecturer: true } });
    if (actor.role !== 'Student') return offerings;
    const available = await this.prisma.courseGradeRecord.findMany({ where: { institutionId: actor.institutionId, status: 'APPROVED', student: { email: { equals: actor.email, mode: 'insensitive' } } }, select: { offeringId: true } });
    const releasedOfferingIds = new Set(available.map((record) => record.offeringId));
    return offerings.filter((offering) => releasedOfferingIds.has(offering.id));
  }

  async transcripts(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId);
    const page = Number(query.page ?? 1); const pageSize = Number(query.pageSize ?? 50);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const programmes = await this.tutorProgrammeScope(actor);
    const offering: Prisma.CourseOfferingWhereInput = {
      institutionId: actor.institutionId,
      ...(query.academicSession ? { academicSession: this.validateSession(query.academicSession) } : {}),
      ...(query.semester ? { semester: query.semester } : {}),
      ...(actor.role === 'Lecturer' ? { lecturer: { equals: actor.name, mode: 'insensitive' } } : {}),
      ...(programmes ? { programme: { in: programmes } } : {}),
    };
    if (query.semester && !['First semester', 'Second semester'].includes(query.semester)) throw new BadRequestException('Choose a valid semester.');
    const where: Prisma.CourseGradeRecordWhereInput = {
      institutionId: actor.institutionId,
      offering,
      ...(actor.role === 'Student' ? { student: { email: { equals: actor.email, mode: 'insensitive' } }, status: 'APPROVED' } : {}),
      ...(query.status && actor.role !== 'Student' ? { status: query.status } : {}),
    };
    if (query.status && actor.role !== 'Student' && !['DRAFT', 'AWAITING_APPROVAL_SETUP', 'PENDING_APPROVAL', 'APPROVED'].includes(query.status)) throw new BadRequestException('Choose a valid result status.');
    const [records, total] = await Promise.all([
      this.prisma.courseGradeRecord.findMany({ where, include: { student: { select: { studentNumber: true, name: true, programme: true } }, offering: { select: { code: true, title: true, programme: true, level: true, academicSession: true, semester: true, credits: true } } }, orderBy: [{ offering: { academicSession: 'desc' } }, { student: { name: 'asc' } }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.courseGradeRecord.count({ where }),
    ]);
    return { records: records.map((record) => ({ id: record.id, studentId: record.student.studentNumber, studentName: record.student.name, programme: record.student.programme, course: record.offering, scores: record.scores, status: record.status, updatedAt: record.updatedAt, updatedBy: record.updatedBy })), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }
  private normalizeInput(input: Record<string, unknown>) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const academicSession = typeof input.academicSession === 'string' ? input.academicSession : '';
    const programme = typeof input.programme === 'string' ? input.programme.trim() : '';
    const criteria = Array.isArray(input.criteria) ? input.criteria : [];
    if (name.length < 3 || name.length > 120) throw new BadRequestException('Scheme name must be 3 to 120 characters.');
    if (!/^\d{4}\/(\d{4})$/.test(academicSession) || Number(academicSession.slice(5)) !== Number(academicSession.slice(0, 4)) + 1) throw new BadRequestException('Choose a valid academic session.');
    if (programme.length < 2 || programme.length > 180) throw new BadRequestException('Choose a valid programme scope.');
    if (criteria.length < 2 || criteria.length > 20) throw new BadRequestException('A grading scheme requires 2 to 20 criteria.');
    const normalized = criteria.map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new BadRequestException('Provide valid grading criteria.');
      const row = item as Record<string, unknown>; const criterionName = typeof row.name === 'string' ? row.name.trim() : '';
      if (criterionName.length < 2 || criterionName.length > 100 || typeof row.id !== 'string' || row.id.length > 80 || !categories.includes(String(row.category)) || !Number.isSafeInteger(row.weight) || Number(row.weight) < 0 || Number(row.weight) > 100) throw new BadRequestException(`Criterion ${index + 1} is invalid.`);
      return { id: row.id, name: criterionName, category: row.category as string, weight: Number(row.weight) };
    });
    if (normalized.reduce((sum, item) => sum + item.weight, 0) !== 100) throw new BadRequestException('Grading criteria weights must total 100%.');
    if (normalized.filter((item) => item.category === 'attendance').length > 1) throw new BadRequestException('Use one attendance criterion per scheme.');
    return { name, academicSession, programme, criteria: normalized as Prisma.InputJsonValue };
  }
  private async hasResults(institutionId: string, academicSession: string, programme: string) {
    return (await this.prisma.courseGradeRecord.count({ where: { institutionId, offering: { academicSession, ...(programme === 'All programmes' ? {} : { programme }) } } })) > 0;
  }
  async saveScheme(userId: string, input: Record<string, unknown>, id?: string) {
    const actor = await this.actor(userId, 'create'); const data = this.normalizeInput(input);
    const academic = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
    const config = academic?.data && typeof academic.data === 'object' && !Array.isArray(academic.data) ? academic.data as Record<string, unknown> : {};
    const programmes = Array.isArray(config.programmes) ? config.programmes.flatMap((item) => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' ? [item.name.trim()] : []) : [];
    if (data.programme !== 'All programmes' && !programmes.includes(data.programme)) throw new BadRequestException('Choose a programme from the institution academic structure.');
    const current = id ? await this.prisma.gradingScheme.findFirst({ where: { id, institutionId: actor.institutionId } }) : null;
    if (id && !current) throw new NotFoundException('Grading scheme not found.');
    if (await this.hasResults(actor.institutionId, data.academicSession, data.programme) || (current && await this.hasResults(actor.institutionId, current.academicSession, current.programme))) throw new ConflictException('This scheme scope already has recorded results. Keep its criteria unchanged for result integrity; create a new session scheme for future grading.');
    await this.prisma.$transaction(async (tx) => {
      if (id) await tx.gradingScheme.update({ where: { id }, data: { ...data, active: true } });
      else await tx.gradingScheme.create({ data: { institutionId: actor.institutionId, ...data } });
      await tx.gradingScheme.updateMany({ where: { institutionId: actor.institutionId, academicSession: data.academicSession, programme: data.programme, ...(id ? { id: { not: id } } : {}), active: true }, data: { active: false } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.dashboard(userId);
  }
  async setActive(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    if (typeof input.active !== 'boolean') throw new BadRequestException('Choose whether the grading scheme should be active.');
    const scheme = await this.prisma.gradingScheme.findFirst({ where: { id, institutionId: actor.institutionId } });
    if (!scheme) throw new NotFoundException('Grading scheme not found.');
    if (scheme.active !== input.active && await this.hasResults(actor.institutionId, scheme.academicSession, scheme.programme)) throw new ConflictException('This scheme already has recorded results and cannot be switched without changing historical result weights.');
    await this.prisma.$transaction(async (tx) => {
      if (input.active) await tx.gradingScheme.updateMany({ where: { institutionId: actor.institutionId, academicSession: scheme.academicSession, programme: scheme.programme, active: true }, data: { active: false } });
      await tx.gradingScheme.update({ where: { id }, data: { active: input.active as boolean } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.dashboard(userId);
  }
  async removeScheme(userId: string, id: string) {
    const actor = await this.actor(userId, 'create');
    const scheme = await this.prisma.gradingScheme.findFirst({ where: { id, institutionId: actor.institutionId } });
    if (!scheme) throw new NotFoundException('Grading scheme not found.');
    if (await this.hasResults(actor.institutionId, scheme.academicSession, scheme.programme)) throw new ConflictException('This scheme has recorded results and cannot be deleted.');
    const result = await this.prisma.gradingScheme.deleteMany({ where: { id, institutionId: actor.institutionId } });
    if (!result.count) throw new NotFoundException('Grading scheme not found.');
    return { success: true };
  }
  async savePolicy(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create'); const selected = Array.isArray(input.roles) ? input.roles : [];
    if (!selected.length || selected.length > roles.length || selected.some((role) => !roles.includes(String(role))) || new Set(selected).size !== selected.length) throw new BadRequestException('Choose one or more valid, unique result approval roles.');
    const policy = selected as string[];
    await this.prisma.$transaction(async (tx) => {
      await tx.resultApprovalPolicy.upsert({ where: { institutionId: actor.institutionId }, create: { institutionId: actor.institutionId, roles: policy }, update: { roles: policy } });
      await tx.courseGradeRecord.updateMany({ where: { institutionId: actor.institutionId, status: 'AWAITING_APPROVAL_SETUP' }, data: { approvalPolicy: policy, approvals: [], status: 'PENDING_APPROVAL' } });
    });
    return { approvalPolicy: policy };
  }

  async gradebook(userId: string, offeringId: string) {
    const actor = await this.actor(userId);
    if (!offeringId) throw new BadRequestException('Choose a course.');
    const offering = await this.prisma.courseOffering.findFirst({ where: { id: offeringId, institutionId: actor.institutionId }, include: { registrations: { where: { status: 'APPROVED', ...(actor.role === 'Student' ? { student: { email: { equals: (await this.prisma.user.findUnique({ where: { id: actor.id }, select: { email: true } }))?.email ?? '', mode: 'insensitive' as const } } } : {}) }, include: { student: true } } } });
    if (!offering) throw new NotFoundException('Course not found.');
    if (actor.role === 'Lecturer' && offering.lecturer.toLowerCase() !== (await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } }))?.name.toLowerCase()) throw new ForbiddenException('This course is not assigned to you.');
    if (actor.role === 'Student' && !offering.registrations.length) return { offering: { id: offering.id, code: offering.code, title: offering.title, programme: offering.programme, academicSession: offering.academicSession, semester: offering.semester, credits: offering.credits }, students: [] };
    const assigned = actor.role === 'Class Tutor' ? await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }) : null;
    if (actor.role === 'Class Tutor') {
      const config = assigned?.data && typeof assigned.data === 'object' && !Array.isArray(assigned.data) ? assigned.data as Record<string, unknown> : {};
      const rows = Array.isArray(config.tutorAssignments) ? config.tutorAssignments : [];
      const assignment = rows.find((item) => item && typeof item === 'object' && (item as Record<string, unknown>).tutorUserId === actor.id) as Record<string, unknown> | undefined;
      if (!Array.isArray(assignment?.programmes) || !assignment.programmes.includes(offering.programme)) throw new ForbiddenException('This programme is outside your tutor assignment.');
    }
    // Student-facing gradebook reads must never expose results before the full
    // approval chain has released them. Hiding pending rows in the UI is not
    // sufficient because this endpoint is directly accessible to the client.
    const records = await this.prisma.courseGradeRecord.findMany({ where: { institutionId: actor.institutionId, offeringId, ...(actor.role === 'Student' ? { studentId: { in: offering.registrations.map((row) => row.studentId) }, status: 'APPROVED' } : {}) } });
    const policy = await this.prisma.resultApprovalPolicy.findUnique({ where: { institutionId: actor.institutionId }, select: { roles: true } });
    return { offering: { id: offering.id, code: offering.code, title: offering.title, programme: offering.programme, academicSession: offering.academicSession, semester: offering.semester, credits: offering.credits }, students: offering.registrations.map((row) => { const record = records.find((item) => item.studentId === row.studentId); return { studentId: row.student.studentNumber, studentName: row.student.name, programme: row.student.programme, scores: record?.scores ?? {}, status: record?.status ?? 'DRAFT', approvalPolicy: record?.approvalPolicy ?? policy?.roles ?? [], approvals: record?.approvals ?? [], updatedAt: record?.updatedAt ?? null, updatedBy: record?.updatedBy ?? null }; }) };
  }

  async saveMarks(userId: string, studentNumber: string, offeringId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    if (!['Institution Administrator', 'Lecturer', 'Class Tutor'].includes(actor.role)) throw new ForbiddenException('Your role cannot enter course marks.');
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, studentNumber } });
    const offering = await this.prisma.courseOffering.findFirst({ where: { id: offeringId, institutionId: actor.institutionId } });
    if (!student || !offering || student.programme !== offering.programme) throw new NotFoundException('Student or course not found.');
    if (actor.role === 'Lecturer' && offering.lecturer.toLowerCase() !== (await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } }))?.name.toLowerCase()) throw new ForbiddenException('This course is not assigned to you.');
    if (actor.role === 'Class Tutor') {
      const academic = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
      const config = academic?.data && typeof academic.data === 'object' && !Array.isArray(academic.data) ? academic.data as Record<string, unknown> : {};
      const rows = Array.isArray(config.tutorAssignments) ? config.tutorAssignments : [];
      const assignment = rows.find((item) => item && typeof item === 'object' && (item as Record<string, unknown>).tutorUserId === actor.id) as Record<string, unknown> | undefined;
      if (!Array.isArray(assignment?.programmes) || !assignment.programmes.includes(offering.programme)) throw new ForbiddenException('This programme is outside your tutor assignment.');
    }
    const registration = await this.prisma.courseRegistration.findFirst({ where: { institutionId: actor.institutionId, studentId: student.id, offeringId, status: 'APPROVED' } });
    if (!registration) throw new ConflictException('Marks can only be entered for students with an approved course registration.');
    const scheme = await this.prisma.gradingScheme.findFirst({ where: { institutionId: actor.institutionId, academicSession: offering.academicSession, programme: offering.programme, active: true } })
      ?? await this.prisma.gradingScheme.findFirst({ where: { institutionId: actor.institutionId, academicSession: offering.academicSession, programme: 'All programmes', active: true } });
    if (!scheme) throw new ConflictException('No active grading scheme applies to this course.');
    const criteria = Array.isArray(scheme.criteria) ? scheme.criteria as { id: string; category: string; weight: number }[] : [];
    if (!input.scores || typeof input.scores !== 'object' || Array.isArray(input.scores)) throw new BadRequestException('Provide valid marks.');
    const scores = input.scores as Record<string, unknown>;
    for (const [key, value] of Object.entries(scores)) if (!criteria.some((item) => item.id === key) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) throw new BadRequestException('Marks must match the active criteria and be between 0 and 100.');
    const policy = await this.prisma.resultApprovalPolicy.findUnique({ where: { institutionId: actor.institutionId }, select: { roles: true } });
    const activePolicy = Array.isArray(policy?.roles) ? policy.roles : [];
    const complete = criteria.every((item) => item.weight === 0 || Number.isFinite(scores[item.id]));
    const status = !complete ? 'DRAFT' : activePolicy.length ? 'PENDING_APPROVAL' : 'AWAITING_APPROVAL_SETUP';
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.courseGradeRecord.findUnique({ where: { studentId_offeringId: { studentId: student.id, offeringId } } });
      if (existing?.status === 'APPROVED') throw new ConflictException('This result has been released and cannot be edited. Contact the registrar to request a controlled amendment.');
      return tx.courseGradeRecord.upsert({ where: { studentId_offeringId: { studentId: student.id, offeringId } }, create: { institutionId: actor.institutionId, studentId: student.id, offeringId, scores: scores as Prisma.InputJsonValue, status, approvalPolicy: activePolicy as Prisma.InputJsonValue, approvals: [], updatedBy: actor.id }, update: { scores: scores as Prisma.InputJsonValue, status, approvalPolicy: activePolicy as Prisma.InputJsonValue, approvals: [], updatedBy: actor.id } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async approve(userId: string, studentNumber: string, offeringId: string) {
    const actor = await this.actor(userId, 'approve');
    const user = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const student = await tx.student.findFirst({ where: { institutionId: actor.institutionId, studentNumber } });
        const record = student ? await tx.courseGradeRecord.findFirst({ where: { institutionId: actor.institutionId, studentId: student.id, offeringId } }) : null;
        if (!record || record.status !== 'PENDING_APPROVAL') throw new NotFoundException('Pending result not found.');
        const registration = await tx.courseRegistration.findFirst({ where: { institutionId: actor.institutionId, studentId: record.studentId, offeringId, status: 'APPROVED' } });
        if (!registration) throw new ConflictException('The course registration is no longer approved, so its result cannot be released.');
        const policy = Array.isArray(record.approvalPolicy) ? record.approvalPolicy as string[] : [];
        const approvals = Array.isArray(record.approvals) ? record.approvals as { role: string; approvedBy: string; approvedAt: string }[] : [];
        if (policy[approvals.length] !== actor.role) throw new ForbiddenException('This result is waiting for a different approval role.');
        if (approvals.some((item) => item.role === actor.role)) throw new ConflictException('This approval stage was already completed.');
        const next = [...approvals, { role: actor.role, approvedBy: user?.name ?? actor.id, approvedAt: new Date().toISOString() }];
        return tx.courseGradeRecord.update({ where: { id: record.id }, data: { approvals: next, status: next.length === policy.length ? 'APPROVED' : 'PENDING_APPROVAL' } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') throw new ConflictException('This result changed while it was being approved. Refresh and review the current approval stage.');
      throw error;
    }
  }
}
