import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma, type CalendarEvent as CalendarEventRecord } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const scopeTypes = ['Institution-wide', 'Academic session', 'Cohort', 'Faculty', 'Department', 'Programme', 'Staff group', 'Student group'];
const categories = ['Academic', 'Registration', 'Examination', 'Admissions', 'Finance', 'Staff', 'Student life', 'Holiday', 'Other'];
type CalendarActor = { id: string; institutionId: string; email: string; name: string; role: string; active: boolean };
type CalendarDraft = Omit<CalendarEventRecord, 'id' | 'institutionId' | 'createdById' | 'createdBy' | 'reviewedById' | 'reviewedBy' | 'reviewNote' | 'notificationSentAt' | 'createdAt' | 'updatedAt'>;
type Recipient = { email: string };

@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string, action: 'view' | 'create' | 'approve' = 'view'): Promise<CalendarActor> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, role: true, active: true } });
    if (!user?.active) throw new UnauthorizedException();
    const saved = user.role === 'Institution Administrator' ? null : await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/calendar' } }, select: { view: true, create: true, approve: true } });
    const permission = saved ?? defaultPermissions(user.role).find((item) => item.path === '/calendar');
    if (!permission?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to the calendar.`);
    return user;
  }

  private async data(institutionId: string) {
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId }, select: { data: true } });
    return config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
  }

  private async canCreate(actor: CalendarActor) {
    if (actor.role === 'Institution Administrator') return true;
    const saved = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/calendar' } }, select: { create: true } });
    return (saved ?? defaultPermissions(actor.role).find((item) => item.path === '/calendar'))?.create ?? false;
  }

  private async canApprove(actor: CalendarActor) {
    if (actor.role === 'Institution Administrator') return true;
    const saved = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/calendar' } }, select: { approve: true } });
    return (saved ?? defaultPermissions(actor.role).find((item) => item.path === '/calendar'))?.approve ?? false;
  }

  async options(userId: string) {
    const actor = await this.actor(userId);
    const [structure, students, offerings, institution, canCreateEvent, canApprove, assignments, student] = await Promise.all([
      this.data(actor.institutionId),
      this.prisma.student.findMany({ where: { institutionId: actor.institutionId, status: { notIn: ['WITHDRAWN', 'GRADUATED', 'INACTIVE'] } }, select: { programme: true, level: true, entrySession: true } }),
      this.prisma.courseOffering.findMany({ where: { institutionId: actor.institutionId }, distinct: ['academicSession'], select: { academicSession: true } }),
      this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { timezone: true, academicYearStartMonth: true } }),
      this.canCreate(actor), this.canApprove(actor),
      this.prisma.user.findMany({ where: { institutionId: actor.institutionId, active: true }, distinct: ['role'], select: { role: true } }),
      this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' } }, select: { programme: true, level: true, entrySession: true } }),
    ]);
    const tutorAssignments: Record<string, unknown>[] = Array.isArray(structure.tutorAssignments) ? structure.tutorAssignments.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')) : [];
    const myAssignment = tutorAssignments.find((item) => item.tutorUserId === actor.id || (typeof item.tutorName === 'string' && item.tutorName.toLowerCase() === actor.name.toLowerCase()));
    const tutorProgrammes = myAssignment && Array.isArray(myAssignment.programmes) ? myAssignment.programmes.filter((item): item is string => typeof item === 'string') : [];
    const canManageCalendar = canCreateEvent && actor.role !== 'Class Tutor';
    const cohortName = (programme: string, level: string | null) => `${programme} · ${level ?? 'Professional programme'}`;
    const ownCohort = student ? cohortName(student.programme, student.level) : '';
    const cohorts = [...new Set(students.filter((item) => canManageCalendar || (actor.role === 'Class Tutor' && tutorProgrammes.includes(item.programme)) || (actor.role === 'Student' && ownCohort === cohortName(item.programme, item.level))).map((item) => cohortName(item.programme, item.level)))].sort();
    const sessions = [...new Set([...offerings.map((item) => item.academicSession), ...students.flatMap((item) => item.entrySession ? [item.entrySession] : [])])].sort().reverse();
    const month = Number(new Intl.DateTimeFormat('en', { timeZone: institution?.timezone ?? 'Africa/Lagos', month: 'numeric' }).format(new Date()));
    const year = Number(new Intl.DateTimeFormat('en', { timeZone: institution?.timezone ?? 'Africa/Lagos', year: 'numeric' }).format(new Date()));
    const start = month >= (institution?.academicYearStartMonth ?? 9) ? year : year - 1;
    const computedSession = `${start}/${start + 1}`;
    const currentSession = typeof structure.currentAcademicSession === 'string' && /^\d{4}\/\d{4}$/.test(structure.currentAcademicSession) && Number(structure.currentAcademicSession.slice(5)) === Number(structure.currentAcademicSession.slice(0, 4)) + 1 ? structure.currentAcademicSession : computedSession;
    if (!sessions.includes(currentSession)) sessions.unshift(currentSession);
    return {
      categories, scopeTypes, sessions, cohorts,
      departments: canManageCalendar && Array.isArray(structure.departments) ? structure.departments : [],
      units: canManageCalendar && Array.isArray(structure.units) ? structure.units : [],
      programmes: canManageCalendar && Array.isArray(structure.programmes) ? structure.programmes : [],
      fixedLectureTimes: (canManageCalendar ? tutorAssignments : actor.role === 'Class Tutor' && myAssignment ? [myAssignment] : []).flatMap((assignment) => Array.isArray(assignment.fixedLectureTimes) ? assignment.fixedLectureTimes.filter((slot): slot is Record<string, unknown> => Boolean(slot && typeof slot === 'object')).map((slot) => ({ ...slot, tutorName: typeof assignment.tutorName === 'string' ? assignment.tutorName : 'Teaching staff' })) : []),
      staffGroups: canManageCalendar ? [...new Set(assignments.map((item) => item.role).filter((item): item is string => typeof item === 'string' && !['Applicant', 'Parent / Sponsor', 'Alumnus', 'Student'].includes(item)))].sort() : [],
      myCohort: student ? cohortName(student.programme, student.level) : '',
      currentSession, timeZone: institution?.timezone ?? 'Africa/Lagos',
      permissions: { canCreateEvent: canManageCalendar, canScheduleClass: canCreateEvent, canApprove, isClassTutor: actor.role === 'Class Tutor' },
    };
  }

  async list(userId: string) {
    const actor = await this.actor(userId);
    const [rows, structure, student, options] = await Promise.all([
      this.prisma.calendarEvent.findMany({ where: { institutionId: actor.institutionId }, orderBy: [{ startDate: 'asc' }, { startTime: 'asc' }], take: 1000 }),
      this.data(actor.institutionId),
      this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' } }, select: { programme: true, level: true, entrySession: true, courseRegistrations: { where: { status: 'APPROVED' }, select: { offering: { select: { academicSession: true } } } } } }),
      this.options(userId),
    ]);
    const isManager = options.permissions.canCreateEvent || options.permissions.canApprove;
    const tutorProgrammes = this.tutorProgrammes(structure, actor);
    const visible = rows.filter((event) => {
      if (isManager) return true;
      if (actor.role === 'Class Tutor') return event.eventType === 'Class' && (event.createdById === actor.id || (event.status === 'Published' && tutorProgrammes.some((programme) => event.cohort.startsWith(`${programme} ·`))));
      if (event.status !== 'Published') return false;
      if (event.eventType === 'Class') return actor.role === 'Student' && Boolean(student && event.cohort === `${student.programme} · ${student.level ?? 'Professional programme'}`);
      if (event.scopeType === 'Institution-wide') return true;
      if (event.scopeType === 'Staff group') return event.scopeName === actor.role;
      if (!student) return false;
      if (event.scopeType === 'Academic session') return event.academicSession === student.entrySession || student.courseRegistrations.some((registration) => registration.offering.academicSession === event.academicSession);
      if (event.scopeType === 'Programme') return event.scopeName === student.programme;
      if (event.scopeType === 'Cohort' || event.scopeType === 'Student group') return event.scopeName === `${student.programme} · ${student.level ?? 'Professional programme'}` || event.cohort === `${student.programme} · ${student.level ?? 'Professional programme'}`;
      return this.matchesStructureScope(event, structure, student.programme);
    });
    return { events: visible.map((event) => this.serialize(event)), permissions: options.permissions };
  }

  private tutorProgrammes(data: Record<string, unknown>, actor: CalendarActor) {
    const list: Record<string, unknown>[] = Array.isArray(data.tutorAssignments) ? data.tutorAssignments.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')) : [];
    const assignment = list.find((item) => item && typeof item === 'object' && ('tutorUserId' in item && item.tutorUserId === actor.id || 'tutorName' in item && typeof item.tutorName === 'string' && item.tutorName.toLowerCase() === actor.name.toLowerCase()));
    return assignment && Array.isArray(assignment.programmes) ? assignment.programmes.filter((item: unknown): item is string => typeof item === 'string') : [];
  }

  private matchesStructureScope(event: CalendarEventRecord, data: Record<string, unknown>, programme: string) {
    const programmes = Array.isArray(data.programmes) ? data.programmes : [];
    const departments = Array.isArray(data.departments) ? data.departments : [];
    const units = Array.isArray(data.units) ? data.units : [];
    const programmeRecord = programmes.find((item) => item && typeof item === 'object' && 'name' in item && item.name === programme);
    if (!programmeRecord || typeof programmeRecord !== 'object' || !('departmentId' in programmeRecord)) return false;
    const department = departments.find((item) => item && typeof item === 'object' && 'id' in item && item.id === programmeRecord.departmentId);
    if (event.scopeType === 'Department') return Boolean(department && typeof department === 'object' && 'name' in department && department.name === event.scopeName);
    const unitId = department && typeof department === 'object' && 'unitId' in department ? department.unitId : undefined;
    const unit = units.find((item) => item && typeof item === 'object' && 'id' in item && item.id === unitId);
    return event.scopeType === 'Faculty' && Boolean(unit && typeof unit === 'object' && 'name' in unit && unit.name === event.scopeName);
  }

  private serialize(event: CalendarEventRecord) {
    return { ...event, startDate: event.startDate.toISOString().slice(0, 10), endDate: event.endDate.toISOString().slice(0, 10) };
  }

  private validDate(value: unknown, label: string) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) throw new BadRequestException(`Choose a valid ${label}.`);
    return new Date(`${value}T00:00:00.000Z`);
  }

  private async normalize(actor: CalendarActor, input: Record<string, unknown>, old?: CalendarEventRecord): Promise<CalendarDraft> {
    const text = (key: string, fallback = '') => typeof input[key] === 'string' ? (input[key] as string).trim() : fallback;
    const title = text('title'); const category = text('category', old?.category ?? 'Academic');
    const eventType = input.eventType === 'Class' || old?.eventType === 'Class' ? 'Class' : 'Event';
    const allDay = typeof input.allDay === 'boolean' ? input.allDay : old?.allDay ?? false;
    const startDate = this.validDate(input.startDate ?? old?.startDate.toISOString().slice(0, 10), 'start date');
    const endDate = this.validDate(input.endDate ?? old?.endDate.toISOString().slice(0, 10), 'end date');
    const startTime = allDay ? '' : text('startTime', old?.startTime ?? '09:00');
    const endTime = allDay ? '' : text('endTime', old?.endTime ?? '10:00');
    const academicSession = text('academicSession', old?.academicSession ?? '');
    let scopeType = text('scopeType', old?.scopeType ?? 'Institution-wide');
    let cohort = text('cohort', old?.cohort ?? '');
    let scopeName = text('scopeName', old?.scopeName ?? '');
    if (eventType === 'Class') { scopeType = 'Cohort'; cohort = cohort || scopeName; scopeName = cohort; }
    const requestedStatus = input.status === 'Draft' ? 'Draft' : input.status === 'Published' ? 'Published' : old?.status ?? 'Draft';
    const isTutor = actor.role === 'Class Tutor' && eventType === 'Class';
    if (isTutor) {
      const programmes = this.tutorProgrammes(await this.data(actor.institutionId), actor);
      if (!programmes.some((programme) => cohort.startsWith(`${programme} ·`))) throw new ForbiddenException('You can only submit class schedules for cohorts in your teaching assignment.');
    }
    const status = isTutor ? 'Pending approval' : requestedStatus;
    const approvalStatus = eventType !== 'Class' ? 'Not required' : isTutor ? 'Pending approval' : status === 'Published' ? 'Approved' : old?.approvalStatus === 'Rejected' ? 'Rejected' : 'Not required';
    const notifyOnPublish = typeof input.notifyOnPublish === 'boolean' ? input.notifyOnPublish : old?.notifyOnPublish ?? true;
    if (title.length < 3 || title.length > 160) throw new BadRequestException('Event title must be between 3 and 160 characters.');
    if (!categories.includes(category)) throw new BadRequestException('Choose a valid calendar category.');
    if (!scopeTypes.includes(scopeType)) throw new BadRequestException('Choose a valid calendar audience scope.');
    if (!/^\d{4}\/\d{4}$/.test(academicSession)) throw new BadRequestException('Enter an academic session such as 2026/2027.');
    if (endDate < startDate || endDate.getTime() - startDate.getTime() > 370 * 86_400_000) throw new BadRequestException('Event end date must be on or after its start date and within 370 days.');
    if (!allDay && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) || (startDate.getTime() === endDate.getTime() && endTime <= startTime))) throw new BadRequestException('Choose valid event times; the end time must follow the start time.');
    if (eventType === 'Class' && !cohort) throw new BadRequestException('Select the class cohort.');
    if (eventType === 'Class') {
      const [programme, level] = cohort.split(/\s*[·•]\s*/).map((part) => part.trim());
      const levelFilter = level === 'Professional programme' ? null : level ?? '';
      if (!programme || !level || !await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, programme, level: levelFilter, status: { notIn: ['WITHDRAWN', 'GRADUATED', 'INACTIVE'] } }, select: { id: true } })) throw new BadRequestException('Choose a cohort that has active students in this institution.');
    }
    if (scopeType !== 'Institution-wide' && !scopeName) throw new BadRequestException(`Enter the ${scopeType.toLowerCase()} audience name.`);
    if (scopeType === 'Academic session') scopeName = academicSession;
    return {
      title, category, scopeType, scopeName, academicSession, cohort, startDate, endDate, startTime, endTime, allDay,
      location: text('location', old?.location ?? '').slice(0, 240), description: text('description', old?.description ?? '').slice(0, 10_000),
      status, eventType, courseCode: text('courseCode', old?.courseCode ?? '') || null, approvalStatus,
      notifyOnPublish,
    };
  }

  private async recipientEmails(institutionId: string, event: CalendarDraft): Promise<Recipient[]> {
    const emails = new Set<string>();
    const add = (values: { email: string }[]) => values.forEach((value) => { const email = value.email.trim().toLowerCase(); if (email) emails.add(email); });
    const studentsWhere: Prisma.StudentWhereInput = { institutionId, status: { notIn: ['WITHDRAWN', 'GRADUATED', 'INACTIVE'] } };
    if (event.scopeType === 'Cohort' || event.scopeType === 'Student group') {
      const [programme, level] = event.scopeName.split(/\s*[·•]\s*/);
      if (programme && level) { studentsWhere.programme = programme; studentsWhere.level = level === 'Professional programme' ? null : level; }
      else studentsWhere.programme = event.scopeName;
    } else if (event.scopeType === 'Programme') studentsWhere.programme = event.scopeName;
    else if (event.scopeType === 'Academic session') {
      studentsWhere.OR = [
        { entrySession: event.academicSession },
        { courseRegistrations: { some: { status: 'APPROVED', offering: { academicSession: event.academicSession } } } },
      ];
    } else if (event.scopeType === 'Faculty' || event.scopeType === 'Department') {
      const data = await this.data(institutionId);
      const departments = Array.isArray(data.departments) ? data.departments : [];
      const units = Array.isArray(data.units) ? data.units : [];
      const programmes = Array.isArray(data.programmes) ? data.programmes : [];
      const unit = event.scopeType === 'Faculty' ? units.find((item) => item && typeof item === 'object' && 'name' in item && item.name === event.scopeName) : undefined;
      const department = event.scopeType === 'Department' ? departments.find((item) => item && typeof item === 'object' && 'name' in item && item.name === event.scopeName) : undefined;
      const departmentIds = departments.flatMap((item) => item && typeof item === 'object' && 'id' in item && typeof item.id === 'string' && (event.scopeType === 'Department' ? item.id === (department && 'id' in department ? department.id : '') : 'unitId' in item && unit && 'id' in unit && item.unitId === unit.id) ? [item.id] : []);
      const programmeNames = programmes.flatMap((item) => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' && 'departmentId' in item && typeof item.departmentId === 'string' && departmentIds.includes(item.departmentId) ? [item.name] : []);
      if (!programmeNames.length) return [];
      studentsWhere.programme = { in: programmeNames };
    } else if (event.scopeType === 'Staff group') {
      add(await this.prisma.user.findMany({ where: { institutionId, active: true, role: event.scopeName }, select: { email: true } }));
      return [...emails].map((email) => ({ email }));
    } else if (event.scopeType === 'Other') return [];

    if (event.scopeType === 'Institution-wide') {
      const [students, users] = await Promise.all([
        this.prisma.student.findMany({ where: studentsWhere, select: { email: true } }),
        this.prisma.user.findMany({ where: { institutionId, active: true, role: { notIn: ['Applicant', 'Parent / Sponsor', 'Alumnus'] } }, select: { email: true } }),
      ]);
      add(students); add(users);
    } else {
      add(await this.prisma.student.findMany({ where: studentsWhere, select: { email: true } }));
    }
    return [...emails].map((email) => ({ email }));
  }

  private async createNotice(tx: Prisma.TransactionClient, actor: CalendarActor, event: CalendarEventRecord, recipients: Recipient[]) {
    const now = new Date();
    await tx.announcement.create({ data: {
      institutionId: actor.institutionId, createdById: actor.id, createdByName: actor.name,
      calendarEventId: event.id, subject: `Calendar: ${event.title}`,
      body: `${event.title}\n${event.category} · ${event.scopeName}\n${event.allDay ? 'All day' : `${event.startTime}–${event.endTime}`} · ${event.location || 'Location to be announced'}\n${event.description}`.trim(),
      audience: event.scopeType, department: event.scopeType === 'Department' ? event.scopeName : null,
      channel: 'In-app notification', status: 'SENT', sentAt: now,
      recipients: { create: recipients.map((recipient) => ({ email: recipient.email, channel: 'IN_APP', status: 'DELIVERED', deliveredAt: now })) },
    } });
  }

  async create(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const eventType = input.eventType === 'Class' ? 'Class' : 'Event';
    if (actor.role === 'Class Tutor' && eventType !== 'Class') throw new ForbiddenException('Class tutors may submit class schedules only.');
    const draft = await this.normalize(actor, input);
    const noticeRecipients = draft.status === 'Published' && draft.notifyOnPublish ? await this.recipientEmails(actor.institutionId, draft) : [];
    if (draft.status === 'Published' && draft.notifyOnPublish && !noticeRecipients.length) throw new BadRequestException('This event audience has no eligible recipients. Adjust the audience or disable notification.');
    const event = await this.prisma.$transaction(async (tx) => {
      const created = await tx.calendarEvent.create({ data: { ...draft, institutionId: actor.institutionId, createdById: actor.id, createdBy: actor.name } });
      if (noticeRecipients.length) {
        await this.createNotice(tx, actor, created, noticeRecipients);
        return tx.calendarEvent.update({ where: { id: created.id }, data: { notificationSentAt: new Date() } });
      }
      return created;
    });
    return { event: this.serialize(event) };
  }

  async update(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const old = await this.prisma.calendarEvent.findFirst({ where: { id, institutionId: actor.institutionId } });
    if (!old) throw new NotFoundException('Calendar event not found.');
    const manager = actor.role !== 'Class Tutor';
    if (!manager && !(old.eventType === 'Class' && old.createdById === actor.id && old.status !== 'Published')) throw new ForbiddenException('You can only edit your own class requests before they are published.');
    const draft = await this.normalize(actor, input, old);
    const shouldNotify = draft.status === 'Published' && draft.notifyOnPublish && !old.notificationSentAt;
    const noticeRecipients = shouldNotify ? await this.recipientEmails(actor.institutionId, draft) : [];
    if (shouldNotify && !noticeRecipients.length) throw new BadRequestException('This event audience has no eligible recipients. Adjust the audience or disable notification.');
    const saved = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.calendarEvent.update({ where: { id }, data: { ...draft, ...(draft.status === 'Published' && draft.eventType === 'Class' ? { approvalStatus: 'Approved', reviewedById: actor.id, reviewedBy: actor.name, reviewNote: null } : {}) } });
      if (noticeRecipients.length) {
        await this.createNotice(tx, actor, updated, noticeRecipients);
        return tx.calendarEvent.update({ where: { id }, data: { notificationSentAt: new Date() } });
      }
      return updated;
    });
    return { event: this.serialize(saved) };
  }

  async review(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'approve');
    const old = await this.prisma.calendarEvent.findFirst({ where: { id, institutionId: actor.institutionId, eventType: 'Class', status: 'Pending approval' } });
    if (!old) throw new NotFoundException('Pending class request not found.');
    const approved = input.approved === true;
    const reviewNote = typeof input.note === 'string' ? input.note.trim().slice(0, 2000) : '';
    const draft = { ...old, status: approved ? 'Published' : 'Draft', approvalStatus: approved ? 'Approved' : 'Rejected' } as CalendarDraft;
    const recipients = approved && old.notifyOnPublish ? await this.recipientEmails(actor.institutionId, draft) : [];
    if (approved && old.notifyOnPublish && !recipients.length) throw new BadRequestException('This class has no eligible cohort recipients. Check the cohort matches the student programme and level.');
    const event = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.calendarEvent.update({ where: { id }, data: { status: approved ? 'Published' : 'Draft', approvalStatus: approved ? 'Approved' : 'Rejected', reviewedById: actor.id, reviewedBy: actor.name, reviewNote: approved ? null : reviewNote || 'Please revise the proposed class details and resubmit.' } });
      if (recipients.length) {
        await this.createNotice(tx, actor, updated, recipients);
        return tx.calendarEvent.update({ where: { id }, data: { notificationSentAt: new Date() } });
      }
      return updated;
    });
    return { event: this.serialize(event) };
  }
}
