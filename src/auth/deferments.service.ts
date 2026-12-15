import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const requestTypes = ['Admission', 'Semester', 'Course', 'Examination'] as const;
type RequestType = typeof requestTypes[number];
type DefermentActor = { id: string; institutionId: string; email: string; name: string; role: string; active: boolean };

@Injectable()
export class DefermentsService {
  constructor(private readonly prisma: PrismaService) {}

  private eventMatchesStudent(event: { scopeType: string; scopeName: string; cohort: string; academicSession: string }, student: { programme: string; level: string | null; entrySession: string | null }, registeredSessions: Set<string>, data: Record<string, unknown>) {
    if (event.scopeType === 'Institution-wide') return true;
    if (event.scopeType === 'Programme') return event.scopeName === student.programme;
    if (event.scopeType === 'Academic session') return event.academicSession === student.entrySession || registeredSessions.has(event.academicSession);
    const cohort = `${student.programme} · ${student.level ?? 'Professional programme'}`;
    if (event.scopeType === 'Cohort' || event.scopeType === 'Student group') return event.scopeName === cohort || event.cohort === cohort;
    if (event.scopeType !== 'Department' && event.scopeType !== 'Faculty') return false;

    const programmes = Array.isArray(data.programmes) ? data.programmes : [];
    const departments = Array.isArray(data.departments) ? data.departments : [];
    const units = Array.isArray(data.units) ? data.units : [];
    const programme = programmes.find((item) => item && typeof item === 'object' && 'name' in item && item.name === student.programme);
    if (!programme || typeof programme !== 'object' || !('departmentId' in programme)) return false;
    const department = departments.find((item) => item && typeof item === 'object' && 'id' in item && item.id === programme.departmentId);
    if (event.scopeType === 'Department') return Boolean(department && typeof department === 'object' && 'name' in department && department.name === event.scopeName);
    const unitId = department && typeof department === 'object' && 'unitId' in department ? department.unitId : undefined;
    const unit = units.find((item) => item && typeof item === 'object' && 'id' in item && item.id === unitId);
    return Boolean(unit && typeof unit === 'object' && 'name' in unit && unit.name === event.scopeName);
  }

  private async actor(userId: string): Promise<DefermentActor> {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, role: true, active: true } });
    if (!actor?.active) throw new UnauthorizedException();
    return actor;
  }

  private async hasPermission(actor: DefermentActor, action: 'view' | 'create' | 'approve') {
    if (actor.role === 'Institution Administrator') return true;
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/deferments' } }, select: { view: true, create: true, approve: true } });
    return (override ?? defaultPermissions(actor.role).find((item) => item.path === '/deferments'))?.[action] ?? false;
  }

  private async studentForActor(actor: DefermentActor) {
    if (actor.role !== 'Student') throw new ForbiddenException('Only a signed-in student can submit a deferment request.');
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' }, status: { notIn: ['WITHDRAWN', 'GRADUATED', 'INACTIVE'] } }, select: { id: true, studentNumber: true, name: true, email: true, programme: true, level: true, status: true, entrySession: true } });
    if (!student) throw new ForbiddenException('No active student record is linked to this account. Contact your institution administrator.');
    return student;
  }

  private async currentSession(institutionId: string) {
    const [institution, config] = await Promise.all([
      this.prisma.institution.findUnique({ where: { id: institutionId }, select: { timezone: true, academicYearStartMonth: true } }),
      this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId }, select: { data: true } }),
    ]);
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const saved = data.currentAcademicSession;
    if (typeof saved === 'string' && /^\d{4}\/\d{4}$/.test(saved) && Number(saved.slice(5)) === Number(saved.slice(0, 4)) + 1) return saved;
    const timeZone = institution?.timezone ?? 'Africa/Lagos';
    const month = Number(new Intl.DateTimeFormat('en', { timeZone, month: 'numeric' }).format(new Date()));
    const year = Number(new Intl.DateTimeFormat('en', { timeZone, year: 'numeric' }).format(new Date()));
    const start = month >= (institution?.academicYearStartMonth ?? 9) ? year : year - 1;
    return `${start}/${start + 1}`;
  }

  private sessionsFrom(current: string) {
    const start = Number(current.slice(0, 4));
    return Array.from({ length: 6 }, (_, index) => `${start + index}/${start + index + 1}`);
  }

  private serialize(record: { id: string; type: string; requestedSession: string; course: string | null; reason: string; status: string; submittedAt: Date; reviewedAt: Date | null; reviewedByName: string | null; adminNote: string | null; student: { studentNumber: string; name: string; programme: string }; }) {
    return {
      id: record.id,
      type: record.type,
      requestedSession: record.requestedSession,
      ...(record.course ? { course: record.course } : {}),
      reason: record.reason,
      status: ({ PENDING: 'Pending approval', APPROVED: 'Approved', DECLINED: 'Declined' } as Record<string, string>)[record.status] ?? record.status,
      submittedAt: record.submittedAt.toISOString(),
      ...(record.reviewedAt ? { reviewedAt: record.reviewedAt.toISOString() } : {}),
      ...(record.reviewedByName ? { reviewedBy: record.reviewedByName } : {}),
      ...(record.adminNote ? { adminNote: record.adminNote } : {}),
      studentId: record.student.studentNumber,
      studentName: record.student.name,
      programme: record.student.programme,
    };
  }

  async list(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId);
    if (!await this.hasPermission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to deferment requests.');
    const page = Number(typeof query.page === 'string' ? query.page : 1);
    const pageSize = Number(typeof query.pageSize === 'string' ? query.pageSize : 20);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const statusMap: Record<string, string> = { 'Pending approval': 'PENDING', Approved: 'APPROVED', Declined: 'DECLINED' };
    const statusFilter = typeof query.status === 'string' ? query.status : '';
    if (statusFilter && statusFilter !== 'All requests' && !statusMap[statusFilter]) throw new BadRequestException('Choose a valid deferment status.');
    const isStudent = actor.role === 'Student';
    const canReview = !isStudent && await this.hasPermission(actor, 'approve');
    if (!isStudent && !canReview) throw new ForbiddenException('Only authorised reviewers can view student deferment requests.');
    const student = isStudent ? await this.studentForActor(actor) : null;
    const currentSession = await this.currentSession(actor.institutionId);
    const sessions = this.sessionsFrom(currentSession);
    const [courseOptions, examinationOptions] = student ? await Promise.all([
      this.prisma.courseRegistration.findMany({
        where: { institutionId: actor.institutionId, studentId: student.id, status: 'APPROVED', offering: { institutionId: actor.institutionId, academicSession: { in: sessions } } },
        select: { offering: { select: { id: true, code: true, title: true, academicSession: true, semester: true } } },
        orderBy: [{ offering: { academicSession: 'asc' } }, { offering: { semester: 'asc' } }, { offering: { code: 'asc' } }],
      }),
      this.prisma.calendarEvent.findMany({
        where: { institutionId: actor.institutionId, status: 'Published', academicSession: { in: sessions } },
        select: { id: true, title: true, category: true, scopeType: true, scopeName: true, cohort: true, academicSession: true, courseCode: true },
        orderBy: [{ academicSession: 'asc' }, { startDate: 'asc' }, { startTime: 'asc' }],
        take: 1000,
      }),
    ]) : [[], []];
    const registeredSessions = new Set(courseOptions.map(({ offering }) => offering.academicSession));
    const structureConfig = student ? await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }) : null;
    const structure = structureConfig?.data && typeof structureConfig.data === 'object' && !Array.isArray(structureConfig.data) ? structureConfig.data as Record<string, unknown> : {};
    const exams = examinationOptions.filter((event) => {
      const exam = event.category.toLowerCase().includes('examination') || event.title.toLowerCase().includes('exam');
      if (!exam) return false;
      if (event.courseCode && !courseOptions.some(({ offering }) => offering.academicSession === event.academicSession && offering.code.toLowerCase() === event.courseCode?.toLowerCase())) return false;
      return student ? this.eventMatchesStudent(event, student, registeredSessions, structure) : false;
    });
    const search = (typeof query.search === 'string' ? query.search : '').trim().slice(0, 200);
    const where: Prisma.StudentDefermentRequestWhereInput = {
      institutionId: actor.institutionId,
      ...(student ? { studentId: student.id } : {}),
      ...(statusFilter && statusFilter !== 'All requests' ? { status: statusMap[statusFilter] } : {}),
      ...(search ? { OR: [
        { student: { name: { contains: search, mode: 'insensitive' } } },
        { student: { studentNumber: { contains: search, mode: 'insensitive' } } },
        { student: { programme: { contains: search, mode: 'insensitive' } } },
        { reason: { contains: search, mode: 'insensitive' } },
        { course: { contains: search, mode: 'insensitive' } },
        { type: { contains: search, mode: 'insensitive' } },
      ] } : {}),
    };
    const baseWhere = { institutionId: actor.institutionId, ...(student ? { studentId: student.id } : {}) };
    const [rows, total, pending, approved, canCreate] = await Promise.all([
      this.prisma.studentDefermentRequest.findMany({ where, include: { student: { select: { studentNumber: true, name: true, programme: true } } }, orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.studentDefermentRequest.count({ where }),
      this.prisma.studentDefermentRequest.count({ where: { ...baseWhere, status: 'PENDING' } }),
      this.prisma.studentDefermentRequest.count({ where: { ...baseWhere, status: 'APPROVED' } }),
      isStudent && this.hasPermission(actor, 'create'),
    ]);
    const canRequestAdmission = Boolean(student && student.status === 'PENDING');
    return {
      requests: rows.map((row) => this.serialize(row)), total, page, pageSize, totalPages: Math.ceil(total / pageSize),
      summary: { total: await this.prisma.studentDefermentRequest.count({ where: baseWhere }), pending, approved },
      student: student ? { id: student.studentNumber, name: student.name, programme: student.programme, level: student.level, status: student.status, entrySession: student.entrySession, canRequestAdmission } : null,
      deferableCourses: courseOptions.map(({ offering }) => ({ id: offering.id, label: `${offering.code} · ${offering.title}`, academicSession: offering.academicSession, semester: offering.semester })),
      deferableExaminations: exams.map((event) => ({ id: event.id, label: `${event.courseCode ? `${event.courseCode} · ` : ''}${event.title}`, academicSession: event.academicSession })),
      currentSession, sessions,
      permissions: { canCreate: Boolean(canCreate), canReview: Boolean(canReview) },
    };
  }

  async create(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (!await this.hasPermission(actor, 'create')) throw new ForbiddenException('Your role does not have permission to submit deferment requests.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid deferment request.');
    const student = await this.studentForActor(actor);
    const type = typeof input.type === 'string' ? input.type : '';
    if (!requestTypes.includes(type as RequestType)) throw new BadRequestException('Choose a valid deferment type.');
    const requestedSession = typeof input.requestedSession === 'string' ? input.requestedSession.trim() : '';
    const current = await this.currentSession(actor.institutionId);
    const sessions = this.sessionsFrom(current);
    if (!sessions.includes(requestedSession)) throw new BadRequestException('Choose an available academic session.');
    let course = typeof input.course === 'string' ? input.course.trim() : '';
    const requiresCourse = type === 'Course' || type === 'Examination';
    if (requiresCourse && course.length < 2) throw new BadRequestException('Enter the course or examination you want to defer.');
    if (!requiresCourse && course) throw new BadRequestException('Course or examination details only apply to course and examination deferments.');
    if (course.length > 160) throw new BadRequestException('Course or examination must be 160 characters or fewer.');
    if (requiresCourse) {
      if (type === 'Course') {
        const registration = await this.prisma.courseRegistration.findFirst({ where: { institutionId: actor.institutionId, studentId: student.id, status: 'APPROVED', offeringId: course, offering: { institutionId: actor.institutionId, academicSession: requestedSession } }, select: { offering: { select: { code: true, title: true } } } });
        if (!registration) throw new BadRequestException('Choose a course you are approved to take in the requested academic session.');
        course = `${registration.offering.code} · ${registration.offering.title}`;
      } else {
        const event = await this.prisma.calendarEvent.findFirst({ where: { id: course, institutionId: actor.institutionId, status: 'Published', academicSession: requestedSession }, select: { id: true, title: true, category: true, scopeType: true, scopeName: true, cohort: true, academicSession: true, courseCode: true } });
        const isExam = event && (event.category.toLowerCase().includes('examination') || event.title.toLowerCase().includes('exam'));
        const registrationFilter: Prisma.CourseRegistrationWhereInput = { institutionId: actor.institutionId, studentId: student.id, status: 'APPROVED', offering: { academicSession: requestedSession, ...(event?.courseCode ? { code: { equals: event.courseCode, mode: 'insensitive' } } : {}) } };
        const hasRegistration = await this.prisma.courseRegistration.findFirst({ where: registrationFilter, select: { id: true } });
        const hasSessionAccess = event && (!event.courseCode || Boolean(hasRegistration)) && (event.academicSession === student.entrySession || Boolean(hasRegistration));
        const config = event && ['Department', 'Faculty'].includes(event.scopeType) ? await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }) : null;
        const structure = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
        const matchesStudent = event && (event.scopeType === 'Academic session' ? Boolean(hasSessionAccess) : this.eventMatchesStudent(event, student, new Set(hasSessionAccess ? [event.academicSession] : []), structure));
        if (!isExam || !matchesStudent) throw new BadRequestException('Choose a published examination available to your student cohort in the requested academic session.');
        course = `${event.courseCode ? `${event.courseCode} · ` : ''}${event.title}`;
      }
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 10 || reason.length > 4000) throw new BadRequestException('Reason must contain 10 to 4,000 characters.');
    if (type === 'Admission') {
      if (student.status !== 'PENDING') throw new BadRequestException('Admission deferment is available only before student clearance is complete.');
      const admissionSession = student.entrySession ?? current;
      if (requestedSession <= admissionSession) throw new BadRequestException('Choose an academic session after your admission session.');
    }
    const requestKey = `${type}:${requestedSession}:${course.toLowerCase().replace(/\s+/g, ' ')}`;
    try {
      const created = await this.prisma.studentDefermentRequest.create({
        data: { institutionId: actor.institutionId, studentId: student.id, type, requestedSession, requestKey, course: course || null, reason },
        include: { student: { select: { studentNumber: true, name: true, programme: true } } },
      });
      return this.serialize(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('You already have a pending request for this deferment.');
      throw error;
    }
  }

  async review(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role === 'Student' || !await this.hasPermission(actor, 'approve')) throw new ForbiddenException('Your role does not have permission to review deferment requests.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid review decision.');
    const decision = input.status === 'Approved' ? 'APPROVED' : input.status === 'Declined' ? 'DECLINED' : '';
    if (!decision) throw new BadRequestException('Choose Approved or Declined.');
    const adminNote = typeof input.adminNote === 'string' ? input.adminNote.trim() : '';
    if (adminNote.length > 1000) throw new BadRequestException('Review note must be 1,000 characters or fewer.');
    if (decision === 'DECLINED' && adminNote.length < 5) throw new BadRequestException('Add a short explanation when declining a request.');
    const existing = await this.prisma.studentDefermentRequest.findFirst({ where: { id, institutionId: actor.institutionId }, select: { id: true, studentId: true, status: true, type: true, requestedSession: true } });
    if (!existing) throw new NotFoundException('Deferment request not found.');
    if (existing.status !== 'PENDING') throw new ConflictException('This deferment request has already been reviewed.');
    const record = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.studentDefermentRequest.updateMany({ where: { id, institutionId: actor.institutionId, status: 'PENDING' }, data: { status: decision, requestKey: null, reviewedById: actor.id, reviewedByName: actor.name, reviewedAt: new Date(), adminNote: adminNote || null } });
      if (!updated.count) throw new ConflictException('This deferment request has already been reviewed.');
      if (decision === 'APPROVED' && existing.type === 'Admission') {
        const studentUpdated = await tx.student.updateMany({ where: { id: existing.studentId, institutionId: actor.institutionId, status: 'PENDING' }, data: { entrySession: existing.requestedSession } });
        if (!studentUpdated.count) throw new ConflictException('The student admission status changed. Refresh the request before approving it.');
      }
      return tx.studentDefermentRequest.findFirst({ where: { id, institutionId: actor.institutionId }, include: { student: { select: { studentNumber: true, name: true, programme: true } } } });
    });
    if (!record) throw new NotFoundException('Deferment request not found.');
    return this.serialize(record);
  }
}
