import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const applicationStatuses = ['PAYMENT_REQUIRED', 'UNDER_REVIEW', 'OFFER_ISSUED', 'ACCEPTED', 'DOCUMENTS_NEEDED', 'DECLINED'];
const studyModes = ['On-site', 'Virtual'];

@Injectable()
export class AdmissionsService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string, moduleAction: 'view' | 'create' | 'approve') {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    if (user.role !== 'Institution Administrator') {
      const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/admissions' } }, select: { view: true, create: true, approve: true } });
      const permission = override ?? defaultPermissions(user.role).find((item) => item.path === '/admissions');
      if (!permission?.[moduleAction]) throw new ForbiddenException(`Your role does not have ${moduleAction} access to Admissions.`);
    }
    return user;
  }

  private dateOnly(value: Date): string { return value.toISOString().slice(0, 10); }
  private today(timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${value('year')}-${value('month')}-${value('day')}`;
  }
  private normalizeCycle(cycle: any) {
    return { id: cycle.id, slug: cycle.slug, title: cycle.title, academicSession: cycle.academicSession, closingDate: this.dateOnly(cycle.closingDate), status: cycle.status === 'OPEN' ? 'Open' : 'Closed', programmes: cycle.programmes, studyModes: cycle.studyModes, feeType: cycle.feeType, feeAmount: cycle.feeAmount, currency: cycle.currency };
  }
  private normalizeApplication(application: any) {
    return { id: application.applicationNumber, name: application.name, email: application.email, phone: application.phone, programme: application.programme, studyMode: application.studyMode, previousSchool: application.previousSchool, qualification: application.qualification, submitted: new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }).format(application.submittedAt), status: ({ PAYMENT_REQUIRED: 'Payment required', UNDER_REVIEW: 'Under review', OFFER_ISSUED: 'Offer issued', ACCEPTED: 'Accepted', DOCUMENTS_NEEDED: 'Documents needed', DECLINED: 'Declined' } as Record<string, string>)[application.status] ?? 'Under review', feeStatus: ({ NOT_REQUIRED: 'Not required', PENDING: 'Pending', PAID: 'Paid' } as Record<string, string>)[application.feeStatus] ?? 'Not required', feeAmount: application.feeAmount, currency: application.currency, cycleId: application.cycleId, cycleTitle: application.cycle.title, academicSession: application.cycle.academicSession };
  }

  async dashboard(userId: string) {
    const actor = await this.actor(userId, 'view');
    const [cycles, applications, config] = await Promise.all([
      this.prisma.admissionCycle.findMany({ where: { institutionId: actor.institutionId }, orderBy: [{ createdAt: 'desc' }] }),
      this.prisma.admissionApplication.findMany({ where: { institutionId: actor.institutionId }, include: { cycle: true }, orderBy: [{ submittedAt: 'desc' }] }),
      this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }),
    ]);
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const programmes = Array.isArray(data.programmes) ? data.programmes.flatMap((item) => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' ? [item.name.trim()] : []).filter(Boolean) : [];
    return { cycles: cycles.map((cycle) => this.normalizeCycle(cycle)), applications: applications.map((application) => this.normalizeApplication(application)), programmes: [...new Set(programmes)].sort((a, b) => a.localeCompare(b)) };
  }

  async createCycle(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid application cycle.');
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const academicSession = typeof input.academicSession === 'string' ? input.academicSession.trim() : '';
    const closingDate = typeof input.closingDate === 'string' ? input.closingDate : '';
    const programmes = Array.isArray(input.programmes) ? [...new Set(input.programmes.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))] : [];
    const modes = Array.isArray(input.studyModes) ? [...new Set(input.studyModes)] : [];
    const feeType = input.feeType;
    const feeAmount = input.feeAmount;
    if (title.length < 4 || title.length > 120) throw new BadRequestException('Application name must be 4 to 120 characters.');
    const sessionYears = academicSession.match(/^(\d{4})\/(\d{4})$/);
    if (!sessionYears || Number(sessionYears[2]) !== Number(sessionYears[1]) + 1) throw new BadRequestException('Provide a consecutive academic session such as 2026/2027.');
    const parsedClosingDate = new Date(`${closingDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(closingDate) || Number.isNaN(parsedClosingDate.getTime()) || parsedClosingDate.toISOString().slice(0, 10) !== closingDate) throw new BadRequestException('Provide a valid application deadline.');
    const institution = await this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { timezone: true, currency: true } });
    if (!institution) throw new UnauthorizedException();
    if (closingDate < this.today(institution.timezone)) throw new BadRequestException('Application deadline cannot be in the past.');
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const configured = new Set(Array.isArray(data.programmes) ? data.programmes.flatMap((item) => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' ? [item.name.trim()] : []) : []);
    if (!programmes.length || programmes.some((name) => !configured.has(name))) throw new BadRequestException('Choose at least one programme from the institution academic structure.');
    if (!modes.length || modes.some((mode) => !studyModes.includes(mode as string))) throw new BadRequestException('Choose at least one supported study mode.');
    if (feeType !== 'Free' && feeType !== 'Paid') throw new BadRequestException('Choose a valid application fee type.');
    if (feeType === 'Paid' && (!Number.isSafeInteger(feeAmount) || (feeAmount as number) <= 0)) throw new BadRequestException('Paid applications need a positive whole-number fee.');
    if (feeType === 'Free' && feeAmount !== 0) throw new BadRequestException('Free applications must have a zero fee.');
    const base = `${academicSession.replace('/', '-')}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)}`;
    const slug = `${base}-${randomBytes(5).toString('hex')}`;
    const cycle = await this.prisma.admissionCycle.create({ data: { institutionId: actor.institutionId, slug, title, academicSession, closingDate: new Date(`${closingDate}T00:00:00.000Z`), status: 'OPEN', programmes, studyModes: modes, feeType, feeAmount: feeType === 'Paid' ? feeAmount as number : 0, currency: institution.currency } });
    return this.normalizeCycle(cycle);
  }

  async updateCycle(userId: string, cycleId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    if (!input || (input.status !== 'Open' && input.status !== 'Closed')) throw new BadRequestException('Provide a valid application link status.');
    const cycle = await this.prisma.admissionCycle.findFirst({ where: { id: cycleId, institutionId: actor.institutionId } });
    if (!cycle) throw new NotFoundException('Application link not found.');
    if (input.status === 'Open') {
      const institution = await this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { timezone: true } });
      if (institution && this.dateOnly(cycle.closingDate) < this.today(institution.timezone)) throw new BadRequestException('This application deadline has passed. Create a new application cycle.');
    }
    const updated = await this.prisma.admissionCycle.update({ where: { id: cycle.id }, data: { status: input.status === 'Open' ? 'OPEN' : 'CLOSED' } });
    return this.normalizeCycle(updated);
  }

  async updateApplication(userId: string, applicationNumber: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'approve');
    if (!input || !applicationStatuses.includes(String(input.status).replaceAll(' ', '_').toUpperCase())) throw new BadRequestException('Choose a valid application decision.');
    const toDb: Record<string, string> = { 'Payment required': 'PAYMENT_REQUIRED', 'Under review': 'UNDER_REVIEW', 'Offer issued': 'OFFER_ISSUED', Accepted: 'ACCEPTED', 'Documents needed': 'DOCUMENTS_NEEDED', Declined: 'DECLINED' };
    const status = toDb[String(input.status)];
    if (!status) throw new BadRequestException('Choose a valid application decision.');
    const current = await this.prisma.admissionApplication.findFirst({ where: { applicationNumber, institutionId: actor.institutionId }, include: { cycle: true } });
    if (!current) throw new NotFoundException('Admission application not found.');
    if (current.feeStatus === 'PENDING' && status !== 'PAYMENT_REQUIRED') throw new ConflictException('The application fee must be paid before admissions review.');
    const updated = await this.prisma.admissionApplication.update({ where: { id: current.id }, data: { status }, include: { cycle: true } });
    return this.normalizeApplication(updated);
  }

  async publicCycle(slug: string) {
    const cycle = await this.prisma.admissionCycle.findUnique({ where: { slug }, include: { institution: { select: { timezone: true, name: true } } } });
    if (!cycle) throw new NotFoundException('This application link is unavailable.');
    return { ...this.normalizeCycle(cycle), isOpen: cycle.status === 'OPEN' && this.dateOnly(cycle.closingDate) >= this.today(cycle.institution.timezone), institutionName: cycle.institution.name };
  }

  async submitPublicApplication(slug: string, input: Record<string, unknown>) {
    const cycle = await this.prisma.admissionCycle.findUnique({ where: { slug }, include: { institution: { select: { timezone: true } } } });
    if (!cycle || cycle.status !== 'OPEN' || this.dateOnly(cycle.closingDate) < this.today(cycle.institution.timezone)) throw new BadRequestException('This application cycle is closed.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide valid application details.');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
    const programme = typeof input.programme === 'string' ? input.programme.trim() : '';
    const studyMode = input.studyMode;
    const previousSchool = typeof input.previousSchool === 'string' ? input.previousSchool.trim() : '';
    const qualification = typeof input.qualification === 'string' ? input.qualification.trim() : '';
    if (name.length < 3 || name.length > 120) throw new BadRequestException('Enter a full name between 3 and 120 characters.');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    if (phone.length < 7 || phone.length > 40) throw new BadRequestException('Enter a valid phone number.');
    if (!(cycle.programmes as string[]).includes(programme)) throw new BadRequestException('Choose a programme available in this application cycle.');
    if (!(cycle.studyModes as string[]).includes(studyMode as string)) throw new BadRequestException('Choose an available study mode.');
    if (previousSchool.length < 2 || previousSchool.length > 180 || qualification.length < 2 || qualification.length > 180) throw new BadRequestException('Provide your previous school and entry qualification.');
    const year = cycle.academicSession.slice(-2);
    const applicationNumber = `APP/${year}/${randomBytes(4).toString('hex').toUpperCase()}`;
    const feePending = cycle.feeType === 'Paid';
    try {
      const application = await this.prisma.admissionApplication.create({ data: { institutionId: cycle.institutionId, cycleId: cycle.id, applicationNumber, name, email, phone, programme, studyMode: studyMode as string, previousSchool, qualification, status: feePending ? 'PAYMENT_REQUIRED' : 'UNDER_REVIEW', feeStatus: feePending ? 'PENDING' : 'NOT_REQUIRED', feeAmount: cycle.feeAmount, currency: cycle.currency }, include: { cycle: true } });
      return this.normalizeApplication(application);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('An application already exists for this email and cycle. Contact admissions if you need help.');
      throw error;
    }
  }

  async application(userId: string, applicationNumber: string) {
    const actor = await this.actor(userId, 'view');
    const application = await this.prisma.admissionApplication.findFirst({ where: { institutionId: actor.institutionId, applicationNumber }, include: { cycle: true } });
    if (!application) throw new NotFoundException('Admission application not found.');
    return this.normalizeApplication(application);
  }
}
