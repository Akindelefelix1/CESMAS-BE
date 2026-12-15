import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';
import { EmailService } from './email.service';

type Actor = { id: string; institutionId: string; email: string; name: string; role: string };
type SessionInput = { offeringId?: unknown; classDate?: unknown; startTime?: unknown; endTime?: unknown; location?: unknown; studyMode?: unknown; geofence?: unknown; emailNotifications?: unknown };
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);
  constructor(private readonly prisma: PrismaService, private readonly email: EmailService) {}

  private async notifyClassStudents(tx: Prisma.TransactionClient, input: { actor: Actor; offering: { code: string; title: string }; offeringId: string; date: Date; startTime: string; endTime: string; location: string; studyMode: string; emailNotifications: boolean }) {
    const registrationModes = input.studyMode === 'Hybrid' ? ['On-site', 'Virtual'] : [input.studyMode];
    const registrations = await tx.courseRegistration.findMany({ where: { institutionId: input.actor.institutionId, offeringId: input.offeringId, studyMode: { in: registrationModes }, status: 'APPROVED' }, select: { student: { select: { email: true } } } });
    const emails = [...new Set(registrations.map((row) => row.student.email.trim().toLowerCase()).filter(Boolean))];
    if (!emails.length) return null;
    const dateLabel = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'UTC' }).format(input.date);
    const subject = `Class schedule: ${input.offering.code} · ${input.offering.title}`.slice(0, 160);
    const body = `Your class schedule is shown below for your approved course registration.\n\nCourse: ${input.offering.code} · ${input.offering.title}\nDate: ${dateLabel}\nTime: ${input.startTime}–${input.endTime} (institution local time)\nLocation: ${input.location}\nDelivery mode: ${input.studyMode}\n\nOpen Attendance in your student portal during class time and refresh your class list to check in when the register is open.`;
    const deliveredAt = new Date();
    const announcement = await tx.announcement.create({ data: {
      institutionId: input.actor.institutionId, createdById: input.actor.id, createdByName: input.actor.name,
      subject, body, audience: 'Students in class', channel: input.emailNotifications ? 'Email and in-app notification' : 'In-app notification', status: input.emailNotifications ? 'SENDING' : 'SENT', sentAt: input.emailNotifications ? null : deliveredAt,
      recipients: { createMany: { data: emails.flatMap((email) => [
        { email, channel: 'IN_APP', status: 'DELIVERED', deliveredAt },
        ...(input.emailNotifications ? [{ email, channel: 'EMAIL', status: 'PENDING' }] : []),
      ]) } },
    } });
    return input.emailNotifications ? { id: announcement.id, emails, subject, body } : null;
  }

  private async deliverClassNotificationEmails(notification: { id: string; emails: string[] }, institutionId: string, senderName: string, subject: string, body: string) {
    const institution = await this.prisma.institution.findUnique({ where: { id: institutionId }, select: { name: true } });
    for (let index = 0; index < notification.emails.length; index += 8) {
      await Promise.all(notification.emails.slice(index, index + 8).map(async (recipient) => {
        try {
          await this.email.sendAnnouncement(recipient, institution?.name ?? senderName, subject, body);
          await this.prisma.announcementRecipient.update({ where: { announcementId_email_channel: { announcementId: notification.id, email: recipient, channel: 'EMAIL' } }, data: { status: 'DELIVERED', deliveredAt: new Date(), failureReason: null } });
        } catch {
          await this.prisma.announcementRecipient.update({ where: { announcementId_email_channel: { announcementId: notification.id, email: recipient, channel: 'EMAIL' } }, data: { status: 'FAILED', failureReason: 'Email provider delivery failed.' } });
        }
      }));
    }
    const counts = await this.prisma.announcementRecipient.groupBy({ by: ['status'], where: { announcementId: notification.id, channel: 'EMAIL' }, _count: { _all: true } });
    const delivered = counts.find((item) => item.status === 'DELIVERED')?._count._all ?? 0;
    const failed = counts.find((item) => item.status === 'FAILED')?._count._all ?? 0;
    await this.prisma.announcement.update({ where: { id: notification.id }, data: { status: failed ? delivered ? 'PARTIAL' : 'FAILED' : 'SENT', sentAt: new Date() } });
  }

  private async actor(userId: string, action: 'view' | 'create' | 'approve' | 'export' = 'view'): Promise<Actor> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    const override = user.role === 'Institution Administrator' ? null : await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/attendance' } }, select: { view: true, create: true, approve: true, export: true } });
    const permission = override ?? defaultPermissions(user.role).find((item) => item.path === '/attendance');
    if (!permission?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to Attendance.`);
    return user;
  }

  private async student(actor: Actor) {
    if (actor.role !== 'Student') return null;
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' } } });
    if (!student) throw new NotFoundException('No student record is linked to this account. Contact your institution.');
    return student;
  }

  private async tutorProgrammes(actor: Actor): Promise<string[] | null> {
    if (actor.role !== 'Class Tutor') return null;
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const assignments = Array.isArray(data.tutorAssignments) ? data.tutorAssignments : [];
    const assignment = assignments.find((item) => item && typeof item === 'object' && (item as Record<string, unknown>).tutorUserId === actor.id) as Record<string, unknown> | undefined;
    return Array.isArray(assignment?.programmes) ? assignment.programmes.filter((item): item is string => typeof item === 'string') : [];
  }

  private async managerCanTouch(actor: Actor, offering: { programme: string; lecturer: string }, _createdById?: string) {
    if (['Institution Administrator', 'Registrar', 'Dean', 'HOD'].includes(actor.role)) return true;
    if (actor.role === 'Class Tutor') return (await this.tutorProgrammes(actor))?.includes(offering.programme) === true;
    if (actor.role === 'Lecturer') return offering.lecturer.trim().toLocaleLowerCase() === actor.name.trim().toLocaleLowerCase();
    return false;
  }

  private time(date: Date, time: string, timeZone: string) {
    const [year, month, day] = date.toISOString().slice(0, 10).split('-').map(Number) as [number, number, number];
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    const target = Date.UTC(year, month - 1, day, hour, minute);
    const offsetAt = (instant: number) => {
      const value = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' }).formatToParts(new Date(instant)).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
      const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(value);
      return match ? (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '+' ? 1 : -1) * 60_000 : 0;
    };
    let instant = target - offsetAt(target);
    instant = target - offsetAt(instant);
    return instant;
  }
  private distance(aLat: number, aLon: number, bLat: number, bLon: number) {
    const rad = (n: number) => n * Math.PI / 180;
    const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  private async closeExpired(institutionId: string) {
    const now = Date.now();
    const [institution, expired] = await Promise.all([
      this.prisma.institution.findUnique({ where: { id: institutionId }, select: { timezone: true } }),
      this.prisma.attendanceSession.findMany({ where: { institutionId, status: 'OPEN' }, include: { offering: true } }),
    ]);
    const timeZone = institution?.timezone ?? 'Africa/Lagos';
    for (const session of expired) {
      if (now < this.time(session.classDate, session.endTime, timeZone)) continue;
      await this.prisma.$transaction(async (tx) => {
        const registrationModes = session.studyMode === 'Hybrid' ? ['On-site', 'Virtual'] : [session.studyMode];
        const registrations = await tx.courseRegistration.findMany({ where: { institutionId, offeringId: session.offeringId, studyMode: { in: registrationModes }, status: 'APPROVED' }, select: { studentId: true } });
        const existing = await tx.attendanceMark.findMany({ where: { sessionId: session.id }, select: { studentId: true } });
        const marked = new Set(existing.map((item) => item.studentId));
        await tx.attendanceMark.createMany({ data: registrations.filter((item) => !marked.has(item.studentId)).map((item) => ({ institutionId, sessionId: session.id, studentId: item.studentId, status: 'ABSENT', markedBy: 'SYSTEM' })), skipDuplicates: true });
        await tx.attendanceSession.updateMany({ where: { id: session.id, status: 'OPEN' }, data: { status: 'CLOSED', closedAt: new Date() } });
      });
    }
  }

  private async scopedSessions(actor: Actor, studentId?: string) {
    const programmes = await this.tutorProgrammes(actor);
    const studentRegistrations = studentId ? await this.prisma.courseRegistration.findMany({ where: { institutionId: actor.institutionId, studentId, status: 'APPROVED' }, select: { offeringId: true, studyMode: true } }) : null;
    return this.prisma.attendanceSession.findMany({
      where: {
        institutionId: actor.institutionId,
        ...(actor.role === 'Student' ? { offeringId: { in: (studentRegistrations ?? []).map((row) => row.offeringId) } } : {}),
        ...(programmes ? { offering: { programme: { in: programmes } } } : {}),
        ...(actor.role === 'Lecturer' ? { offering: { lecturer: { equals: actor.name, mode: 'insensitive' } } } : {}),
      },
      include: { offering: true, marks: { ...(studentId ? { where: { studentId } } : {}), include: { student: { select: { id: true, studentNumber: true, name: true, programme: true, level: true } } }, orderBy: { student: { name: 'asc' } } } },
      orderBy: [{ classDate: 'desc' }, { startTime: 'desc' }],
    });
  }

  private counts(sessions: { status: string; marks: { status: string }[] }[]) {
    const closed = sessions.filter((item) => item.status.toUpperCase() === 'CLOSED');
    const all = sessions.flatMap((item) => item.marks);
    const present = all.filter((item) => item.status.toUpperCase() === 'PRESENT').length;
    const late = all.filter((item) => item.status.toUpperCase() === 'LATE').length;
    const absent = all.filter((item) => item.status.toUpperCase() === 'ABSENT').length;
    const attended = present + late;
    return { classes: sessions.length, closedClasses: closed.length, openRegisters: sessions.filter((item) => item.status.toUpperCase() === 'OPEN').length, entries: all.length, present, late, absent, attendanceRate: all.length ? Math.round(attended * 100 / all.length) : 0 };
  }

  private serialize(session: any, studentId?: string, eligibleStudents: any[] = []) {
    const markByStudent = new Map(session.marks.map((mark: any) => [mark.studentId, mark]));
    const roster = eligibleStudents.filter((student: any) => !studentId || student.id === studentId).map((student: any) => {
      const mark = markByStudent.get(student.id) as any;
      const markStatus = typeof mark?.status === 'string' ? mark.status.toUpperCase() : '';
      return { id: mark?.id ?? `pending-${student.id}`, studentId: student.studentNumber, studentRecordId: student.id, studentName: student.name, programme: student.programme, level: student.level, status: mark ? (({ PRESENT: 'Present', LATE: 'Late', ABSENT: 'Absent' } as Record<string, string>)[markStatus] ?? mark.status) : 'Not marked', markedBy: mark?.markedBy ?? '', markedAt: mark?.markedAt?.toISOString() ?? '', attendanceMethod: mark?.attendanceMethod ?? null, distanceMeters: mark?.distanceMeters ?? null, note: mark?.note ?? null };
    });
    const marks = roster;
    const mine = studentId ? marks.find((mark: any) => mark.studentRecordId === studentId && mark.status !== 'Not marked') ?? null : null;
    return { id: session.id, courseId: session.offeringId, courseCode: session.offering.code, courseTitle: session.offering.title, programme: session.offering.programme, level: session.offering.level, lecturer: session.offering.lecturer, academicSession: session.offering.academicSession, semester: session.offering.semester, date: session.classDate.toISOString().slice(0, 10), day: weekdays[session.classDate.getUTCDay()], startTime: session.startTime, endTime: session.endTime, location: session.location, studyMode: session.studyMode, emailNotifications: session.notifyByEmail ?? false, status: ({ SCHEDULED: 'Scheduled', OPEN: 'Open', CLOSED: 'Closed' } as Record<string, string>)[session.status] ?? session.status, geoFence: session.fenceLatitude === null ? null : { ...(studentId ? {} : { latitude: session.fenceLatitude, longitude: session.fenceLongitude }), radiusMeters: session.fenceRadius }, openedAt: session.openedAt?.toISOString() ?? null, closedAt: session.closedAt?.toISOString() ?? null, studentCount: studentId ? null : marks.length, present: marks.filter((item: any) => item.status.toUpperCase() === 'PRESENT').length, late: marks.filter((item: any) => item.status.toUpperCase() === 'LATE').length, absent: marks.filter((item: any) => item.status.toUpperCase() === 'ABSENT').length, myMark: mine, marks };
  }

  private reportRows(sessions: any[], studentId?: string) {
    const grouped = new Map<string, { title: string; programme: string; level: string; session: string; studentId: string; studentName: string; classes: number; attended: number; absent: number }>();
    for (const session of sessions.filter((item) => item.status === 'CLOSED')) for (const mark of session.marks) {
      if (studentId && mark.studentId !== studentId) continue;
      const key = `${session.offeringId}:${session.offering.academicSession}:${session.offering.semester}:${mark.studentId}`;
      const row = grouped.get(key) ?? { title: `${session.offering.code} · ${session.offering.title}`, programme: mark.student.programme, level: mark.student.level, session: session.offering.academicSession, studentId: mark.student.studentNumber, studentName: mark.student.name, classes: 0, attended: 0, absent: 0 };
      const status = mark.status.toUpperCase();
      row.classes++; if (status === 'PRESENT' || status === 'LATE') row.attended++; if (status === 'ABSENT') row.absent++;
      grouped.set(key, row);
    }
    const rows = [...grouped.values()];
    const studentTotals = new Map<string, { classes: number; attended: number; absent: number }>();
    for (const row of rows) { const total = studentTotals.get(row.studentId) ?? { classes: 0, attended: 0, absent: 0 }; total.classes += row.classes; total.attended += row.attended; total.absent += row.absent; studentTotals.set(row.studentId, total); }
    return rows.map((row) => { const total = studentTotals.get(row.studentId)!; return { ...row, rate: row.classes ? Math.round(row.attended * 100 / row.classes) : 0, flagged: row.absent >= 3 || total.absent >= 3 || (total.classes >= 4 && total.attended * 100 / total.classes < 75) }; });
  }

  async dashboard(userId: string) {
    const actor = await this.actor(userId, 'view');
    const student = await this.student(actor);
    await this.closeExpired(actor.institutionId);
    const sessions = await this.scopedSessions(actor, student?.id);
    const permitted = await this.actorPermissionFlags(actor);
    const sessionRows = await Promise.all(sessions.map(async (item) => {
      const registrationModes = item.studyMode === 'Hybrid' ? ['On-site', 'Virtual'] : [item.studyMode];
      const eligible = await this.prisma.courseRegistration.findMany({ where: { institutionId: actor.institutionId, offeringId: item.offeringId, studyMode: { in: registrationModes }, status: 'APPROVED' }, select: { student: { select: { id: true, studentNumber: true, name: true, programme: true, level: true } } } });
      return { ...this.serialize(item, student?.id, eligible.map((registration) => registration.student)), canManage: permitted.canManage && await this.managerCanTouch(actor, item.offering, item.createdById), canCheckIn: Boolean(student && eligible.some((registration) => registration.student.id === student.id)) };
    }));
    const offerings = actor.role === 'Student' ? [] : await this.prisma.courseOffering.findMany({ where: { institutionId: actor.institutionId, ...(actor.role === 'Class Tutor' ? { programme: { in: (await this.tutorProgrammes(actor)) ?? [] } } : {}), ...(actor.role === 'Lecturer' ? { lecturer: { equals: actor.name, mode: 'insensitive' } } : {}), isOpen: true }, orderBy: [{ programme: 'asc' }, { code: 'asc' }] });
    return { permissions: permitted, emailNotificationsAvailable: this.email.isConfigured(), summary: this.counts(sessions), programmes: [...new Set(sessions.map((item) => item.offering.programme))].sort(), sessions: sessionRows, reports: this.reportRows(sessions, student?.id), offerings: offerings.map((item) => ({ id: item.id, code: item.code, title: item.title, programme: item.programme, level: item.level, academicSession: item.academicSession, semester: item.semester, lecturer: item.lecturer, studyModes: [...new Set([...(item.studyModes as string[]), 'Hybrid'])] })), student: student ? { id: student.id, studentNumber: student.studentNumber, name: student.name, programme: student.programme, level: student.level } : null };
  }

  private async actorPermissionFlags(actor: Actor) {
    const permission = actor.role === 'Institution Administrator' ? null : await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/attendance' } }, select: { create: true, approve: true, export: true } });
    const defaults = defaultPermissions(actor.role).find((item) => item.path === '/attendance');
    const canCreate = actor.role === 'Institution Administrator' || (permission?.create ?? defaults?.create ?? false);
    return { canSchedule: canCreate, canManage: canCreate, canExport: permission?.export ?? defaults?.export ?? false, isStudent: actor.role === 'Student' };
  }

  async createSession(userId: string, input: SessionInput) {
    const actor = await this.actor(userId, 'create');
    if (typeof input.offeringId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.offeringId)) throw new BadRequestException('Choose a valid course offering.');
    const offering = await this.prisma.courseOffering.findFirst({ where: { id: input.offeringId, institutionId: actor.institutionId, isOpen: true } });
    if (!offering) throw new NotFoundException('Course offering not found or closed.');
    if (actor.role === 'Student') throw new ForbiddenException('Students cannot schedule classes.');
    if (actor.role === 'Class Tutor' && !(await this.tutorProgrammes(actor))?.includes(offering.programme)) throw new ForbiddenException('This course is outside your assigned programmes.');
    if (actor.role === 'Lecturer' && offering.lecturer.trim().toLocaleLowerCase() !== actor.name.trim().toLocaleLowerCase()) throw new ForbiddenException('You are not assigned to teach this course.');
    const date = typeof input.classDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.classDate) ? new Date(`${input.classDate}T00:00:00.000Z`) : null;
    const start = typeof input.startTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.startTime) ? input.startTime : '';
    const end = typeof input.endTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.endTime) ? input.endTime : '';
    const location = typeof input.location === 'string' ? input.location.trim() : '';
    const mode = typeof input.studyMode === 'string' ? input.studyMode : '';
    if (input.emailNotifications !== undefined && typeof input.emailNotifications !== 'boolean') throw new BadRequestException('Choose whether email notifications should be sent for this class.');
    const emailNotifications = input.emailNotifications === true;
    if (emailNotifications && !this.email.isConfigured()) throw new BadRequestException('Email delivery is not configured. Ask your system administrator to configure email before enabling class emails.');
    if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== input.classDate || !start || !end || end <= start || !location || location.length > 240) throw new BadRequestException('Enter a valid date, time range and class location.');
    const institution = await this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { timezone: true } });
    const timeZone = institution?.timezone ?? 'Africa/Lagos';
    if (this.time(date, end, timeZone) <= Date.now()) throw new BadRequestException('Class end time must be in the future.');
    if (mode !== 'Hybrid' && !(offering.studyModes as string[]).includes(mode)) throw new BadRequestException('Choose a delivery mode available for this course.');
    const fence = input.geofence && typeof input.geofence === 'object' ? input.geofence as Record<string, unknown> : null;
    let fenceData: { fenceLatitude?: number; fenceLongitude?: number; fenceRadius?: number } = {};
    if (fence) {
      const lat = Number(fence.latitude), lon = Number(fence.longitude), radius = Number(fence.radiusMeters);
      if (!['On-site', 'Hybrid'].includes(mode) || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180 || !Number.isInteger(radius) || radius < 20 || radius > 5000) throw new BadRequestException('Use valid on-site coordinates and a geofence radius from 20 to 5,000 metres.');
      fenceData = { fenceLatitude: lat, fenceLongitude: lon, fenceRadius: radius };
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const lockKey = `${actor.institutionId}:${offering.id}:${date.toISOString().slice(0, 10)}`;
      await tx.$queryRaw`WITH acquired AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))) SELECT 1 FROM acquired`;
      const overlap = await tx.attendanceSession.findFirst({ where: { institutionId: actor.institutionId, offeringId: offering.id, classDate: date, startTime: { lt: end }, endTime: { gt: start } } });
      if (overlap) throw new BadRequestException('This course already has an overlapping class session at that time.');
      const session = await tx.attendanceSession.create({ data: { institutionId: actor.institutionId, offeringId: offering.id, createdById: actor.id, classDate: date, startTime: start, endTime: end, location, studyMode: mode, notifyByEmail: emailNotifications, status: 'SCHEDULED', ...fenceData }, include: { offering: true, marks: { include: { student: { select: { id: true, studentNumber: true, name: true, programme: true, level: true } } } } } });
      return session;
    });
    try {
      const notification = await this.notifyClassStudents(this.prisma, { actor, offering, offeringId: offering.id, date, startTime: start, endTime: end, location, studyMode: mode, emailNotifications });
      if (notification) await this.deliverClassNotificationEmails(notification, actor.institutionId, actor.name, notification.subject, notification.body);
    } catch (error) { this.logger.error(`Class ${result.id} was scheduled, but its notifications could not be recorded.`, error instanceof Error ? error.stack : undefined); }
    return this.serialize(result);
  }

  async updateSession(userId: string, sessionId: string, input: SessionInput) {
    const actor = await this.actor(userId, 'create');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) throw new BadRequestException('Choose a valid attendance class.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid class schedule.');
    const current = await this.prisma.attendanceSession.findFirst({ where: { id: sessionId, institutionId: actor.institutionId }, include: { offering: true, institution: { select: { timezone: true } } } });
    if (!current) throw new NotFoundException('Attendance session not found.');
    if (!await this.managerCanTouch(actor, current.offering)) throw new ForbiddenException('You are not assigned to manage this class register.');
    if (current.status !== 'SCHEDULED') throw new BadRequestException('Only a scheduled class can be edited. Open or completed registers cannot be changed.');
    const dateValue = typeof input.classDate === 'string' ? input.classDate : '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateValue) ? new Date(`${dateValue}T00:00:00.000Z`) : null;
    const start = typeof input.startTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.startTime) ? input.startTime : '';
    const end = typeof input.endTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.endTime) ? input.endTime : '';
    const location = typeof input.location === 'string' ? input.location.trim() : '';
    const mode = typeof input.studyMode === 'string' ? input.studyMode : '';
    if (input.emailNotifications !== undefined && typeof input.emailNotifications !== 'boolean') throw new BadRequestException('Choose whether email notifications should be sent for this class.');
    const emailNotifications = input.emailNotifications === undefined ? current.notifyByEmail : input.emailNotifications;
    if (emailNotifications && !this.email.isConfigured()) throw new BadRequestException('Email delivery is not configured. Ask your system administrator to configure email before enabling class emails.');
    if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateValue || !start || !end || end <= start || !location || location.length > 240) throw new BadRequestException('Enter a valid date, time range and class location.');
    if (this.time(date, end, current.institution.timezone) <= Date.now()) throw new BadRequestException('Class end time must be in the future.');
    if (mode !== 'Hybrid' && !(current.offering.studyModes as string[]).includes(mode)) throw new BadRequestException('Choose a delivery mode available for this course.');
    const fence = input.geofence && typeof input.geofence === 'object' ? input.geofence as Record<string, unknown> : null;
    let fenceData: { fenceLatitude: number | null; fenceLongitude: number | null; fenceRadius: number | null } = { fenceLatitude: null, fenceLongitude: null, fenceRadius: null };
    if (fence) {
      const lat = Number(fence.latitude), lon = Number(fence.longitude), radius = Number(fence.radiusMeters);
      if (!['On-site', 'Hybrid'].includes(mode) || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180 || !Number.isInteger(radius) || radius < 20 || radius > 5000) throw new BadRequestException('Use valid on-site coordinates and a geofence radius from 20 to 5,000 metres.');
      fenceData = { fenceLatitude: lat, fenceLongitude: lon, fenceRadius: radius };
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const lockKey = `${actor.institutionId}:${current.offeringId}:${date.toISOString().slice(0, 10)}`;
      await tx.$queryRaw`WITH acquired AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))) SELECT 1 FROM acquired`;
      const overlap = await tx.attendanceSession.findFirst({ where: { institutionId: actor.institutionId, offeringId: current.offeringId, classDate: date, id: { not: current.id }, startTime: { lt: end }, endTime: { gt: start } }, select: { id: true } });
      if (overlap) throw new BadRequestException('This course already has an overlapping class session at that time.');
      const marks = await tx.attendanceMark.count({ where: { sessionId: current.id } });
      if (marks) throw new BadRequestException('This class already has attendance records and can no longer be edited.');
      const updated = await tx.attendanceSession.updateMany({ where: { id: current.id, institutionId: actor.institutionId, status: 'SCHEDULED', updatedAt: current.updatedAt }, data: { classDate: date, startTime: start, endTime: end, location, studyMode: mode, notifyByEmail: emailNotifications, ...fenceData } });
      if (updated.count !== 1) throw new ConflictException('This class changed while you were editing it. Refresh and try again.');
      const session = await tx.attendanceSession.findFirstOrThrow({
        where: { id: current.id },
        include: { offering: true, marks: { include: { student: { select: { id: true, studentNumber: true, name: true, programme: true, level: true } } } } },
      });
      return session;
    });
    try {
      const notification = await this.notifyClassStudents(this.prisma, { actor, offering: current.offering, offeringId: current.offeringId, date, startTime: start, endTime: end, location, studyMode: mode, emailNotifications });
      if (notification) await this.deliverClassNotificationEmails(notification, actor.institutionId, actor.name, notification.subject, notification.body);
    } catch (error) { this.logger.error(`Class ${result.id} was updated, but its notifications could not be recorded.`, error instanceof Error ? error.stack : undefined); }
    return this.serialize(result);
  }

  async updateSessionStatus(userId: string, sessionId: string, statusValue: unknown) {
    const actor = await this.actor(userId, 'create');
    const session = await this.prisma.attendanceSession.findFirst({ where: { id: sessionId, institutionId: actor.institutionId }, include: { offering: true, institution: { select: { timezone: true } } } });
    if (!session) throw new NotFoundException('Attendance session not found.');
    if (!await this.managerCanTouch(actor, session.offering)) throw new ForbiddenException('You are not assigned to manage this class register.');
    const normalizedStatus = typeof statusValue === 'string' ? statusValue.toLowerCase() : '';
    const status = normalizedStatus === 'open' ? 'OPEN' : normalizedStatus === 'close' || normalizedStatus === 'closed' ? 'CLOSED' : '';
    if (!status) throw new BadRequestException('Choose Open or Closed.');
    const now = Date.now();
    if (status === 'OPEN') {
      if (session.status !== 'SCHEDULED') throw new BadRequestException('Only a scheduled class can be opened.');
      if (now < this.time(session.classDate, session.startTime, session.institution.timezone) || now >= this.time(session.classDate, session.endTime, session.institution.timezone)) throw new BadRequestException('Attendance can only be opened during the scheduled class time.');
      const opened = await this.prisma.attendanceSession.updateMany({ where: { id: session.id, institutionId: actor.institutionId, status: 'SCHEDULED', updatedAt: session.updatedAt }, data: { status, openedAt: new Date(), closedAt: null } });
      if (opened.count !== 1) throw new ConflictException('This class schedule changed while opening the register. Refresh and try again.');
    } else {
      if (session.status !== 'OPEN') throw new BadRequestException('Only an open register can be closed.');
      await this.prisma.$transaction(async (tx) => {
        const registrationModes = session.studyMode === 'Hybrid' ? ['On-site', 'Virtual'] : [session.studyMode];
        const registrations = await tx.courseRegistration.findMany({ where: { institutionId: actor.institutionId, offeringId: session.offeringId, studyMode: { in: registrationModes }, status: 'APPROVED' }, select: { studentId: true } });
        const marks = await tx.attendanceMark.findMany({ where: { sessionId: session.id }, select: { studentId: true } });
        const marked = new Set(marks.map((item) => item.studentId));
        await tx.attendanceMark.createMany({ data: registrations.filter((item) => !marked.has(item.studentId)).map((item) => ({ institutionId: actor.institutionId, sessionId: session.id, studentId: item.studentId, status: 'ABSENT', markedBy: 'SYSTEM' })), skipDuplicates: true });
        await tx.attendanceSession.update({ where: { id: session.id }, data: { status: 'CLOSED', closedAt: new Date() } });
      });
    }
    return { ok: true };
  }

  async checkIn(userId: string, sessionId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    const student = await this.student(actor);
    if (!student) throw new ForbiddenException('Only students can use self check-in.');
    const session = await this.prisma.attendanceSession.findFirst({ where: { id: sessionId, institutionId: actor.institutionId }, include: { offering: true, institution: { select: { timezone: true } } } });
    if (!session || session.status !== 'OPEN') throw new BadRequestException('This class attendance register is not open.');
    const now = Date.now();
    if (now < this.time(session.classDate, session.startTime, session.institution.timezone) || now >= this.time(session.classDate, session.endTime, session.institution.timezone)) throw new BadRequestException('Self check-in is available only during class time.');
    if (session.studyMode === 'Hybrid' && input.attendanceMethod !== 'On-site' && input.attendanceMethod !== 'Virtual') throw new BadRequestException('Choose whether you are attending this hybrid class online or on-site.');
    const attendanceMethod = session.studyMode === 'Hybrid' ? input.attendanceMethod as 'On-site' | 'Virtual' : session.studyMode as 'On-site' | 'Virtual';
    const registrationModes = session.studyMode === 'Hybrid' ? ['On-site', 'Virtual'] : [session.studyMode];
    const registration = await this.prisma.courseRegistration.findFirst({ where: { institutionId: actor.institutionId, studentId: student.id, offeringId: session.offeringId, status: 'APPROVED', studyMode: { in: registrationModes } } });
    if (!registration) {
      const otherMode = await this.prisma.courseRegistration.findFirst({ where: { institutionId: actor.institutionId, studentId: student.id, offeringId: session.offeringId, status: 'APPROVED' }, select: { studyMode: true } });
      if (otherMode && session.studyMode !== 'Hybrid') throw new ForbiddenException(`Your approved registration is for ${otherMode.studyMode}, but this class is ${session.studyMode}. Review Course registration or contact your registrar.`);
      throw new ForbiddenException('You need an approved registration for this course. Review Course registration or contact your registrar.');
    }
    let coordinates: { latitude: number; longitude: number; accuracy: number; distance: number } | null = null;
    if (attendanceMethod === 'On-site' && session.fenceLatitude !== null) {
      const lat = Number(input.latitude), lon = Number(input.longitude), accuracy = Number(input.accuracy);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180 || !Number.isFinite(accuracy) || accuracy <= 0 || accuracy > Math.min(250, (session.fenceRadius ?? 100) * 1.5)) throw new BadRequestException('Could not verify your location accurately. Turn on precise location and try again.');
      const distance = this.distance(lat, lon, session.fenceLatitude, session.fenceLongitude!);
      if (distance > (session.fenceRadius ?? 0)) throw new ForbiddenException(`You are outside this class geofence (${Math.round(distance)} m away; allowed ${(session.fenceRadius ?? 0)} m).`);
      coordinates = { latitude: lat, longitude: lon, accuracy, distance };
    }
    const markedAt = new Date();
    const lateAt = this.time(session.classDate, session.startTime, session.institution.timezone) + 10 * 60_000;
    const status = markedAt.getTime() > lateAt ? 'LATE' : 'PRESENT';
    await this.prisma.attendanceMark.upsert({ where: { sessionId_studentId: { sessionId: session.id, studentId: student.id } }, create: { institutionId: actor.institutionId, sessionId: session.id, studentId: student.id, status, attendanceMethod, markedBy: 'STUDENT', markedById: actor.id, markedAt, ...(coordinates ? { latitude: coordinates.latitude, longitude: coordinates.longitude, accuracy: coordinates.accuracy, distanceMeters: coordinates.distance } : {}) }, update: { status, attendanceMethod, markedBy: 'STUDENT', markedById: actor.id, markedAt, ...(coordinates ? { latitude: coordinates.latitude, longitude: coordinates.longitude, accuracy: coordinates.accuracy, distanceMeters: coordinates.distance } : {}) } });
    return { status: status === 'LATE' ? 'Late' : 'Present', attendanceMethod, markedAt: markedAt.toISOString(), distanceMeters: coordinates ? Math.round(coordinates.distance) : null };
  }

  async markStudent(userId: string, sessionId: string, studentRecordId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const session = await this.prisma.attendanceSession.findFirst({ where: { id: sessionId, institutionId: actor.institutionId }, include: { offering: true } });
    if (!session || session.status !== 'OPEN') throw new BadRequestException('Open the class register before marking students.');
    if (!await this.managerCanTouch(actor, session.offering)) throw new ForbiddenException('You are not assigned to manage this class register.');
    const rawStatus = input.status;
    const status = rawStatus === 'Present' ? 'PRESENT' : rawStatus === 'Late' ? 'LATE' : rawStatus === 'Absent' ? 'ABSENT' : '';
    if (!status) throw new BadRequestException('Choose Present, Late or Absent.');
    const [student, registration] = await Promise.all([
      this.prisma.student.findFirst({ where: { id: studentRecordId, institutionId: actor.institutionId } }),
      this.prisma.courseRegistration.findFirst({ where: { institutionId: actor.institutionId, studentId: studentRecordId, offeringId: session.offeringId, studyMode: { in: session.studyMode === 'Hybrid' ? ['On-site', 'Virtual'] : [session.studyMode] }, status: 'APPROVED' } }),
    ]);
    if (!student || !registration) throw new NotFoundException('Student is not approved for this class.');
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
    await this.prisma.attendanceMark.upsert({ where: { sessionId_studentId: { sessionId: session.id, studentId: studentRecordId } }, create: { institutionId: actor.institutionId, sessionId: session.id, studentId: studentRecordId, status, markedBy: 'STAFF', markedById: actor.id, ...(note ? { note } : {}) }, update: { status, markedBy: 'STAFF', markedById: actor.id, markedAt: new Date(), ...(note ? { note } : {}) } });
    return { ok: true };
  }

  async studentSummary(userId: string, studentRecordId: string) {
    const actor = await this.actor(userId, 'view');
    await this.closeExpired(actor.institutionId);
    const ownStudent = await this.student(actor);
    if (ownStudent && studentRecordId !== ownStudent.studentNumber) throw new ForbiddenException('Students can only view their own attendance.');
    const student = ownStudent ?? await this.prisma.student.findFirst({ where: { studentNumber: studentRecordId, institutionId: actor.institutionId } });
    if (!student) throw new NotFoundException('Student record not found.');
    const targetId = student.id;
    const scoped = ownStudent ? null : await this.scopedSessions(actor); const allowedSessionIds = scoped ? scoped.filter((item) => item.status === 'CLOSED').map((item) => item.id) : undefined;
    const marks = await this.prisma.attendanceMark.findMany({ where: { institutionId: actor.institutionId, studentId: targetId, ...(allowedSessionIds ? { sessionId: { in: allowedSessionIds } } : {}), session: { status: 'CLOSED' } }, include: { session: { include: { offering: true } } }, orderBy: { markedAt: 'desc' } });
    const grouped = new Map<string, { courseCode: string; courseTitle: string; programme: string; academicSession: string; classes: number; present: number; late: number; absent: number }>();
    for (const mark of marks) { const offer = mark.session.offering; const status = mark.status.toUpperCase(); const key = `${offer.id}:${offer.academicSession}:${offer.semester}`; const row = grouped.get(key) ?? { courseCode: offer.code, courseTitle: offer.title, programme: offer.programme, academicSession: offer.academicSession, classes: 0, present: 0, late: 0, absent: 0 }; row.classes++; if (status === 'PRESENT') row.present++; else if (status === 'LATE') row.late++; else row.absent++; grouped.set(key, row); }
    const courses = [...grouped.values()].map((item) => ({ ...item, attended: item.present + item.late, percentage: item.classes ? Math.round((item.present + item.late) * 100 / item.classes) : 0 }));
    const totals = courses.reduce((sum, item) => ({ classes: sum.classes + item.classes, present: sum.present + item.present, late: sum.late + item.late, absent: sum.absent + item.absent }), { classes: 0, present: 0, late: 0, absent: 0 });
    const attended = totals.present + totals.late;
    return { student: { id: student.id, studentNumber: student.studentNumber, name: student.name }, totals: { ...totals, attended, percentage: totals.classes ? Math.round(attended * 100 / totals.classes) : 0, flagged: totals.absent >= 3 || (totals.classes >= 4 && attended * 100 / totals.classes < 75) }, courses, recent: marks.slice(0, 20).map((mark) => ({ course: `${mark.session.offering.code} · ${mark.session.offering.title}`, date: mark.session.classDate.toISOString().slice(0, 10), status: ({ PRESENT: 'Present', LATE: 'Late', ABSENT: 'Absent' } as Record<string, string>)[mark.status] ?? mark.status, markedAt: mark.markedAt.toISOString(), location: mark.session.location })) };
  }
}
