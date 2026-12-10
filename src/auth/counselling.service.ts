import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

type Actor = { id: string; institutionId: string; email: string; name: string; role: string; active: boolean };
const defaults = [
  { name: 'Academic support', counsellor: 'Student Support Office', description: 'Study concerns, academic stress or adjustment.' },
  { name: 'Personal wellbeing', counsellor: 'Student Wellbeing Counsellor', description: 'Personal support and wellbeing conversations.' },
  { name: 'Career guidance', counsellor: 'Career Guidance Adviser', description: 'Career planning, transitions and professional goals.' },
];
const statuses = ['REQUESTED', 'ASSIGNED', 'CONFIRMED', 'COMPLETED', 'DECLINED', 'CANCELLED'] as const;

@Injectable()
export class CounsellingService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string): Promise<Actor> {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, role: true, active: true } });
    if (!actor?.active) throw new UnauthorizedException();
    return actor;
  }

  private async permission(actor: Actor, action: 'view' | 'create' | 'approve') {
    if (actor.role === 'Institution Administrator') return true;
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/counselling' } }, select: { view: true, create: true, approve: true } });
    return (override ?? defaultPermissions(actor.role).find((item) => item.path === '/counselling'))?.[action] ?? false;
  }

  private async seedCategories(institutionId: string) {
    await this.prisma.counsellingCategory.createMany({ data: defaults.map((category) => ({ institutionId, ...category, nameKey: category.name.toLocaleLowerCase('en') })), skipDuplicates: true });
  }

  private async student(actor: Actor) {
    if (actor.role !== 'Student') throw new ForbiddenException('Only a student can request a counselling session.');
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, email: { equals: actor.email, mode: 'insensitive' }, status: { notIn: ['WITHDRAWN', 'GRADUATED', 'INACTIVE'] } }, select: { id: true, studentNumber: true, name: true } });
    if (!student) throw new ForbiddenException('No active student record is linked to this account. Contact your institution administrator.');
    return student;
  }

  private serialize(record: { id: string; preferredDate: Date; preferredTime: string; details: string; submittedAt: Date; assignedTo: string; status: string; adminNote: string | null; reviewedAt: Date | null; lastActionByName: string | null; category: { id: string; name: string }; student: { studentNumber: string; name: string } }) {
    return { id: record.id, categoryId: record.category.id, categoryName: record.category.name, preferredDate: record.preferredDate.toISOString().slice(0, 10), preferredTime: record.preferredTime, details: record.details, submittedAt: record.submittedAt.toISOString(), assignedTo: record.assignedTo, status: record.status[0] + record.status.slice(1).toLowerCase(), ...(record.adminNote ? { adminNote: record.adminNote } : {}), ...(record.reviewedAt ? { reviewedAt: record.reviewedAt.toISOString() } : {}), ...(record.lastActionByName ? { lastActionBy: record.lastActionByName } : {}), studentId: record.student.studentNumber, studentName: record.student.name };
  }

  async list(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to counselling.');
    const isStudent = actor.role === 'Student';
    const canManage = !isStudent && await this.permission(actor, 'approve');
    if (!isStudent && !canManage) throw new ForbiddenException('Only authorised counselling staff can view confidential student requests.');
    await this.seedCategories(actor.institutionId);
    const page = Number(typeof query.page === 'string' ? query.page : 1);
    if (!Number.isInteger(page) || page < 1 || page > 100_000) throw new BadRequestException('Page must be a positive whole number.');
    const pageSize = 30;
    const student = isStudent ? await this.student(actor) : null;
    const where = { institutionId: actor.institutionId, ...(student ? { studentId: student.id } : {}) };
    const [categories, rows, total, awaiting] = await Promise.all([
      this.prisma.counsellingCategory.findMany({ where: { institutionId: actor.institutionId, ...(canManage ? {} : { active: true }) }, orderBy: [{ active: 'desc' }, { name: 'asc' }] }),
      this.prisma.counsellingRequest.findMany({ where, include: { category: { select: { id: true, name: true } }, student: { select: { studentNumber: true, name: true } } }, orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.counsellingRequest.count({ where }),
      this.prisma.counsellingRequest.count({ where: { ...where, status: { in: ['REQUESTED', 'ASSIGNED'] } } }),
    ]);
    return { categories: categories.map(({ id, name, counsellor, description, active }) => ({ id, name, counsellor, description, active })), requests: rows.map((row) => this.serialize(row)), total, page, pageSize, totalPages: Math.ceil(total / pageSize), summary: { total, awaiting }, permissions: { canManage, canRequest: isStudent && await this.permission(actor, 'create') }, student: student ? { id: student.studentNumber, name: student.name } : null };
  }

  async createCategory(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role === 'Student' || !await this.permission(actor, 'approve')) throw new ForbiddenException('Your role does not have permission to manage counselling options.');
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const counsellor = typeof input?.counsellor === 'string' ? input.counsellor.trim() : '';
    const description = typeof input?.description === 'string' ? input.description.trim() : '';
    if (name.length < 3 || name.length > 120 || counsellor.length < 3 || counsellor.length > 120 || description.length > 1000) throw new BadRequestException('Enter a service name and counsellor (3–120 characters); guidance must be 1,000 characters or fewer.');
    const nameKey = name.toLocaleLowerCase('en');
    const duplicate = await this.prisma.counsellingCategory.findFirst({ where: { institutionId: actor.institutionId, nameKey }, select: { id: true } });
    if (duplicate) throw new ConflictException('A counselling option with that name already exists.');
    try { return await this.prisma.counsellingCategory.create({ data: { institutionId: actor.institutionId, name, nameKey, counsellor, description } }); }
    catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('A counselling option with that name already exists.'); throw error; }
  }

  async updateCategory(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role === 'Student' || !await this.permission(actor, 'approve')) throw new ForbiddenException('Your role does not have permission to manage counselling options.');
    if (typeof input?.active !== 'boolean') throw new BadRequestException('Choose whether this option is active.');
    const updated = await this.prisma.counsellingCategory.updateMany({ where: { id, institutionId: actor.institutionId }, data: { active: input.active } });
    if (!updated.count) throw new NotFoundException('Counselling option not found.');
    return this.prisma.counsellingCategory.findFirst({ where: { id, institutionId: actor.institutionId } });
  }

  private async isFuture(institutionId: string, date: string, time: string) {
    const institution = await this.prisma.institution.findUnique({ where: { id: institutionId }, select: { timezone: true } });
    const zone = institution?.timezone ?? 'Africa/Lagos';
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const localDate = `${parts.find((part) => part.type === 'year')?.value}-${parts.find((part) => part.type === 'month')?.value}-${parts.find((part) => part.type === 'day')?.value}`;
    if (date > localDate) return true;
    if (date < localDate) return false;
    const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
    return time > localTime;
  }

  async createRequest(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'create')) throw new ForbiddenException('Your role does not have permission to request counselling.');
    const student = await this.student(actor);
    const categoryId = typeof input?.categoryId === 'string' ? input.categoryId : '';
    const preferredDate = typeof input?.preferredDate === 'string' ? input.preferredDate : '';
    const preferredTime = typeof input?.preferredTime === 'string' ? input.preferredTime : '';
    const details = typeof input?.details === 'string' ? input.details.trim() : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(categoryId)) throw new BadRequestException('Choose a counselling option.');
    const parsedDate = new Date(`${preferredDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(preferredDate) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== preferredDate || !/^([01]\d|2[0-3]):[0-5]\d$/.test(preferredTime)) throw new BadRequestException('Enter a valid preferred date and time.');
    if (details.length > 4000) throw new BadRequestException('Your message must be 4,000 characters or fewer.');
    if (!await this.isFuture(actor.institutionId, preferredDate, preferredTime)) throw new BadRequestException('Choose a future date and time.');
    const category = await this.prisma.counsellingCategory.findFirst({ where: { id: categoryId, institutionId: actor.institutionId, active: true }, select: { id: true, counsellor: true } });
    if (!category) throw new BadRequestException('That counselling option is no longer available. Refresh and choose another option.');
    const record = await this.prisma.counsellingRequest.create({ data: { institutionId: actor.institutionId, studentId: student.id, categoryId, preferredDate: new Date(`${preferredDate}T00:00:00.000Z`), preferredTime, details, assignedTo: category.counsellor }, include: { category: { select: { id: true, name: true } }, student: { select: { studentNumber: true, name: true } } } });
    return this.serialize(record);
  }

  async updateRequest(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (actor.role === 'Student' || !await this.permission(actor, 'approve')) throw new ForbiddenException('Your role does not have permission to manage counselling requests.');
    const status = typeof input?.status === 'string' ? input.status.toUpperCase() : '';
    const assignedTo = typeof input?.assignedTo === 'string' ? input.assignedTo.trim() : undefined;
    const adminNote = typeof input?.adminNote === 'string' ? input.adminNote.trim() : undefined;
    if (status && !statuses.includes(status as typeof statuses[number])) throw new BadRequestException('Choose a valid counselling request status.');
    if (assignedTo !== undefined && (assignedTo.length < 3 || assignedTo.length > 120)) throw new BadRequestException('Enter a valid counselling contact.');
    if (adminNote !== undefined && adminNote.length > 1000) throw new BadRequestException('Staff note must be 1,000 characters or fewer.');
    if (!status && assignedTo === undefined && adminNote === undefined) throw new BadRequestException('Provide a status, counsellor assignment or staff note to update.');
    if (status === 'DECLINED' && (!adminNote || adminNote.length < 5)) throw new BadRequestException('Add a short explanation when declining a request.');
    const existing = await this.prisma.counsellingRequest.findFirst({ where: { id, institutionId: actor.institutionId }, select: { status: true, updatedAt: true } });
    if (!existing) throw new NotFoundException('Counselling request not found.');
    const allowed: Record<string, string[]> = { REQUESTED: ['ASSIGNED', 'CONFIRMED', 'DECLINED'], ASSIGNED: ['CONFIRMED', 'DECLINED'], CONFIRMED: ['COMPLETED', 'DECLINED'] };
    if (!allowed[existing.status]) throw new ConflictException('This counselling request is closed and can no longer be updated.');
    if (status && status !== existing.status && !allowed[existing.status]?.includes(status)) throw new ConflictException('This counselling request can no longer be updated.');
    const changedStatus = Boolean(status && status !== existing.status);
    const changed = await this.prisma.counsellingRequest.updateMany({ where: { id, institutionId: actor.institutionId, status: existing.status, updatedAt: existing.updatedAt }, data: { ...(status ? { status } : {}), ...(changedStatus ? { reviewedAt: new Date() } : {}), lastActionById: actor.id, lastActionByName: actor.name, ...(assignedTo !== undefined ? { assignedTo } : {}), ...(adminNote !== undefined ? { adminNote: adminNote || null } : {}) } });
    if (!changed.count) throw new ConflictException('This counselling request was updated by another reviewer. Refresh and try again.');
    const record = await this.prisma.counsellingRequest.findFirst({ where: { id, institutionId: actor.institutionId }, include: { category: { select: { id: true, name: true } }, student: { select: { studentNumber: true, name: true } } } });
    if (!record) throw new NotFoundException('Counselling request not found.');
    return this.serialize(record);
  }

  async cancelRequest(userId: string, id: string) {
    const actor = await this.actor(userId);
    const student = await this.student(actor);
    const result = await this.prisma.counsellingRequest.updateMany({ where: { id, institutionId: actor.institutionId, studentId: student.id, status: { in: ['REQUESTED', 'ASSIGNED'] } }, data: { status: 'CANCELLED', reviewedAt: new Date(), lastActionById: actor.id, lastActionByName: actor.name } });
    if (!result.count) throw new ConflictException('Only a request awaiting action can be cancelled.');
    return { success: true };
  }
}
