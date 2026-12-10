import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const staffRoles = ['Lecturer', 'Class Tutor', 'Course Adviser', 'HOD', 'Dean'];
const modes = ['In person', 'Online'];
type Actor = { id: string; institutionId: string; email: string; name: string; role: string; active: boolean };

@Injectable()
export class OfficeHoursService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string): Promise<Actor> {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, role: true, active: true } });
    if (!actor?.active) throw new UnauthorizedException();
    return actor;
  }

  private async permission(actor: Actor, action: 'view' | 'create') {
    if (actor.role === 'Institution Administrator') return true;
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/office-hours' } }, select: { view: true, create: true } });
    const effective = override ?? defaultPermissions(actor.role).find((item) => item.path === '/office-hours');
    return Boolean(effective?.[action]);
  }

  private async timezone(institutionId: string) {
    return (await this.prisma.institution.findUnique({ where: { id: institutionId }, select: { timezone: true } }))?.timezone ?? 'Africa/Lagos';
  }

  private today(timezone: string) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${value('year')}-${value('month')}-${value('day')}`;
  }

  private dateOnly(value: Date) { return value.toISOString().slice(0, 10); }
  private validDate(value: unknown): value is string { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()) && this.dateOnly(new Date(`${value}T00:00:00.000Z`)) === value; }
  private validTime(value: unknown): value is string { return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value); }

  private serialize(slot: { id: string; staffUserId: string; course: string; date: Date; startTime: string; endTime: string; location: string; mode: string; meetingLink: string | null; status: string; updatedAt: Date; staff: { name: string; role: string }; bookings: { id: string; studentId: string; status: string; note: string; bookedAt: Date; student: { studentNumber: string; name: string } }[] }, viewerId: string) {
    const booking = slot.bookings.find((item) => item.status === 'CONFIRMED');
    return {
      id: slot.id, staffId: slot.staffUserId, staffName: slot.staff.name, staffRole: slot.staff.role,
      course: slot.course, date: this.dateOnly(slot.date), startTime: slot.startTime, endTime: slot.endTime,
      location: slot.location, mode: slot.mode, meetingLink: slot.meetingLink,
      status: slot.status === 'CANCELLED' ? 'Cancelled' : booking ? 'Booked' : 'Available',
      updatedAt: slot.updatedAt.toISOString(),
      ...(booking ? { booking: { studentId: booking.student.studentNumber, studentName: booking.student.name, note: booking.note, bookedAt: booking.bookedAt.toISOString(), isMine: booking.studentId === viewerId } } : {}),
    };
  }

  async staff(userId: string) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to office hours.');
    return this.prisma.user.findMany({ where: { institutionId: actor.institutionId, active: true, role: { in: staffRoles } }, select: { id: true, name: true, role: true }, orderBy: [{ name: 'asc' }] });
  }

  async dashboard(userId: string, query: { page?: string; pageSize?: string; search?: string; status?: string; staffId?: string }) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to office hours.');
    const canBook = actor.role === 'Student' && await this.permission(actor, 'create');
    const canManage = actor.role !== 'Student' && await this.permission(actor, 'create');
    const timezone = await this.timezone(actor.institutionId);
    const today = this.today(timezone);
    const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
    const student = actor.role === 'Student' ? await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' }, status: { notIn: ['WITHDRAWN', 'GRADUATED', 'INACTIVE'] } }, select: { id: true } }) : null;
    if (actor.role === 'Student' && !student) throw new ForbiddenException('No active student record is linked to this account.');
    const where: Prisma.OfficeHourSlotWhereInput = actor.role === 'Student'
      ? { institutionId: actor.institutionId, OR: [{ status: 'OPEN', OR: [{ date: { gt: new Date(`${today}T00:00:00.000Z`) } }, { date: new Date(`${today}T00:00:00.000Z`), startTime: { gt: localTime } }] }, { bookings: { some: { studentId: student!.id, status: 'CONFIRMED' } } }] }
      : actor.role === 'Institution Administrator'
        ? { institutionId: actor.institutionId }
        : { institutionId: actor.institutionId, staffUserId: actor.id };
    const page = Math.max(1, Number.parseInt(query.page ?? '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize ?? '15', 10) || 15));
    const search = (query.search ?? '').trim().slice(0, 100);
    const statusMap: Record<string, Prisma.OfficeHourSlotWhereInput> = {
      Available: { status: 'OPEN', bookings: { none: { status: 'CONFIRMED' } } },
      Booked: { bookings: { some: { status: 'CONFIRMED' } } },
      Cancelled: { status: 'CANCELLED' },
    };
    if (query.status && query.status !== 'All statuses' && !statusMap[query.status]) throw new BadRequestException('Choose a valid office hour status.');
    const filters: Prisma.OfficeHourSlotWhereInput[] = [where];
    if (query.status && query.status !== 'All statuses') filters.push(statusMap[query.status]!);
    if (query.staffId && query.staffId !== 'All staff') filters.push({ staffUserId: query.staffId });
    if (search) filters.push({ OR: [
      { course: { contains: search, mode: 'insensitive' } },
      { location: { contains: search, mode: 'insensitive' } },
      { staff: { name: { contains: search, mode: 'insensitive' } } },
      { staff: { role: { contains: search, mode: 'insensitive' } } },
      { bookings: { some: { status: 'CONFIRMED', student: { name: { contains: search, mode: 'insensitive' } } } } },
    ] });
    const filteredWhere: Prisma.OfficeHourSlotWhereInput = { AND: filters };
    const availableWhere: Prisma.OfficeHourSlotWhereInput = { AND: [where, { status: 'OPEN', bookings: { none: { status: 'CONFIRMED' } } }] };
    const bookedWhere: Prisma.OfficeHourSlotWhereInput = { AND: [where, { bookings: { some: { status: 'CONFIRMED', ...(student ? { studentId: student.id } : {}) } } }] };
    const [slots, total, staff, open, bookings] = await Promise.all([
      this.prisma.officeHourSlot.findMany({ where: filteredWhere, include: { staff: { select: { name: true, role: true } }, bookings: { where: actor.role === 'Student' ? { studentId: student!.id, status: 'CONFIRMED' } : { status: 'CONFIRMED' }, include: { student: { select: { studentNumber: true, name: true } } } } }, orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.officeHourSlot.count({ where: filteredWhere }),
      this.prisma.user.findMany({ where: { institutionId: actor.institutionId, active: true, role: { in: staffRoles } }, select: { id: true, name: true, role: true }, orderBy: [{ name: 'asc' }] }),
      this.prisma.officeHourSlot.count({ where: availableWhere }),
      this.prisma.officeHourSlot.count({ where: bookedWhere }),
    ]);
    const records = slots.map((slot) => this.serialize(slot, student?.id ?? actor.id));
    return { staff, slots: records, total, page, pageSize, totalPages: Math.ceil(total / pageSize), permissions: { canManage: Boolean(canManage), canBook: Boolean(canBook), canAssignStaff: actor.role === 'Institution Administrator', currentStaffId: actor.id, isStudent: actor.role === 'Student' }, summary: { staff: staff.length, open, bookings } };
  }

  private async validateInput(actor: Actor, input: Record<string, unknown>, existingId?: string) {
    const staffId = actor.role === 'Institution Administrator' ? (typeof input.staffId === 'string' ? input.staffId : '') : actor.id;
    const staff = await this.prisma.user.findFirst({ where: { id: staffId, institutionId: actor.institutionId, active: true, role: { in: staffRoles } }, select: { id: true } });
    if (!staff) throw new BadRequestException('Choose an active staff member from the directory.');
    const course = typeof input.course === 'string' ? input.course.trim() : '';
    const location = typeof input.location === 'string' ? input.location.trim() : '';
    const mode = typeof input.mode === 'string' ? input.mode : 'In person';
    const meetingLink = typeof input.meetingLink === 'string' ? input.meetingLink.trim() : '';
    if (course.length > 160 || location.length > 160 || !modes.includes(mode)) throw new BadRequestException('Provide valid course, location and meeting details.');
    if (mode === 'In person' && location.length < 2) throw new BadRequestException('Enter the office or meeting location.');
    if (mode === 'Online' && (!/^https:\/\//i.test(meetingLink) || meetingLink.length > 500)) throw new BadRequestException('Enter a valid secure meeting link.');
    if (!this.validDate(input.date) || !this.validTime(input.startTime) || !this.validTime(input.endTime) || input.startTime >= input.endTime) throw new BadRequestException('Choose a valid future date and time range.');
    const timezone = await this.timezone(actor.institutionId);
    const today = this.today(timezone);
    if (input.date < today || (input.date === today && input.startTime <= new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()))) throw new BadRequestException('Office hour slots must start in the future.');
    const date = new Date(`${input.date}T00:00:00.000Z`);
    const conflict = await this.prisma.officeHourSlot.findFirst({ where: { institutionId: actor.institutionId, staffUserId: staffId, date, status: 'OPEN', ...(existingId ? { id: { not: existingId } } : {}), startTime: { lt: input.endTime }, endTime: { gt: input.startTime } }, select: { id: true } });
    if (conflict) throw new ConflictException('This staff member already has an overlapping office hour slot.');
    return { staffUserId: staffId, course, date, startTime: input.startTime, endTime: input.endTime, location: mode === 'In person' ? location : '', mode, meetingLink: mode === 'Online' ? meetingLink || null : null };
  }

  async create(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role === 'Student' || !await this.permission(actor, 'create')) throw new ForbiddenException('Your role cannot publish office hour slots.');
    const data = await this.validateInput(actor, input);
    const slot = await this.prisma.officeHourSlot.create({ data: { institutionId: actor.institutionId, ...data }, include: { staff: { select: { name: true, role: true } }, bookings: { include: { student: { select: { studentNumber: true, name: true } } } } } });
    return this.serialize(slot, actor.id);
  }

  private async ownedSlot(actor: Actor, id: string) {
    const slot = await this.prisma.officeHourSlot.findFirst({ where: { id, institutionId: actor.institutionId, ...(actor.role === 'Institution Administrator' ? {} : { staffUserId: actor.id }) }, include: { bookings: { where: { status: 'CONFIRMED' } } } });
    if (!slot) throw new NotFoundException('Office hour slot not found.');
    return slot;
  }

  async update(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role === 'Student' || !await this.permission(actor, 'create')) throw new ForbiddenException('Your role cannot update office hour slots.');
    const current = await this.ownedSlot(actor, id);
    if (current.bookings.length) throw new ConflictException('A booked slot cannot be edited. Cancel the booking first.');
    if (input.status === 'Cancelled') {
      const cancelled = await this.prisma.officeHourSlot.update({ where: { id }, data: { status: 'CANCELLED' }, include: { staff: { select: { name: true, role: true } }, bookings: { include: { student: { select: { studentNumber: true, name: true } } } } } });
      return this.serialize(cancelled, actor.id);
    }
    if (input.status !== undefined && input.status !== 'Available') throw new BadRequestException('Choose Available or Cancelled.');
    const data = await this.validateInput(actor, input, id);
    const slot = await this.prisma.officeHourSlot.update({ where: { id }, data: { ...data, status: 'OPEN' }, include: { staff: { select: { name: true, role: true } }, bookings: { include: { student: { select: { studentNumber: true, name: true } } } } } });
    return this.serialize(slot, actor.id);
  }

  async remove(userId: string, id: string) {
    const actor = await this.actor(userId);
    if (actor.role === 'Student' || !await this.permission(actor, 'create')) throw new ForbiddenException('Your role cannot delete office hour slots.');
    const current = await this.ownedSlot(actor, id);
    if (current.bookings.length) throw new ConflictException('A booked slot cannot be deleted. Cancel its booking first.');
    await this.prisma.officeHourSlot.delete({ where: { id } });
    return { success: true };
  }

  async book(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role !== 'Student' || !await this.permission(actor, 'create')) throw new ForbiddenException('Only students can book an office hour slot.');
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' }, status: { notIn: ['WITHDRAWN', 'GRADUATED', 'INACTIVE'] } }, select: { id: true } });
    if (!student) throw new ForbiddenException('No active student record is linked to this account.');
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (note.length > 1000) throw new BadRequestException('Booking note must be 1,000 characters or fewer.');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const timezone = await this.timezone(actor.institutionId);
        const today = this.today(timezone);
        const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
        const slot = await tx.officeHourSlot.findFirst({ where: { id, institutionId: actor.institutionId, status: 'OPEN', date: { gte: new Date(`${today}T00:00:00.000Z`) }, ...(today ? { OR: [{ date: { gt: new Date(`${today}T00:00:00.000Z`) } }, { date: new Date(`${today}T00:00:00.000Z`), startTime: { gt: localTime } }] } : {}) }, select: { id: true, date: true, startTime: true, endTime: true } });
        if (!slot) throw new ConflictException('This office hour slot is no longer available.');
        const existing = await tx.officeHourBooking.findFirst({ where: { slotId: id, status: 'CONFIRMED' }, select: { id: true } });
        if (existing) throw new ConflictException('This office hour slot has already been booked.');
        const overlapping = await tx.officeHourBooking.findFirst({ where: { institutionId: actor.institutionId, studentId: student.id, status: 'CONFIRMED', slot: { date: slot.date, startTime: { lt: slot.endTime }, endTime: { gt: slot.startTime } } }, select: { id: true } });
        if (overlapping) throw new ConflictException('You already have an appointment during this time.');
        return tx.officeHourBooking.create({ data: { institutionId: actor.institutionId, slotId: id, studentId: student.id, note }, select: { id: true, status: true, bookedAt: true } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) throw new ConflictException('This slot changed while you were booking. Refresh the page and choose another slot.');
      throw error;
    }
  }

  async cancelBooking(userId: string, id: string) {
    const actor = await this.actor(userId);
    if (actor.role !== 'Student' || !await this.permission(actor, 'create')) throw new ForbiddenException('Only a student with office hour booking access can cancel an appointment.');
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' } }, select: { id: true } });
    if (!student) throw new ForbiddenException('No student record is linked to this account.');
    const result = await this.prisma.officeHourBooking.updateMany({ where: { slotId: id, institutionId: actor.institutionId, studentId: student.id, status: 'CONFIRMED', slot: { date: { gte: new Date(`${this.today(await this.timezone(actor.institutionId))}T00:00:00.000Z`) } }, }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
    if (!result.count) throw new NotFoundException('Active appointment not found.');
    return { success: true };
  }
}
