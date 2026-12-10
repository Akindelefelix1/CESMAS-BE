import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { EmailService } from './email.service';
import { defaultPermissions } from './role-permissions';

const audiences = ['All students', 'All lecturers', 'All staff and students', 'Selected department'] as const;
const channels = ['In-app notification', 'Email', 'Email and in-app notification'] as const;
type Recipient = { email: string; inApp: boolean; emailDelivery: boolean };

@Injectable()
export class AnnouncementsService {
  constructor(private readonly prisma: PrismaService, private readonly email: EmailService) {}

  private async actor(userId: string, action: 'view' | 'create' = 'view') {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, email: true, name: true, role: true, active: true } });
    if (!user?.active) throw new UnauthorizedException();
    const saved = user.role === 'Institution Administrator' ? null : await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/communication' } }, select: { view: true, create: true } });
    const permission = saved ?? defaultPermissions(user.role).find((item) => item.path === '/communication');
    if (!permission?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to Announcements.`);
    return user;
  }

  private async academicData(institutionId: string) {
    const result = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId }, select: { data: true } });
    return result?.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data as Record<string, unknown> : {};
  }

  async options(userId: string) {
    const actor = await this.actor(userId);
    const [data, canCreate] = await Promise.all([this.academicData(actor.institutionId), this.canCreate(actor.id, actor.institutionId, actor.role)]);
    const departments = Array.isArray(data.departments) ? data.departments.flatMap((item) => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' ? [{ id: 'id' in item && typeof item.id === 'string' ? item.id : item.name, name: item.name }] : []) : [];
    return { audiences, channels: this.email.isConfigured() ? [...channels] : [channels[0]], departments, canCreate };
  }

  private async canCreate(userId: string, institutionId: string, role: string) {
    if (role === 'Institution Administrator') return true;
    const saved = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId, role, modulePath: '/communication' } }, select: { create: true } });
    return (saved ?? defaultPermissions(role).find((item) => item.path === '/communication'))?.create ?? false;
  }

  async list(userId: string, query: { page?: string; pageSize?: string }) {
    const actor = await this.actor(userId);
    const canCreate = await this.canCreate(actor.id, actor.institutionId, actor.role);
    const page = Math.max(1, Number.parseInt(query.page ?? '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize ?? '10', 10) || 10));
    const where = { institutionId: actor.institutionId, ...(canCreate ? {} : { recipients: { some: { email: { equals: actor.email, mode: 'insensitive' as const }, channel: 'IN_APP', status: 'DELIVERED' } } }) };
    const [announcements, total] = await Promise.all([this.prisma.announcement.findMany({
      where,
      include: { recipients: { select: { email: true, channel: true, status: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize,
    }), this.prisma.announcement.count({ where })]);
    return { announcements: announcements.map((item) => ({
      id: item.id, subject: item.subject, body: item.body, audience: item.audience, department: item.department,
      channel: item.channel, status: item.status, createdBy: item.createdByName, createdAt: item.createdAt.toISOString(),
      recipientCount: new Set(item.recipients.map((recipient) => recipient.email)).size,
      inAppDelivered: item.recipients.filter((recipient) => recipient.channel === 'IN_APP' && recipient.status === 'DELIVERED').length,
      emailDelivered: item.recipients.filter((recipient) => recipient.channel === 'EMAIL' && recipient.status === 'DELIVERED').length,
      emailFailed: item.recipients.filter((recipient) => recipient.channel === 'EMAIL' && recipient.status === 'FAILED').length,
    })), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  private async recipients(institutionId: string, audience: string, department?: string): Promise<Recipient[]> {
    const studentWhere: Prisma.StudentWhereInput = { institutionId, status: 'ACTIVE' };
    if (audience === 'Selected department') {
      const data = await this.academicData(institutionId);
      const departments = Array.isArray(data.departments) ? data.departments : [];
      const target = departments.find((item) => item && typeof item === 'object' && 'name' in item && item.name === department);
      if (!target || typeof target !== 'object' || !('id' in target) || typeof target.id !== 'string') throw new BadRequestException('Choose a department in the institution academic structure.');
      const programmes = Array.isArray(data.programmes) ? data.programmes.flatMap((item) => item && typeof item === 'object' && 'departmentId' in item && item.departmentId === target.id && 'name' in item && typeof item.name === 'string' ? [item.name] : []) : [];
      if (!programmes.length) throw new BadRequestException('The selected department has no linked programmes and no eligible student recipients.');
      studentWhere.programme = { in: programmes };
    }
    const people = new Map<string, Recipient>();
    if (audience === 'All students' || audience === 'All staff and students' || audience === 'Selected department') {
      const students = await this.prisma.student.findMany({ where: studentWhere, select: { email: true } });
      for (const student of students) this.addRecipient(people, student.email, true, true);
    }
    if (audience === 'All students' || audience === 'All staff and students') {
      const studentAccounts = await this.prisma.user.findMany({ where: { institutionId, active: true, role: 'Student' }, select: { email: true } });
      for (const user of studentAccounts) this.addRecipient(people, user.email, true, true);
    }
    if (audience === 'All lecturers' || audience === 'All staff and students') {
      const users = await this.prisma.user.findMany({ where: { institutionId, active: true, role: audience === 'All lecturers' ? 'Lecturer' : { notIn: ['Student', 'Applicant', 'Parent / Sponsor', 'Alumnus'] } }, select: { email: true } });
      for (const user of users) this.addRecipient(people, user.email, true, true);
    }
    return [...people.values()];
  }

  private addRecipient(people: Map<string, Recipient>, email: string, inApp: boolean, emailDelivery: boolean) {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return;
    const existing = people.get(normalized);
    people.set(normalized, { email: normalized, inApp: inApp || existing?.inApp === true, emailDelivery: emailDelivery || existing?.emailDelivery === true });
  }

  async create(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    const audience = typeof input.audience === 'string' ? input.audience : '';
    const department = typeof input.department === 'string' ? input.department.trim() : undefined;
    const channel = typeof input.channel === 'string' ? input.channel : '';
    if (subject.length < 3 || subject.length > 160) throw new BadRequestException('Subject must be between 3 and 160 characters.');
    if (body.length < 10 || body.length > 10_000) throw new BadRequestException('Message must be between 10 and 10,000 characters.');
    if (!audiences.includes(audience as (typeof audiences)[number])) throw new BadRequestException('Choose a valid audience.');
    if (!channels.includes(channel as (typeof channels)[number])) throw new BadRequestException('Choose a valid delivery channel.');
    if (audience === 'Selected department' && !department) throw new BadRequestException('Choose a department.');
    if (channel !== 'In-app notification' && !this.email.isConfigured()) throw new BadRequestException('Email delivery is not configured for this institution.');

    const resolved = await this.recipients(actor.institutionId, audience, department);
    if (!resolved.length) throw new BadRequestException('There are no active recipients for this audience.');
    if (resolved.length > 5000) throw new BadRequestException('This announcement targets more than 5,000 recipients. Narrow the audience or contact the system administrator.');
    const includeInApp = channel !== 'Email'; const includeEmail = channel !== 'In-app notification';
    const recipientRows = resolved.flatMap((recipient) => [
      ...(includeInApp ? [{ email: recipient.email, channel: 'IN_APP', status: 'DELIVERED', deliveredAt: new Date() }] : []),
      ...(includeEmail ? [{ email: recipient.email, channel: 'EMAIL', status: 'PENDING' }] : []),
    ]);
    const announcement = await this.prisma.announcement.create({ data: {
      institutionId: actor.institutionId, createdById: actor.id, createdByName: actor.name,
      subject, body, audience, department: audience === 'Selected department' ? department ?? null : null, channel,
      status: includeEmail ? 'SENDING' : 'SENT', sentAt: includeEmail ? null : new Date(), recipients: { create: recipientRows },
    } });
    if (includeEmail) await this.deliverEmails(announcement.id, actor.institutionId, actor.name, subject, body, resolved);
    return this.deliverySummary(announcement.id, actor.institutionId);
  }

  private async deliverEmails(announcementId: string, institutionId: string, senderName: string, subject: string, body: string, recipients: Recipient[]) {
    const pending = recipients.filter((item) => item.emailDelivery);
    const institution = await this.prisma.institution.findUnique({ where: { id: institutionId }, select: { name: true } });
    for (let index = 0; index < pending.length; index += 8) {
      await Promise.all(pending.slice(index, index + 8).map(async (recipient) => {
        try {
          await this.email.sendAnnouncement(recipient.email, institution?.name ?? senderName, subject, body);
          await this.prisma.announcementRecipient.update({ where: { announcementId_email_channel: { announcementId, email: recipient.email, channel: 'EMAIL' } }, data: { status: 'DELIVERED', deliveredAt: new Date(), failureReason: null } });
        } catch {
          await this.prisma.announcementRecipient.update({ where: { announcementId_email_channel: { announcementId, email: recipient.email, channel: 'EMAIL' } }, data: { status: 'FAILED', failureReason: 'Email provider delivery failed.' } });
        }
      }));
    }
    const counts = await this.prisma.announcementRecipient.groupBy({ by: ['status'], where: { announcementId, channel: 'EMAIL' }, _count: { _all: true } });
    const delivered = counts.find((item) => item.status === 'DELIVERED')?._count._all ?? 0;
    const failed = counts.find((item) => item.status === 'FAILED')?._count._all ?? 0;
    await this.prisma.announcement.update({ where: { id: announcementId }, data: { status: failed ? delivered ? 'PARTIAL' : 'FAILED' : 'SENT', sentAt: new Date() } });
  }

  private async deliverySummary(id: string, institutionId: string) {
    const item = await this.prisma.announcement.findFirst({ where: { id, institutionId }, include: { recipients: { select: { email: true, channel: true, status: true } } } });
    if (!item) throw new NotFoundException('Announcement not found.');
    return { announcement: {
      id: item.id, subject: item.subject, body: item.body, audience: item.audience, department: item.department,
      channel: item.channel, status: item.status, createdBy: item.createdByName, createdAt: item.createdAt.toISOString(),
      recipientCount: new Set(item.recipients.map((recipient) => recipient.email)).size,
      inAppDelivered: item.recipients.filter((recipient) => recipient.channel === 'IN_APP' && recipient.status === 'DELIVERED').length,
      emailDelivered: item.recipients.filter((recipient) => recipient.channel === 'EMAIL' && recipient.status === 'DELIVERED').length,
      emailFailed: item.recipients.filter((recipient) => recipient.channel === 'EMAIL' && recipient.status === 'FAILED').length,
    } };
  }

  async retryFailed(userId: string, announcementId: string) {
    const actor = await this.actor(userId, 'create');
    const announcement = await this.prisma.announcement.findFirst({ where: { id: announcementId, institutionId: actor.institutionId } });
    if (!announcement) throw new NotFoundException('Announcement not found.');
    const failed = await this.prisma.announcementRecipient.findMany({ where: { announcementId, channel: 'EMAIL', status: 'FAILED' }, select: { email: true } });
    if (!failed.length) return this.deliverySummary(announcementId, actor.institutionId);
    await this.prisma.announcementRecipient.updateMany({ where: { announcementId, channel: 'EMAIL', status: 'FAILED' }, data: { status: 'PENDING', failureReason: null } });
    await this.deliverEmails(announcementId, actor.institutionId, actor.name, announcement.subject, announcement.body, failed.map((item) => ({ email: item.email, inApp: false, emailDelivery: true })));
    return this.deliverySummary(announcementId, actor.institutionId);
  }
}
