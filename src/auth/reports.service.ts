import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const reportAreas = ['Enrolment', 'Finance', 'Admissions', 'Staff', 'Academics', 'Attendance', 'Results', 'Registration', 'Library', 'Research', 'Communication', 'Student services'] as const;
type ReportArea = typeof reportAreas[number];
const reportModules: Partial<Record<ReportArea, string[]>> = { Enrolment: ['/students'], Finance: ['/finance'], Admissions: ['/admissions'], Staff: ['/hr'], Academics: ['/academics'], Attendance: ['/attendance'], Results: ['/results'], Registration: ['/registration'], Library: ['/library'], Research: ['/research'], Communication: ['/communication'], 'Student services': ['/deferments', '/counselling'] };
type Actor = { id: string; institutionId: string; name: string; role: string; active: boolean; currency: string; startMonth: number; timeZone: string };
type Metric = { label: string; value: string; note: string };
type ChartPoint = { label: string; value: number };
type Analytics = { area: ReportArea; description: string; available: boolean; unavailableReason?: string; metrics: Metric[]; chart: ChartPoint[]; generatedAt: string };

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string): Promise<Actor> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, name: true, role: true, active: true, institution: { select: { currency: true, academicYearStartMonth: true, timezone: true } } } });
    if (!user?.active) throw new UnauthorizedException();
    return { id: user.id, institutionId: user.institutionId, name: user.name, role: user.role, active: user.active, currency: user.institution.currency, startMonth: user.institution.academicYearStartMonth, timeZone: user.institution.timezone };
  }

  private async permissions(actor: Actor) {
    if (actor.role === 'Institution Administrator') return { view: true, create: true, approve: true, export: true };
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/reports' } }, select: { view: true, create: true, approve: true, export: true } });
    return override ?? defaultPermissions(actor.role).find((item) => item.path === '/reports') ?? { view: false, create: false, approve: false, export: false };
  }

  private async requirePermission(actor: Actor, action: 'view' | 'create' | 'approve') {
    const permissions = await this.permissions(actor);
    if (!permissions[action]) throw new ForbiddenException(`Your role does not have ${action} access to reports and analytics.`);
    return permissions;
  }

  private async canViewModule(actor: Actor, modulePath: string) {
    if (actor.role === 'Institution Administrator') return true;
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath } }, select: { view: true } });
    return override?.view ?? defaultPermissions(actor.role).find((item) => item.path === modulePath)?.view ?? false;
  }

  private async canViewArea(actor: Actor, area: ReportArea) {
    if (actor.role === 'Institution Administrator') return true;
    const paths = reportModules[area] ?? [];
    const results = await Promise.all(paths.map((modulePath) => this.canViewModule(actor, modulePath)));
    return area === 'Student services' ? results.some(Boolean) : results[0] === true;
  }

  private currentSession(actor: Actor, configured: unknown) {
    if (typeof configured === 'string' && this.validSession(configured)) return configured;
    const year = Number(new Intl.DateTimeFormat('en', { timeZone: actor.timeZone, year: 'numeric' }).format(new Date()));
    const month = Number(new Intl.DateTimeFormat('en', { timeZone: actor.timeZone, month: 'numeric' }).format(new Date()));
    const start = month >= actor.startMonth ? year : year - 1;
    return `${start}/${start + 1}`;
  }

  private validSession(value: string) {
    if (!/^\d{4}\/\d{4}$/.test(value)) return false;
    const start = Number(value.slice(0, 4)); const end = Number(value.slice(5));
    return start >= 1900 && end === start + 1 && end <= 9999;
  }

  private sessionBounds(session: string, startMonth: number, timeZone: string) {
    if (!this.validSession(session)) throw new BadRequestException('Choose a valid academic session.');
    const startYear = Number(session.slice(0, 4));
    if (startMonth < 1 || startMonth > 12) throw new BadRequestException('Choose a valid academic session.');
    const boundary = (year: number) => {
      const localMidnight = Date.UTC(year, startMonth - 1, 1);
      const offset = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' }).formatToParts(new Date(localMidnight)).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
      const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset);
      if (!match) return new Date(localMidnight);
      const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '+' ? 1 : -1);
      return new Date(localMidnight - minutes * 60_000);
    };
    return { start: boundary(startYear), end: boundary(startYear + 1) };
  }

  private countGroups(rows: Array<{ status: string; _count: { _all: number } }>) { return Object.fromEntries(rows.map((row) => [row.status, row._count._all])); }
  private number(value: number) { return new Intl.NumberFormat('en-NG', { maximumFractionDigits: 2 }).format(value); }
  private percent(value: number, total: number) { return total ? `${((value / total) * 100).toFixed(1)}%` : '0%'; }
  private metric(label: string, value: string | number, note: string): Metric { return { label, value: typeof value === 'number' ? this.number(value) : value, note }; }
  private point(label: string, value: number): ChartPoint { return { label, value: Number.isFinite(value) ? value : 0 }; }
  private async academicConfig(institutionId: string) {
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId }, select: { data: true } });
    return config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
  }

  async availableAreas(userId: string) {
    const actor = await this.actor(userId);
    const permissions = await this.requirePermission(actor, 'view');
    const areas = await Promise.all(reportAreas.map(async (area) => {
      const allowed = await this.canViewArea(actor, area);
      const implemented = !['Staff', 'Research'].includes(area);
      const reason = !allowed ? 'Your role does not have view access to this module.' : area === 'Staff' ? 'Staff reports are managed in Cephas HR.' : area === 'Research' ? 'Research records are not yet connected to the reporting data source.' : undefined;
      return { area, available: allowed && implemented, ...(reason ? { reason } : {}) };
    }));
    return { areas, permissions: { canCreate: permissions.create, canDelete: permissions.approve, canExport: permissions.export } };
  }

  async analytics(userId: string, rawArea: string, session: string): Promise<Analytics> {
    const actor = await this.actor(userId);
    await this.requirePermission(actor, 'view');
    if (!reportAreas.includes(rawArea as ReportArea)) throw new BadRequestException('Choose a supported report area.');
    const area = rawArea as ReportArea;
    if (!await this.canViewArea(actor, area)) throw new ForbiddenException('Your role does not have view access to this report source.');
    const { start, end } = this.sessionBounds(session, actor.startMonth, actor.timeZone);
    const range = { gte: start, lt: end };
    const result = (description: string, metrics: Metric[], chart: ChartPoint[], available = true, unavailableReason?: string): Analytics => ({ area, description, metrics, chart, available, ...(unavailableReason ? { unavailableReason } : {}), generatedAt: new Date().toISOString() });

    if (area === 'Staff') return result('Staff reports and employee records', [], [], false, 'Staff reports are managed in the connected Cephas HR workspace.');
    if (area === 'Attendance') {
      const sessionWhere = { institutionId: actor.institutionId, classDate: { gte: start, lt: end }, status: 'CLOSED', offering: { academicSession: session } };
      const markWhere = { institutionId: actor.institutionId, session: sessionWhere };
      const [classes, marksByStatus, marksByStudentStatus, sessionDates] = await Promise.all([
        this.prisma.attendanceSession.count({ where: sessionWhere }),
        this.prisma.attendanceMark.groupBy({ by: ['status'], where: markWhere, _count: { _all: true } }),
        this.prisma.attendanceMark.groupBy({ by: ['studentId', 'status'], where: markWhere, _count: { _all: true } }),
        this.prisma.attendanceSession.groupBy({ by: ['classDate'], where: sessionWhere, _count: { _all: true }, orderBy: { classDate: 'asc' } }),
      ]);
      const statuses = this.countGroups(marksByStatus);
      const present = statuses.PRESENT ?? 0; const late = statuses.LATE ?? 0; const absent = statuses.ABSENT ?? 0;
      const studentTotals = new Map<string, { classes: number; attended: number; absent: number }>();
      for (const item of marksByStudentStatus) { const total = studentTotals.get(item.studentId) ?? { classes: 0, attended: 0, absent: 0 }; total.classes += item._count._all; if (item.status === 'PRESENT' || item.status === 'LATE') total.attended += item._count._all; if (item.status === 'ABSENT') total.absent += item._count._all; studentTotals.set(item.studentId, total); }
      const flagged = [...studentTotals.values()].filter((item) => item.absent >= 3 || (item.classes >= 4 && item.attended * 100 / item.classes < 75)).length;
      const byMonth = new Map<string, number>();
      for (const item of sessionDates) { const month = new Intl.DateTimeFormat('en', { month: 'short', timeZone: actor.timeZone }).format(item.classDate); byMonth.set(month, (byMonth.get(month) ?? 0) + item._count._all); }
      return result(`Closed class registers by month for ${session}`, [this.metric('Classes held', classes, session), this.metric('Attendance entries', present + late + absent, 'eligible student records'), this.metric('Attendance rate', this.percent(present + late, present + late + absent), `${present} present · ${late} late · ${absent} absent`), this.metric('Students flagged', flagged, 'follow-up required')], [...byMonth].map(([label, value]) => this.point(label, value)));
    }
    if (area === 'Research') return result('Research activity by programme', [], [], false, 'Research records are not yet connected to the reporting data source.');

    if (area === 'Enrolment') {
      const where: Prisma.StudentWhereInput = { institutionId: actor.institutionId, entrySession: session };
      const [total, active, groups] = await Promise.all([
        this.prisma.student.count({ where }),
        this.prisma.student.count({ where: { ...where, status: 'ACTIVE' } }),
        this.prisma.student.groupBy({ by: ['faculty'], where, _count: { _all: true }, orderBy: { _count: { id: 'desc' } } }),
      ]);
      const chart = groups.slice(0, 8).map((row) => this.point(row.faculty?.trim() || 'Unassigned', row._count._all));
      return result('Students by faculty for the selected entry session', [this.metric('Students in cohort', total, session), this.metric('Active students', active, `${this.percent(active, total)} of cohort`), this.metric('Other statuses', total - active, 'requires review'), this.metric('Faculties represented', groups.length, 'with student records')], chart);
    }

    if (area === 'Finance') {
      const where: Prisma.FinanceTransactionWhereInput = { institutionId: actor.institutionId, academicSession: session, currency: actor.currency, status: 'SUCCESSFUL' };
      const [collected, count, invoiceRows, purposes] = await Promise.all([
        this.prisma.financeTransaction.aggregate({ where, _sum: { amount: true } }),
        this.prisma.financeTransaction.count({ where }),
        this.prisma.financeInvoice.findMany({ where: { institutionId: actor.institutionId, academicSession: session, currency: actor.currency, status: { not: 'VOID' } }, select: { amount: true, paidAmount: true } }),
        this.prisma.financeTransaction.groupBy({ by: ['purpose'], where, _sum: { amount: true }, _count: { _all: true }, orderBy: { _sum: { amount: 'desc' } } }),
      ]);
      const outstanding = invoiceRows.reduce((sum, row) => sum + Math.max(0, Number(row.amount) - Number(row.paidAmount)), 0);
      const collectedValue = Number(collected._sum.amount ?? 0);
      return result(`Successful ${actor.currency} collections by payment purpose`, [this.metric('Collected', `${actor.currency} ${this.number(collectedValue)}`, session), this.metric('Outstanding invoices', `${actor.currency} ${this.number(outstanding)}`, `${invoiceRows.length} invoices`), this.metric('Successful transactions', count, session), this.metric('Payment purposes', purposes.length, 'with successful collections')], purposes.slice(0, 8).map((row) => this.point(row.purpose, Number(row._sum.amount ?? 0))));
    }

    if (area === 'Admissions') {
      const applications = await this.prisma.admissionApplication.findMany({ where: { institutionId: actor.institutionId, cycle: { academicSession: session } }, select: { status: true, programme: true } });
      const byProgramme = new Map<string, number>();
      for (const application of applications) byProgramme.set(application.programme, (byProgramme.get(application.programme) ?? 0) + 1);
      const pending = applications.filter((item) => ['UNDER_REVIEW', 'SUBMITTED', 'PENDING'].includes(item.status)).length;
      const offered = applications.filter((item) => ['OFFER_ISSUED', 'ACCEPTED', 'ENROLLED'].includes(item.status)).length;
      return result(`Applications by programme for ${session}`, [this.metric('Applications', applications.length, session), this.metric('Under review', pending, 'awaiting decision'), this.metric('Offers or accepted', offered, `${this.percent(offered, applications.length)} of applications`), this.metric('Programmes represented', byProgramme.size, 'with applications')], [...byProgramme].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([label, value]) => this.point(label, value)));
    }

    if (area === 'Academics') {
      const [config, offerings] = await Promise.all([this.academicConfig(actor.institutionId), this.prisma.courseOffering.groupBy({ by: ['programme'], where: { institutionId: actor.institutionId, academicSession: session }, _count: { _all: true }, orderBy: { _count: { id: 'desc' } } })]);
      const programmes = Array.isArray(config.programmes) ? config.programmes.length : 0; const departments = Array.isArray(config.departments) ? config.departments.length : 0; const units = Array.isArray(config.units) ? config.units.length : 0;
      return result(`Course offerings by programme for ${session}`, [this.metric('Programmes', programmes, 'in academic structure'), this.metric('Departments', departments, 'in academic structure'), this.metric('Institution units', units, 'configured units'), this.metric('Course offerings', offerings.reduce((sum, row) => sum + row._count._all, 0), session)], offerings.slice(0, 8).map((row) => this.point(row.programme, row._count._all)));
    }

    if (area === 'Results') {
      const grouped = await this.prisma.courseGradeRecord.groupBy({ by: ['status'], where: { institutionId: actor.institutionId, offering: { academicSession: session } }, _count: { _all: true } });
      const counts = this.countGroups(grouped); const total = grouped.reduce((sum, row) => sum + row._count._all, 0);
      const awaiting = (counts.PENDING_APPROVAL ?? 0) + (counts.AWAITING_APPROVAL_SETUP ?? 0);
      const approved = counts.APPROVED ?? 0;
      return result(`Grade records by workflow status for ${session}`, [this.metric('Grade records', total, session), this.metric('Awaiting approval', awaiting, 'department review'), this.metric('Approved / released', approved, `${this.percent(approved, total)} of grade records`), this.metric('Other workflow states', total - awaiting - approved, 'draft or in progress')], grouped.map((row) => this.point(row.status.replaceAll('_', ' ').toLowerCase(), row._count._all)));
    }

    if (area === 'Registration') {
      const grouped = await this.prisma.courseRegistration.groupBy({ by: ['status'], where: { institutionId: actor.institutionId, offering: { academicSession: session } }, _count: { _all: true } });
      const counts = this.countGroups(grouped); const total = grouped.reduce((sum, row) => sum + row._count._all, 0);
      const approved = counts.APPROVED ?? 0; const pending = counts.SUBMITTED ?? 0; const needsChanges = counts.NEEDS_CHANGES ?? 0;
      return result(`Course registrations by workflow status for ${session}`, [this.metric('Registrations', total, session), this.metric('Approved', approved, `${this.percent(approved, total)} of registrations`), this.metric('Awaiting approval', pending, 'adviser review'), this.metric('Needs changes', needsChanges, 'student action')], grouped.map((row) => this.point(row.status.replaceAll('_', ' ').toLowerCase(), row._count._all)));
    }

    if (area === 'Library') {
      const where = { institutionId: actor.institutionId };
      const [grouped, total, links] = await Promise.all([
        this.prisma.libraryResource.groupBy({ by: ['programme'], where, _count: { _all: true }, orderBy: { _count: { id: 'desc' } } }),
        this.prisma.libraryResource.count({ where }),
        this.prisma.libraryResource.count({ where: { ...where, type: 'LINK' } }),
      ]);
      return result('Shared e-library resources by programme', [this.metric('Resources', total, 'institution catalogue'), this.metric('Programmes represented', grouped.length, 'with resources'), this.metric('Online links', links, 'available resources'), this.metric('Session filter', 'All time', 'library resources are not session tagged')], grouped.slice(0, 8).map((row) => this.point(row.programme, row._count._all)));
    }

    if (area === 'Communication') {
      const where = { institutionId: actor.institutionId, createdAt: range };
      const [total, audiences, recipientStates] = await Promise.all([
        this.prisma.announcement.count({ where }),
        this.prisma.announcement.groupBy({ by: ['audience'], where, _count: { _all: true }, orderBy: { _count: { id: 'desc' } } }),
        this.prisma.announcementRecipient.groupBy({ by: ['status'], where: { announcement: where }, _count: { _all: true } }),
      ]);
      const states = this.countGroups(recipientStates); const delivered = states.DELIVERED ?? 0; const recipients = recipientStates.reduce((sum, row) => sum + row._count._all, 0);
      return result(`Announcements and delivery by audience for ${session}`, [this.metric('Announcements', total, session), this.metric('Messages delivered', delivered, `${recipients} delivery attempts`), this.metric('Delivery rate', this.percent(delivered, recipients), 'recorded recipient statuses'), this.metric('Audiences reached', audiences.length, 'with announcements')], audiences.slice(0, 8).map((row) => this.point(row.audience, row._count._all)));
    }

    type ServiceStatusCount = { status: string; _count: { _all: number } };
    const getDeferments = async (): Promise<ServiceStatusCount[]> => {
      if (!await this.canViewModule(actor, '/deferments')) return [];
      const rows = await this.prisma.studentDefermentRequest.groupBy({ by: ['status'], where: { institutionId: actor.institutionId, submittedAt: range }, _count: { _all: true } });
      return rows.map((row) => ({ status: row.status, _count: { _all: row._count._all } }));
    };
    const getCounselling = async (): Promise<ServiceStatusCount[]> => {
      if (!await this.canViewModule(actor, '/counselling')) return [];
      const rows = await this.prisma.counsellingRequest.groupBy({ by: ['status'], where: { institutionId: actor.institutionId, submittedAt: range }, _count: { _all: true } });
      return rows.map((row) => ({ status: row.status, _count: { _all: row._count._all } }));
    };
    const [defermentGroups, counsellingGroups] = await Promise.all([getDeferments(), getCounselling()]);
    const deferments = defermentGroups.reduce((sum, row) => sum + row._count._all, 0); const counselling = counsellingGroups.reduce((sum, row) => sum + row._count._all, 0);
    const pending = [...defermentGroups, ...counsellingGroups].filter((row) => ['PENDING', 'REQUESTED', 'SUBMITTED'].includes(row.status)).reduce((sum, row) => sum + row._count._all, 0);
    const chart = [...defermentGroups.map((row) => this.point(`Deferment / ${row.status.replaceAll('_', ' ').toLowerCase()}`, row._count._all)), ...counsellingGroups.map((row) => this.point(`Counselling / ${row.status.replaceAll('_', ' ').toLowerCase()}`, row._count._all))];
    return result(`Deferment and counselling requests submitted in ${session}`, [this.metric('Student service requests', deferments + counselling, session), this.metric('Awaiting action', pending, 'requests not yet resolved'), this.metric('Deferment requests', deferments, 'submitted in session'), this.metric('Counselling requests', counselling, 'submitted in session')], chart);
  }

  async sessions(userId: string) {
    const actor = await this.actor(userId);
    await this.requirePermission(actor, 'view');
    const config = await this.academicConfig(actor.institutionId);
    const current = this.currentSession(actor, config.currentAcademicSession);
    const [cycles, offerings, schemes] = await Promise.all([
      this.prisma.admissionCycle.findMany({ where: { institutionId: actor.institutionId }, distinct: ['academicSession'], select: { academicSession: true } }),
      this.prisma.courseOffering.findMany({ where: { institutionId: actor.institutionId }, distinct: ['academicSession'], select: { academicSession: true } }),
      this.prisma.gradingScheme.findMany({ where: { institutionId: actor.institutionId }, distinct: ['academicSession'], select: { academicSession: true } }),
    ]);
    const values = new Set([current, ...cycles.map((row) => row.academicSession), ...offerings.map((row) => row.academicSession), ...schemes.map((row) => row.academicSession)]);
    return [...values].filter((value) => this.validSession(value)).sort((a, b) => b.localeCompare(a));
  }

  private serialize(report: { id: string; name: string; area: string; academicSession: string; status: string; createdByName: string; createdAt: Date; snapshot: Prisma.JsonValue }, includeSnapshot = true) {
    return { id: report.id, name: report.name, area: report.area, academicSession: report.academicSession, status: report.status === 'READY' ? 'Ready' : report.status, owner: report.createdByName, updated: report.createdAt.toISOString(), ...(includeSnapshot ? { snapshot: report.snapshot } : {}) };
  }

  async list(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId); const permissions = await this.requirePermission(actor, 'view');
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
    if (query.area !== undefined && (typeof query.area !== 'string' || !reportAreas.includes(query.area as ReportArea))) throw new BadRequestException('Choose a supported report area.');
    const area = typeof query.area === 'string' ? query.area : undefined;
    const visibleAreas = (await Promise.all(reportAreas.map(async (item) => await this.canViewArea(actor, item) ? item : null))).filter((item): item is ReportArea => item !== null);
    if (area && !visibleAreas.includes(area as ReportArea)) throw new ForbiddenException('Your role does not have view access to this report source.');
    const page = Number(query.page ?? 1); const pageSize = Number(query.pageSize ?? 20);
    if (!Number.isInteger(page) || page < 1 || page > 10_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Choose a valid report page.');
    const searchTerms: Prisma.InstitutionReportWhereInput[] = search ? [{ name: { contains: search, mode: 'insensitive' } }, { createdByName: { contains: search, mode: 'insensitive' } }] : [];
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(search)) searchTerms.push({ id: search });
    const where: Prisma.InstitutionReportWhereInput = { institutionId: actor.institutionId, area: area ? area : { in: visibleAreas }, ...(searchTerms.length ? { OR: searchTerms } : {}) };
    const [rows, total] = await Promise.all([this.prisma.institutionReport.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }), this.prisma.institutionReport.count({ where })]);
    return { reports: rows.map((row) => this.serialize(row, false)), total, page, pageSize, totalPages: Math.ceil(total / pageSize), permissions: { canCreate: permissions.create, canDelete: permissions.approve, canExport: permissions.export } };
  }

  async generate(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId); await this.requirePermission(actor, 'create');
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.area !== 'string' || typeof input.session !== 'string') throw new BadRequestException('Choose a report area and academic session.');
    const snapshot = await this.analytics(userId, input.area, input.session);
    if (!snapshot.available) throw new BadRequestException(snapshot.unavailableReason ?? 'This report area is not available.');
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 160) : `${snapshot.area} report - ${input.session}`;
    const report = await this.prisma.institutionReport.create({ data: { institutionId: actor.institutionId, name, area: snapshot.area, academicSession: input.session, status: 'READY', snapshot: snapshot as unknown as Prisma.InputJsonValue, createdById: actor.id, createdByName: actor.name } });
    return this.serialize(report);
  }

  async get(userId: string, id: string) {
    const actor = await this.actor(userId); await this.requirePermission(actor, 'view');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('Choose a valid saved report.');
    const report = await this.prisma.institutionReport.findFirst({ where: { id, institutionId: actor.institutionId } });
    if (!report) throw new NotFoundException('Saved report not found.');
    if (!reportAreas.includes(report.area as ReportArea) || !await this.canViewArea(actor, report.area as ReportArea)) throw new ForbiddenException('Your role does not have view access to this report source.');
    return this.serialize(report);
  }

  async remove(userId: string, id: string) {
    const actor = await this.actor(userId); await this.requirePermission(actor, 'view'); await this.requirePermission(actor, 'approve');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('Choose a valid saved report.');
    const existing = await this.prisma.institutionReport.findFirst({ where: { id, institutionId: actor.institutionId }, select: { area: true } });
    if (!existing) throw new NotFoundException('Saved report not found.');
    if (!reportAreas.includes(existing.area as ReportArea) || !await this.canViewArea(actor, existing.area as ReportArea)) throw new ForbiddenException('Your role does not have access to this report source.');
    const deleted = await this.prisma.institutionReport.deleteMany({ where: { id, institutionId: actor.institutionId } });
    if (!deleted.count) throw new NotFoundException('Saved report not found.');
    return { success: true };
  }
}
