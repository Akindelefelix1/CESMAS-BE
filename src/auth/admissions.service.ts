import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import * as argon2 from 'argon2';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../database/prisma.service';
import { Prisma } from '@prisma/client';
import { EmailService, institutionInvitationLifetimeMs } from './email.service';
import { defaultPermissions } from './role-permissions';
import { PasswordResetService } from './password-reset.service';
import { AuthService } from './auth.service';
import { StorageService } from '../storage/storage.service';

const applicationStatuses = ['PAYMENT_REQUIRED', 'UNDER_REVIEW', 'OFFER_ISSUED', 'ACCEPTED', 'DOCUMENTS_NEEDED', 'DECLINED'];
const studyModes = ['On-site', 'Virtual'];
type AdmissionDocumentUpload = { originalname: string; mimetype: string; size: number; buffer: Buffer };

@Injectable()
export class AdmissionsService {
  private readonly logger = new Logger(AdmissionsService.name);
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService, private readonly jwt: JwtService, private readonly email: EmailService, private readonly passwordReset: PasswordResetService, private readonly auth: AuthService, private readonly storage: StorageService) {}

  async registerApplicant(input: Record<string, unknown>) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide valid applicant account details.');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    if (name.length < 3 || name.length > 120) throw new BadRequestException('Enter a name between 3 and 120 characters.');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');

    if (password.length < 8 || password.length > 1024) throw new BadRequestException('Password must contain at least 8 characters and no more than 1024.');
    if (await this.prisma.applicantAccount.findUnique({ where: { email }, select: { id: true } })) throw new ConflictException('An applicant account already exists for this email. Sign in instead.');
    const pending = await this.prisma.applicantAccountVerification.findUnique({ where: { email } });
    if (pending && pending.expiresAt > new Date()) {
      if (pending.attempts >= 5) throw new HttpException('Too many verification attempts. Wait for the current code to expire before registering again.', HttpStatus.TOO_MANY_REQUESTS);
      throw new ConflictException('A verification code was already sent. Verify it or request a new code.');
    }
    const code = String(randomInt(100_000, 1_000_000));
    const passwordHash = await argon2.hash(password);
    const codeHash = this.applicantCodeHash(email, code);
    const now = new Date();
    const verificationData = { name, passwordHash, codeHash, expiresAt: new Date(now.getTime() + 15 * 60_000), attempts: 0, resendCount: 0, lastSentAt: now };
    if (pending) {
      const replaced = await this.prisma.applicantAccountVerification.updateMany({ where: { id: pending.id, expiresAt: { lte: now } }, data: verificationData });
      if (replaced.count !== 1) throw new ConflictException('A verification code was already sent. Verify it or request a new code.');
    } else {
      try { await this.prisma.applicantAccountVerification.create({ data: { email, ...verificationData } }); }
      catch (error) { if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('A verification code was already sent. Verify it or request a new code.'); throw error; }
    }
    try { await this.email.sendInstitutionVerificationCode(email, 'CESMAS applicant account', code); } catch (error) { await this.prisma.applicantAccountVerification.deleteMany({ where: { email, codeHash } }); throw error; }
    return { verificationRequired: true, email, expiresInMinutes: 15 };
  }

  async resendApplicantVerification(input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    const verification = await this.prisma.applicantAccountVerification.findUnique({ where: { email } });
    if (!verification || verification.expiresAt <= new Date()) throw new BadRequestException('No pending applicant verification was found. Register again to request a new code.');
    if (verification.resendCount >= 5) throw new ConflictException('The verification code resend limit has been reached.');
    if (Date.now() - verification.lastSentAt.getTime() < 60_000) throw new ConflictException('Wait one minute before requesting another verification code.');
    const code = String(randomInt(100_000, 1_000_000));
    const codeHash = this.applicantCodeHash(email, code);
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    const lastSentAt = new Date();
    const rotated = await this.prisma.applicantAccountVerification.updateMany({ where: { id: verification.id, codeHash: verification.codeHash, lastSentAt: verification.lastSentAt, resendCount: verification.resendCount }, data: { codeHash, expiresAt, attempts: 0, resendCount: { increment: 1 }, lastSentAt } });
    if (rotated.count !== 1) throw new ConflictException('A verification code was already sent. Wait one minute before requesting another.');
    try {
      await this.email.sendInstitutionVerificationCode(email, 'CESMAS applicant account', code);
    } catch (error) {
      await this.prisma.applicantAccountVerification.updateMany({ where: { id: verification.id, codeHash }, data: { codeHash: verification.codeHash, expiresAt: verification.expiresAt, attempts: verification.attempts, resendCount: verification.resendCount, lastSentAt: verification.lastSentAt } });
      throw error;
    }
    return { sent: true, expiresInMinutes: 15 };
  }

  async verifyApplicant(input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const code = typeof input?.code === 'string' ? input.code.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) throw new BadRequestException('Enter the valid email and six-digit verification code.');
    const verification = await this.prisma.applicantAccountVerification.findUnique({ where: { email } });
    const now = new Date();
    if (!verification || verification.expiresAt <= now || verification.attempts >= 5) throw new BadRequestException('The verification code is invalid or expired. Request a new code.');
    if (!this.matchesApplicantCode(email, code, verification.codeHash)) {
      await this.prisma.applicantAccountVerification.updateMany({ where: { id: verification.id, attempts: { lt: 5 }, expiresAt: { gt: now } }, data: { attempts: { increment: 1 } } });
      throw new BadRequestException('The verification code is incorrect.');
    }
    let account;
    try {
      account = await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.applicantAccountVerification.deleteMany({ where: { id: verification.id, attempts: { lt: 5 }, expiresAt: { gt: now } } });
        if (consumed.count !== 1) throw new BadRequestException('The verification code is invalid or expired. Request a new code.');
        const created = await tx.applicantAccount.create({ data: { email, name: verification.name, passwordHash: verification.passwordHash, emailVerifiedAt: now } });
        await tx.admissionApplication.updateMany({ where: { email, applicantAccountId: null }, data: { applicantAccountId: created.id } });
        return created;
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('An applicant account already exists for this email. Sign in instead.');
      throw error;
    }
    return this.issueApplicantSession(account);
  }

  async loginApplicant(input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input?.password === 'string' ? input.password : '';
    const account = await this.prisma.applicantAccount.findUnique({ where: { email } });
    if (!account || !password || !await argon2.verify(account.passwordHash, password)) throw new UnauthorizedException('Email or password is incorrect.');
    return this.issueApplicantSession(account);
  }

  async requestApplicantPasswordReset(input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    const account = await this.prisma.applicantAccount.findUnique({ where: { email }, select: { id: true } });
    if (account) await this.passwordReset.request(email, 'applicant', account.id, 'applicant');
    return { message: 'If an account matches that email, a password reset code has been sent.' };
  }

  async resetApplicantPassword(input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const code = typeof input?.code === 'string' ? input.code.trim() : '';
    const password = typeof input?.password === 'string' ? input.password : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) throw new BadRequestException('Enter a valid email address and six-digit reset code.');
    if (password.length < 8 || password.length > 1024) throw new BadRequestException('Password must contain at least 8 characters and no more than 1024.');
    await this.passwordReset.validate(email, 'applicant', code);
    const passwordHash = await argon2.hash(password);
    await this.passwordReset.reset(email, 'applicant', code, passwordHash);
    return { success: true };
  }

  async refreshApplicant(input: Record<string, unknown>) {
    const token = typeof input?.refreshToken === 'string' ? input.refreshToken : '';
    try {
      const claims = await this.jwt.verifyAsync<{ sub: string; kind: string; sessionExpiresAt?: number; iat?: number }>(token, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET') });
      if (claims.kind !== 'applicant') throw new UnauthorizedException();
      const account = await this.prisma.applicantAccount.findUnique({ where: { id: claims.sub } });
      if (!account?.emailVerifiedAt || !account.refreshHash || account.refreshHash !== this.hashApplicantToken(token)) throw new UnauthorizedException();
      const sessionExpiresAt = claims.sessionExpiresAt ?? (claims.iat ? (claims.iat + 24 * 60 * 60) * 1000 : Date.now() + 24 * 60 * 60_000);
      return this.issueApplicantSession(account, sessionExpiresAt);
    } catch { throw new UnauthorizedException('Applicant session is invalid or expired. Sign in again.'); }
  }

  async logoutApplicant(accountId: string) {
    await this.prisma.applicantAccount.updateMany({ where: { id: accountId }, data: { refreshHash: null } });
    return { success: true };
  }

  async applicantProfile(accountId: string) {
    const account = await this.prisma.applicantAccount.findUnique({ where: { id: accountId }, select: { id: true, email: true, name: true, emailVerifiedAt: true } });
    if (!account) throw new UnauthorizedException();
    return { id: account.id, email: account.email, name: account.name, role: 'Applicant', emailVerified: Boolean(account.emailVerifiedAt) };
  }

  async applicantApplications(accountId: string) {
    const applications = await this.prisma.admissionApplication.findMany({ where: { applicantAccountId: accountId }, include: { cycle: true }, orderBy: { submittedAt: 'desc' } });
    return applications.map((application) => this.normalizeApplication(application));
  }

  async studentApplications(userId: string) {
    const studentUser = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, email: true, active: true, role: true } });
    if (!studentUser?.active) throw new UnauthorizedException();
    if (studentUser.role !== 'Student') throw new ForbiddenException('Only a signed-in student can view their application status.');
    const applications = await this.prisma.admissionApplication.findMany({
      where: { institutionId: studentUser.institutionId, email: { equals: studentUser.email, mode: 'insensitive' } },
      include: { cycle: true }, orderBy: { submittedAt: 'desc' },
    });
    return { applications: applications.map((application) => this.normalizeApplication(application)) };
  }

  async exchangeAcceptedApplicantSession(accountId: string, requestedInstitutionId?: unknown) {
    const account = await this.prisma.applicantAccount.findUnique({ where: { id: accountId }, select: { email: true, name: true, passwordHash: true } });
    if (!account) throw new UnauthorizedException('Applicant account not found.');
    const accepted = await this.prisma.admissionApplication.findMany({
      where: { applicantAccountId: accountId, email: { equals: account.email, mode: 'insensitive' }, status: 'ACCEPTED' },
      select: { id: true, institutionId: true, name: true, email: true, phone: true, programme: true, cycle: { select: { academicSession: true, programmeType: true } }, institution: { select: { name: true } } },
      orderBy: { updatedAt: 'desc' },
    });
    const institutionIds = [...new Set(accepted.map((application) => application.institutionId))];
    if (!institutionIds.length) throw new ForbiddenException('Your admission has not been accepted yet. You can continue tracking your application in the applicant portal.');
    if (requestedInstitutionId !== undefined && (typeof requestedInstitutionId !== 'string' || !institutionIds.includes(requestedInstitutionId))) throw new BadRequestException('Choose one of the institutions where your admission has been accepted.');
    if (institutionIds.length > 1 && requestedInstitutionId === undefined) return { institutions: accepted.filter((application, index, rows) => rows.findIndex((row) => row.institutionId === application.institutionId) === index).map((application) => ({ id: application.institutionId, name: application.institution.name })) };
    const institutionId = typeof requestedInstitutionId === 'string' ? requestedInstitutionId : institutionIds[0];
    const admission = accepted.find((application) => application.institutionId === institutionId);
    if (!admission) throw new ConflictException('The accepted application could not be loaded. Contact your institution.');
    const studentUser = await this.prisma.$transaction(async (tx) => {
      const userCandidates = await tx.user.findMany({ where: { institutionId: admission.institutionId, email: { equals: account.email, mode: 'insensitive' } }, take: 2 });
      if (userCandidates.length > 1) throw new ConflictException('Multiple institution accounts use this email. Contact your institution to resolve the duplicate accounts.');
      let user = userCandidates[0] ?? null;
      if (user && (user.role !== 'Student' || !user.active)) throw new ConflictException('A non-student or inactive account already uses this email at the institution. Contact your institution to resolve the account.');
      if (!user) user = await tx.user.create({ data: { institutionId: admission.institutionId, email: account.email, name: admission.name || account.name, passwordHash: account.passwordHash, role: 'Student', active: true } });
      else if (user.email !== account.email) user = await tx.user.update({ where: { id: user.id }, data: { email: account.email } });
      const studentCandidates = await tx.student.findMany({ where: { institutionId: admission.institutionId, email: { equals: account.email, mode: 'insensitive' } }, take: 2 });
      if (studentCandidates.length > 1) throw new ConflictException('Multiple student records use this email. Contact your institution to resolve the duplicate records.');
      let student = studentCandidates[0] ?? null;
      if (student && student.email !== account.email) student = await tx.student.update({ where: { id: student.id }, data: { email: account.email } });
      if (!student) {
        const institution = await tx.institution.findUnique({ where: { id: admission.institutionId }, select: { timezone: true } });
        const year = new Intl.DateTimeFormat('en', { timeZone: institution?.timezone ?? 'Africa/Lagos', year: 'numeric' }).format(new Date());
        const academicConfig = await tx.institutionAcademicConfig.findUnique({ where: { institutionId: admission.institutionId }, select: { data: true } });
        const structure = academicConfig?.data && typeof academicConfig.data === 'object' && !Array.isArray(academicConfig.data) ? academicConfig.data as Record<string, unknown> : {};
        const programmes = Array.isArray(structure.programmes) ? structure.programmes : [];
        const professional = admission.cycle.programmeType === 'Professional' || programmes.some((item) => item && typeof item === 'object' && 'name' in item && item.name === admission.programme && 'type' in item && item.type === 'Professional');
        student = await tx.student.create({ data: {
          institutionId: admission.institutionId, studentNumber: `CES/${year}/${randomBytes(10).toString('hex').toUpperCase()}`,
          name: admission.name, email: account.email, phone: admission.phone, programme: admission.programme,
          level: professional ? null : '100 Level', status: 'PENDING', entrySession: admission.cycle.academicSession,
        } });
        await tx.financeTransaction.updateMany({ where: { institutionId: admission.institutionId, studentId: null, admissionPayment: { applicationId: admission.id } }, data: { studentId: student.id } });
      }
      return user;
    });
    return this.auth.issueAcceptedStudentSession(studentUser.id);
  }

  private applicantCodeHash(email: string, code: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_REFRESH_SECRET')).update(`applicant-verification:${email}:${code}`).digest('hex');
  }
  private matchesApplicantCode(email: string, code: string, expectedHash: string): boolean {
    const provided = Buffer.from(this.applicantCodeHash(email, code), 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  }
  private hashApplicantToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }
  private async issueApplicantSession(account: { id: string; email: string; name: string; passwordHash?: string }, sessionExpiresAt = Date.now() + 24 * 60 * 60_000) {
    const remainingSeconds = Math.floor((sessionExpiresAt - Date.now()) / 1000);
    if (remainingSeconds <= 0) throw new UnauthorizedException('Your 24-hour session has expired. Sign in again to continue.');
    const payload = { sub: account.id, email: account.email, role: 'Applicant', kind: 'applicant', sessionExpiresAt };
    const accessToken = await this.jwt.signAsync(payload, { expiresIn: Math.min(15 * 60, remainingSeconds) });
    const refreshToken = await this.jwt.signAsync(payload, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'), expiresIn: remainingSeconds });
    await this.prisma.applicantAccount.update({ where: { id: account.id }, data: { refreshHash: this.hashApplicantToken(refreshToken) } });
    return { accessToken, refreshToken, sessionExpiresAt: new Date(sessionExpiresAt).toISOString(), user: { id: account.id, email: account.email, name: account.name, role: 'Applicant' } };
  }
  private flutterwaveConfig() {
    const secretKey = this.config.get<string>('FLW_SECRET_KEY')?.trim();
    const secretHash = this.config.get<string>('FLW_SECRET_HASH')?.trim();
    const callbackUrl = this.config.get<string>('FLW_CALLBACK_URL')?.trim();
    if (!secretKey || !secretHash || !callbackUrl) throw new ServiceUnavailableException('Flutterwave payments are not configured. Set FLW_SECRET_KEY, FLW_SECRET_HASH, and FLW_CALLBACK_URL before enabling paid applications.');
    return { secretKey, secretHash, callbackUrl };
  }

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
  private validateSupportingDocument(file: AdmissionDocumentUpload) {
    const extension = file.originalname.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '';
    const isPdf = file.mimetype === 'application/pdf' && extension === '.pdf' && file.buffer.subarray(0, 5).toString() === '%PDF-';
    const isJpeg = file.mimetype === 'image/jpeg' && ['.jpg', '.jpeg'].includes(extension) && file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff;
    const isPng = file.mimetype === 'image/png' && extension === '.png' && file.buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (file.size < 1 || file.size > 10 * 1024 * 1024 || (!isPdf && !isJpeg && !isPng)) throw new BadRequestException('Upload a valid PDF, JPG, or PNG file no larger than 10 MB.');
    return { name: file.originalname.replace(/[\\/\r\n\0]/g, '_').slice(0, 255), contentType: file.mimetype, size: file.size };
  }
  private normalizeCycle(cycle: any) {
    const configuredRequiredFields = Array.isArray(cycle.requiredFields) ? cycle.requiredFields : ['previousSchool', 'qualification'];
    const requiredFields = configuredRequiredFields.filter((field: unknown): field is string => field === 'previousSchool' || field === 'qualification' || field === 'supportingDocument');
    return { id: cycle.id, slug: cycle.slug, title: cycle.title, academicSession: cycle.academicSession, closingDate: this.dateOnly(cycle.closingDate), status: cycle.status === 'OPEN' ? 'Open' : 'Closed', programmeType: ['Academic', 'Professional', 'Mixed'].includes(cycle.programmeType) ? cycle.programmeType : 'Academic', programmes: cycle.programmes, studyModes: cycle.studyModes, requiredFields, feeType: cycle.feeType, feeAmount: cycle.feeAmount, currency: cycle.currency };
  }
  private normalizeApplication(application: any) {
    const cycleRequiredFields = Array.isArray(application.cycle?.requiredFields) ? application.cycle.requiredFields as string[] : [];
    const requiredFields = cycleRequiredFields.filter((field) => field === 'previousSchool' || field === 'qualification' || field === 'supportingDocument');
    return { id: application.applicationNumber, name: application.name, email: application.email, phone: application.phone, programme: application.programme, studyMode: application.studyMode, previousSchool: application.previousSchool, qualification: application.qualification, supportingDocument: application.supportingDocumentKey && application.supportingDocumentName ? { fileName: application.supportingDocumentName, size: application.supportingDocumentSize ?? 0 } : null, supportingDocumentRequired: requiredFields.includes('supportingDocument'), requiredFields, submitted: new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }).format(application.submittedAt), status: ({ PAYMENT_REQUIRED: 'Payment required', UNDER_REVIEW: 'Under review', OFFER_ISSUED: 'Offer issued', ACCEPTED: 'Accepted', DOCUMENTS_NEEDED: 'Documents needed', DECLINED: 'Declined' } as Record<string, string>)[application.status] ?? 'Under review', feeStatus: ({ NOT_REQUIRED: 'Not required', PENDING: 'Pending', PAID: 'Paid' } as Record<string, string>)[application.feeStatus] ?? 'Not required', feeAmount: application.feeAmount, currency: application.currency, cycleId: application.cycleId, cycleTitle: application.cycle.title, academicSession: application.cycle.academicSession };
  }

  async dashboard(userId: string, query: { cyclePage?: string; pageSize?: string }) {
    const actor = await this.actor(userId, 'view');
    const cyclePage = Math.max(1, Number.parseInt(query.cyclePage ?? '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize ?? '10', 10) || 10));
    const cycleWhere = { institutionId: actor.institutionId };
    const [cycles, cycleTotal, summary, config] = await Promise.all([
      this.prisma.admissionCycle.findMany({ where: cycleWhere, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (cyclePage - 1) * pageSize, take: pageSize }),
      this.prisma.admissionCycle.count({ where: cycleWhere }),
      this.applicationSummary(actor.institutionId),
      this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } }),
    ]);
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const programmeOptions = Array.isArray(data.programmes) ? data.programmes.flatMap((item) => {
      if (!item || typeof item !== 'object' || !('name' in item) || typeof item.name !== 'string' || !item.name.trim()) return [];
      const value = item as Record<string, unknown>;
      if (value.type === 'Professional' && (!Number.isInteger(value.durationValue) || Number(value.durationValue) < 1 || Number(value.durationValue) > 120 || !['Weeks', 'Months'].includes(String(value.durationUnit)))) return [];
      return [{ name: item.name.trim(), type: value.type === 'Professional' ? 'Professional' : 'Academic', ...(value.type === 'Professional' ? { durationValue: Number(value.durationValue), durationUnit: value.durationUnit } : {}) }];
    }) : [];
    const uniqueProgrammeOptions = [...new Map(programmeOptions.map((item) => [item.name, item])).values()].sort((a, b) => a.name.localeCompare(b.name));
    return { cycles: cycles.map((cycle) => this.normalizeCycle(cycle)), cycleTotal, cyclePage, cyclePageSize: pageSize, cycleTotalPages: Math.ceil(cycleTotal / pageSize), summary, programmes: uniqueProgrammeOptions.map((item) => item.name), programmeOptions: uniqueProgrammeOptions };
  }

  async listApplications(userId: string, query: { page?: string; pageSize?: string; search?: string; status?: string }) {
    const actor = await this.actor(userId, 'view');
    const page = Math.max(1, Number.parseInt(query.page ?? '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize ?? '10', 10) || 10));
    const statusMap: Record<string, string> = { 'Payment required': 'PAYMENT_REQUIRED', 'Under review': 'UNDER_REVIEW', 'Offer issued': 'OFFER_ISSUED', Accepted: 'ACCEPTED', 'Documents needed': 'DOCUMENTS_NEEDED', Declined: 'DECLINED' };
    const status = query.status && query.status !== 'All applications' ? statusMap[query.status] : undefined;
    if (query.status && query.status !== 'All applications' && !status) throw new BadRequestException('Choose a valid application status filter.');
    const search = (query.search ?? '').trim().slice(0, 100);
    const where: Prisma.AdmissionApplicationWhereInput = {
      institutionId: actor.institutionId,
      ...(status ? { status } : {}),
      ...(search ? { OR: [
        { applicationNumber: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { programme: { contains: search, mode: 'insensitive' } },
      ] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.admissionApplication.findMany({ where, include: { cycle: true }, orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.admissionApplication.count({ where }),
    ]);
    return { applications: rows.map((item) => this.normalizeApplication(item)), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  private async applicationSummary(institutionId: string) {
    const base = { institutionId };
    const [total, underReview, offers, documents, feesPending] = await Promise.all([
      this.prisma.admissionApplication.count({ where: base }),
      this.prisma.admissionApplication.count({ where: { ...base, status: 'UNDER_REVIEW' } }),
      this.prisma.admissionApplication.count({ where: { ...base, status: 'OFFER_ISSUED' } }),
      this.prisma.admissionApplication.count({ where: { ...base, status: 'DOCUMENTS_NEEDED' } }),
      this.prisma.admissionApplication.count({ where: { ...base, feeStatus: 'PENDING' } }),
    ]);
    return { total, underReview, offers, documents, feesPending };
  }

  async dashboardSummary(userId: string, session: string) {
    const actor = await this.actor(userId, 'view');
    const normalizedSession = typeof session === 'string' && /^\d{4}\/\d{4}$/.test(session) && Number(session.slice(5)) === Number(session.slice(0, 4)) + 1 ? session : undefined;
    const [applications, awaitingReview] = await Promise.all([
      this.prisma.admissionApplication.count({ where: { institutionId: actor.institutionId, ...(normalizedSession ? { cycle: { is: { academicSession: normalizedSession } } } : {}) } }),
      this.prisma.admissionApplication.count({ where: { institutionId: actor.institutionId, status: 'UNDER_REVIEW', ...(normalizedSession ? { cycle: { is: { academicSession: normalizedSession } } } : {}) } }),
    ]);
    return { session: normalizedSession ?? null, applications, awaitingReview };
  }

  async pendingReviewCount(userId: string) {
    const actor = await this.actor(userId, 'view');
    const count = await this.prisma.admissionApplication.count({ where: { institutionId: actor.institutionId, status: 'UNDER_REVIEW' } });
    return { count };
  }

  async searchApplications(userId: string, query: string) {
    const actor = await this.actor(userId, 'view');
    const search = query.trim().slice(0, 100);
    if (search.length < 2) return { applications: [] };
    const rows = await this.prisma.admissionApplication.findMany({
      where: { institutionId: actor.institutionId, OR: [
        { applicationNumber: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { programme: { contains: search, mode: 'insensitive' } },
      ] },
      include: { cycle: true }, orderBy: { submittedAt: 'desc' }, take: 6,
    });
    return { applications: rows.map((row) => this.normalizeApplication(row)) };
  }

  async createCycle(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid application cycle.');
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const academicSession = typeof input.academicSession === 'string' ? input.academicSession.trim() : '';
    const closingDate = typeof input.closingDate === 'string' ? input.closingDate : '';
    const programmes = Array.isArray(input.programmes) ? [...new Set(input.programmes.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))] : [];
    const programmeType = input.programmeType;
    const modes = Array.isArray(input.studyModes) ? [...new Set(input.studyModes)] : [];
    const rawRequiredFields = input.requiredFields === undefined ? [] : input.requiredFields;
    if (!Array.isArray(rawRequiredFields) || rawRequiredFields.some((field) => field !== 'previousSchool' && field !== 'qualification' && field !== 'supportingDocument')) throw new BadRequestException('Choose valid required applicant fields.');
    const requiredFields = [...new Set(rawRequiredFields)];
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
    if (programmeType !== 'Academic' && programmeType !== 'Professional') throw new BadRequestException('Choose Academic or Professional as the application type.');
    const configured = Array.isArray(data.programmes) ? data.programmes.flatMap((item) => {
      if (!item || typeof item !== 'object' || !('name' in item) || typeof item.name !== 'string') return [];
      const value = item as Record<string, unknown>;
      return [{ name: item.name.trim(), type: value.type === 'Professional' ? 'Professional' : 'Academic', durationValue: value.durationValue, durationUnit: value.durationUnit }];
    }) : [];
    const selectedOptions = programmes.map((name) => configured.find((item) => item.name === name));
    if (!programmes.length || selectedOptions.some((item) => !item || item.type !== programmeType)) throw new BadRequestException('Choose programmes matching the selected application type.');
    if (programmeType === 'Professional' && selectedOptions.some((item) => !Number.isInteger(item?.durationValue) || Number(item?.durationValue) < 1 || Number(item?.durationValue) > 120 || !['Weeks', 'Months'].includes(String(item?.durationUnit)))) throw new BadRequestException('Configure a valid duration for every professional programme before creating its application link.');
    if (!modes.length || modes.some((mode) => !studyModes.includes(mode as string))) throw new BadRequestException('Choose at least one supported study mode.');
    if (feeType !== 'Free' && feeType !== 'Paid') throw new BadRequestException('Choose a valid application fee type.');
    if (feeType === 'Paid' && (!Number.isSafeInteger(feeAmount) || (feeAmount as number) <= 0)) throw new BadRequestException('Paid applications need a positive whole-number fee.');
    if (feeType === 'Paid') this.flutterwaveConfig();
    if (feeType === 'Free' && feeAmount !== 0) throw new BadRequestException('Free applications must have a zero fee.');
    const base = `${academicSession.replace('/', '-')}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)}`;
    const slug = `${base}-${randomBytes(16).toString('hex')}`;
    const cycle = await this.prisma.admissionCycle.create({ data: { institutionId: actor.institutionId, slug, title, academicSession, closingDate: new Date(`${closingDate}T00:00:00.000Z`), status: 'OPEN', programmeType, programmes, studyModes: modes, requiredFields, feeType, feeAmount: feeType === 'Paid' ? feeAmount as number : 0, currency: institution.currency } });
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
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.admissionApplication.findFirst({ where: { applicationNumber, institutionId: actor.institutionId }, include: { cycle: true } });
      if (!current) throw new NotFoundException('Admission application not found.');
      if (current.feeStatus === 'PENDING' && status !== 'PAYMENT_REQUIRED') throw new ConflictException('The application fee must be paid before admissions review.');
      const application = await tx.admissionApplication.update({ where: { id: current.id }, data: { status }, include: { cycle: true } });
      if (status === 'ACCEPTED') {
        const institution = await tx.institution.findUnique({ where: { id: actor.institutionId }, select: { name: true, timezone: true } });
        const academicYear = new Intl.DateTimeFormat('en', { timeZone: institution?.timezone ?? 'Africa/Lagos', year: 'numeric' }).format(new Date());
        const studentNumber = `CES/${academicYear}/${randomBytes(10).toString('hex').toUpperCase()}`;
        const email = current.email.trim().toLowerCase();
        const applicantAccount = current.applicantAccountId ? await tx.applicantAccount.findUnique({ where: { id: current.applicantAccountId }, select: { passwordHash: true } }) : null;
        const userCandidates = await tx.user.findMany({ where: { institutionId: actor.institutionId, email: { equals: email, mode: 'insensitive' } }, select: { id: true, email: true, role: true, active: true }, take: 2 });
        if (userCandidates.length > 1) throw new ConflictException('Multiple institution accounts use this email. Resolve the duplicate accounts before accepting this application.');
        const existingUser = userCandidates[0] ?? null;
        if (existingUser && (existingUser.role !== 'Student' || !existingUser.active)) throw new ConflictException('A non-student or inactive account already uses this email at the institution. Resolve the account before accepting this application.');
        if (!existingUser && applicantAccount) await tx.user.create({ data: { institutionId: actor.institutionId, email, name: current.name, passwordHash: applicantAccount.passwordHash, role: 'Student', active: true } });
        else if (existingUser && existingUser.email !== email) await tx.user.update({ where: { id: existingUser.id }, data: { email } });
        const existingStudents = await tx.student.findMany({ where: { institutionId: actor.institutionId, email: { equals: email, mode: 'insensitive' } }, select: { id: true, email: true, name: true, studentNumber: true, programme: true }, take: 2 });
        if (existingStudents.length > 1) throw new ConflictException('Multiple student records use this email. Resolve the duplicate records before accepting this application.');
        let existingStudent = existingStudents[0] ?? null;
        if (existingStudent && existingStudent.email !== email) existingStudent = await tx.student.update({ where: { id: existingStudent.id }, data: { email }, select: { id: true, email: true, name: true, studentNumber: true, programme: true } });
        const academicConfig = await tx.institutionAcademicConfig.findUnique({ where: { institutionId: actor.institutionId }, select: { data: true } });
        const structure = academicConfig?.data && typeof academicConfig.data === 'object' && !Array.isArray(academicConfig.data) ? academicConfig.data as Record<string, unknown> : {};
        const configuredProgrammes = Array.isArray(structure.programmes) ? structure.programmes : [];
        const isProfessionalProgramme = current.cycle.programmeType === 'Professional' || configuredProgrammes.some((item) => item && typeof item === 'object' && 'name' in item && item.name === current.programme && 'type' in item && item.type === 'Professional');
        const student = existingStudent ?? await tx.student.upsert({
          where: { institutionId_email: { institutionId: actor.institutionId, email } },
          create: { institutionId: actor.institutionId, studentNumber, name: current.name, email, phone: current.phone, programme: current.programme, level: isProfessionalProgramme ? null : '100 Level', status: 'PENDING', entrySession: current.cycle.academicSession },
          update: {},
          select: { id: true, name: true, studentNumber: true, programme: true },
        });
        await tx.invitation.deleteMany({ where: { institutionId: actor.institutionId, email: { equals: email, mode: 'insensitive' }, role: 'Student', acceptedAt: null } });
        let studentSetup: { email: string; name: string; studentNumber: string; programme: string; institutionName: string; token: string } | null = null;
        if (!applicantAccount) {
          const token = randomBytes(32).toString('hex');
          await tx.invitation.create({ data: { institutionId: actor.institutionId, inviterId: actor.id, email, role: 'Student', tokenHash: this.hashApplicantToken(token), expiresAt: new Date(Date.now() + institutionInvitationLifetimeMs) } });
          studentSetup = { email, name: student.name, studentNumber: student.studentNumber, programme: student.programme, institutionName: institution?.name ?? 'your institution', token };
        }
        await tx.financeTransaction.updateMany({ where: { institutionId: actor.institutionId, studentId: null, admissionPayment: { applicationId: current.id } }, data: { studentId: student.id } });
        return { application, studentSetup };
      }
      return { application, studentSetup: null };
    });
    if (result.studentSetup) {
      try {
        const setup = result.studentSetup;
        await this.email.sendStudentWelcome(setup.email, setup.institutionName, setup.name, setup.studentNumber, setup.programme, setup.token);
      } catch (error) {
        this.logger.error(`Application ${applicationNumber} was accepted but the student setup email failed: ${error instanceof Error ? error.message : String(error)}`);
        throw new ServiceUnavailableException('The application was accepted, but the student setup email could not be sent. Resend the student invitation from Administration.');
      }
    }
    return this.normalizeApplication(result.application);
  }

  async publicCycle(slug: string) {
    const cycle = await this.prisma.admissionCycle.findUnique({ where: { slug }, include: { institution: { select: { timezone: true, name: true } } } });
    if (!cycle) throw new NotFoundException('This application link is unavailable.');
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: cycle.institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const configured = Array.isArray(data.programmes) ? data.programmes : [];
    const programmeOptions = (cycle.programmes as string[]).flatMap((name) => {
      const item = configured.find((candidate) => candidate && typeof candidate === 'object' && 'name' in candidate && candidate.name === name);
      if (!item || typeof item !== 'object') return [];
      const value = item as Record<string, unknown>;
      return [{ name, type: value.type === 'Professional' ? 'Professional' : 'Academic', ...(value.type === 'Professional' ? { durationValue: value.durationValue, durationUnit: value.durationUnit } : {}) }];
    });
    return { ...this.normalizeCycle(cycle), programmeOptions, isOpen: cycle.status === 'OPEN' && this.dateOnly(cycle.closingDate) >= this.today(cycle.institution.timezone), institutionName: cycle.institution.name };
  }

  async submitPublicApplication(slug: string, input: Record<string, unknown>, applicantAccountId: string, file?: AdmissionDocumentUpload) {
    const cycle = await this.prisma.admissionCycle.findUnique({ where: { slug }, include: { institution: { select: { timezone: true } } } });
    if (!cycle || cycle.status !== 'OPEN' || this.dateOnly(cycle.closingDate) < this.today(cycle.institution.timezone)) throw new BadRequestException('This application cycle is closed.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide valid application details.');
    const applicantAccount = await this.prisma.applicantAccount.findUnique({ where: { id: applicantAccountId }, select: { id: true, email: true, name: true, emailVerifiedAt: true } });
    if (!applicantAccount?.emailVerifiedAt) throw new UnauthorizedException('Verify your applicant account before submitting an application.');
    const name = applicantAccount.name;
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
    const programme = typeof input.programme === 'string' ? input.programme.trim() : '';
    const studyMode = input.studyMode;
    const previousSchool = typeof input.previousSchool === 'string' ? input.previousSchool.trim() : '';
    const qualification = typeof input.qualification === 'string' ? input.qualification.trim() : '';
    if (name.length < 3 || name.length > 120) throw new BadRequestException('Enter a full name between 3 and 120 characters.');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    if (email !== applicantAccount.email) throw new ForbiddenException('Apply using the email address on your verified applicant account.');

    if (phone.length < 7 || phone.length > 40) throw new BadRequestException('Enter a valid phone number.');
    if (!(cycle.programmes as string[]).includes(programme)) throw new BadRequestException('Choose a programme available in this application cycle.');
    const configured = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: cycle.institutionId }, select: { data: true } });
    const configuredData = configured?.data && typeof configured.data === 'object' && !Array.isArray(configured.data) ? configured.data as Record<string, unknown> : {};
    const selectedProgramme = Array.isArray(configuredData.programmes) ? configuredData.programmes.find((item) => item && typeof item === 'object' && 'name' in item && item.name === programme) as Record<string, unknown> | undefined : undefined;
    const selectedType = selectedProgramme?.type === 'Professional' ? 'Professional' : 'Academic';
    if (cycle.programmeType !== 'Mixed' && selectedType !== cycle.programmeType) throw new BadRequestException('This programme no longer matches the application type. Contact the institution.');
    if (!(cycle.studyModes as string[]).includes(studyMode as string)) throw new BadRequestException('Choose an available study mode.');
    const requiredFields = Array.isArray(cycle.requiredFields) ? cycle.requiredFields as string[] : ['previousSchool', 'qualification'];
    const validField = (value: string, required: boolean) => value.length <= 180 && (required ? value.length >= 2 : value.length === 0 || value.length >= 2);
    if (!validField(previousSchool, requiredFields.includes('previousSchool')) || !validField(qualification, requiredFields.includes('qualification'))) throw new BadRequestException('Complete the required applicant fields. Optional fields may be left blank.');
    const documentRequired = requiredFields.includes('supportingDocument');
    if (documentRequired && !file?.buffer?.length) throw new BadRequestException('Upload the supporting document required by this application.');
    if (!documentRequired && file) throw new BadRequestException('This application does not accept a supporting document.');
    let document: { key: string; name: string; contentType: string; size: number } | undefined;
    if (file) {
      document = { key: `admission-documents/${cycle.institutionId}/${randomUUID()}`, ...this.validateSupportingDocument(file) };
      await this.storage.upload(document.key, file.buffer, file.mimetype);
    }
    const year = cycle.academicSession.slice(-2);
    const applicationNumber = `APP/${year}/${randomBytes(12).toString('hex').toUpperCase()}`;
    const feePending = cycle.feeType === 'Paid';
    try {
      const application = await this.prisma.admissionApplication.create({ data: { institutionId: cycle.institutionId, cycleId: cycle.id, applicantAccountId: applicantAccount.id, applicationNumber, name, email, phone, programme, studyMode: studyMode as string, previousSchool, qualification, ...(document ? { supportingDocumentKey: document.key, supportingDocumentName: document.name, supportingDocumentContentType: document.contentType, supportingDocumentSize: document.size } : {}), status: feePending ? 'PAYMENT_REQUIRED' : 'UNDER_REVIEW', feeStatus: feePending ? 'PENDING' : 'NOT_REQUIRED', feeAmount: cycle.feeAmount, currency: cycle.currency }, include: { cycle: true } });
      return this.normalizeApplication(application);
    } catch (error) {
      if (document) await this.storage.delete(document.key).catch((cleanupError: unknown) => this.logger.error('Could not remove an unlinked application upload', cleanupError));
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('An application already exists for this email and cycle. Contact admissions if you need help.');
      throw error;
    }
  }

  async downloadApplicationDocument(userId: string, applicationNumber: string) {
    const actor = await this.actor(userId, 'view');
    const application = await this.prisma.admissionApplication.findFirst({ where: { institutionId: actor.institutionId, applicationNumber }, select: { supportingDocumentKey: true, supportingDocumentName: true, supportingDocumentContentType: true } });
    if (!application?.supportingDocumentKey || !application.supportingDocumentName || !application.supportingDocumentContentType) throw new NotFoundException('No supporting document is attached to this application.');
    const object = await this.storage.download(application.supportingDocumentKey);
    return { body: object.Body as NodeJS.ReadableStream | undefined, fileName: application.supportingDocumentName, contentType: application.supportingDocumentContentType };
  }

  async downloadApplicantApplicationDocument(accountId: string, applicationNumber: string) {
    const application = await this.prisma.admissionApplication.findFirst({ where: { applicationNumber, applicantAccountId: accountId }, select: { supportingDocumentKey: true, supportingDocumentName: true, supportingDocumentContentType: true } });
    if (!application?.supportingDocumentKey || !application.supportingDocumentName || !application.supportingDocumentContentType) throw new NotFoundException('No document is attached to this application.');
    const object = await this.storage.download(application.supportingDocumentKey);
    return { body: object.Body as NodeJS.ReadableStream | undefined, fileName: application.supportingDocumentName, contentType: application.supportingDocumentContentType };
  }

  async uploadRequestedApplicantDocument(accountId: string, applicationNumber: string, file?: AdmissionDocumentUpload) {
    if (!/^[A-Z0-9/\-]{12,80}$/i.test(applicationNumber)) throw new BadRequestException('Choose a valid application reference.');
    if (!file?.buffer?.length) throw new BadRequestException('Choose the requested document to upload.');
    const current = await this.prisma.admissionApplication.findFirst({ where: { applicationNumber, applicantAccountId: accountId }, select: { id: true, status: true, institutionId: true, supportingDocumentKey: true } });
    if (!current) throw new NotFoundException('Application not found.');
    if (current.status !== 'DOCUMENTS_NEEDED') throw new ConflictException('Admissions has not requested a document for this application.');
    const metadata = this.validateSupportingDocument(file);
    const fileKey = `admission-documents/${current.institutionId}/${randomUUID()}`;
    await this.storage.upload(fileKey, file.buffer, metadata.contentType);
    let application;
    try {
      application = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.admissionApplication.updateMany({ where: { id: current.id, applicantAccountId: accountId, status: 'DOCUMENTS_NEEDED' }, data: { supportingDocumentKey: fileKey, supportingDocumentName: metadata.name, supportingDocumentContentType: metadata.contentType, supportingDocumentSize: metadata.size, status: 'UNDER_REVIEW' } });
        if (updated.count !== 1) throw new ConflictException('The application status changed before the document was saved. Refresh your applications and try again.');
        return tx.admissionApplication.findUniqueOrThrow({ where: { id: current.id }, include: { cycle: true } });
      });
    } catch (error) {
      await this.storage.delete(fileKey).catch((cleanupError: unknown) => this.logger.error('Could not remove an unlinked requested application upload', cleanupError));
      throw error;
    }
    if (current.supportingDocumentKey) await this.storage.delete(current.supportingDocumentKey).catch((cleanupError: unknown) => this.logger.error('Could not remove the replaced application upload', cleanupError));
    return this.normalizeApplication(application);
  }

  async application(userId: string, applicationNumber: string) {
    const actor = await this.actor(userId, 'view');
    const application = await this.prisma.admissionApplication.findFirst({ where: { institutionId: actor.institutionId, applicationNumber }, include: { cycle: true } });
    if (!application) throw new NotFoundException('Admission application not found.');
    return this.normalizeApplication(application);
  }

  async publicApplicationLookup(input: Record<string, unknown>) {
    const applicationNumber = typeof input?.applicationNumber === 'string' ? input.applicationNumber.trim() : '';
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (applicationNumber.length < 12 || applicationNumber.length > 80 || !/^[A-Z0-9/\-]+$/i.test(applicationNumber)) throw new BadRequestException('Enter a valid application reference.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter the email address used for the application.');
    const application = await this.prisma.admissionApplication.findFirst({ where: { applicationNumber, email }, include: { cycle: true } });
    if (!application) throw new NotFoundException('No application matches that reference and email address.');
    const result = this.normalizeApplication(application);
    return { id: result.id, status: result.status, feeStatus: result.feeStatus };
  }

  async startPublicApplicationPayment(applicationNumber: string, input: Record<string, unknown>) {
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter the email address used for this application.');
    const application = await this.prisma.admissionApplication.findFirst({ where: { applicationNumber, email }, include: { cycle: true } });
    if (!application) throw new NotFoundException('Application not found. Check the application reference and email address.');
    if (application.feeStatus !== 'PENDING' || application.feeAmount <= 0) throw new ConflictException('This application does not have an outstanding application fee.');
    const existingPayment = await this.prisma.admissionPayment.findUnique({ where: { applicationId: application.id } });
    if (existingPayment?.status === 'PAID') throw new ConflictException('This application fee has already been paid.');
    if (existingPayment?.status === 'PENDING') return { checkoutUrl: existingPayment.checkoutUrl };
    const { secretKey, callbackUrl } = this.flutterwaveConfig();
    const transactionReference = `APPFEE-${randomBytes(16).toString('hex').toUpperCase()}`;
    let response: Response;
    try {
      response = await fetch('https://api.flutterwave.com/v3/payments', {
        method: 'POST', headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tx_ref: transactionReference, amount: application.feeAmount, currency: application.currency, redirect_url: callbackUrl, customer: { email: application.email, name: application.name, phone_number: application.phone }, customizations: { title: application.cycle.title, description: `Application fee for ${application.applicationNumber}` }, meta: { applicationNumber: application.applicationNumber } }),
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      this.logger.error(`Flutterwave checkout request failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new ServiceUnavailableException('Flutterwave checkout is temporarily unavailable. Please try again later.');
    }
    const result = await response.json().catch(() => null) as { status?: string; data?: { link?: string } } | null;
    if (!response.ok || result?.status !== 'success' || typeof result.data?.link !== 'string' || !result.data.link.startsWith('https://checkout.flutterwave.com/')) {
      this.logger.error(`Flutterwave checkout returned HTTP ${response.status} or an invalid checkout link.`);
      throw new ServiceUnavailableException('Flutterwave could not create a secure checkout session. Please try again later.');
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        const payment = await tx.admissionPayment.create({ data: { institutionId: application.institutionId, applicationId: application.id, transactionReference, checkoutUrl: result.data!.link!, amount: application.feeAmount, currency: application.currency, status: 'PENDING' } });
        await tx.financeTransaction.create({ data: { institutionId: application.institutionId, admissionPaymentId: payment.id, transactionReference, provider: 'FLUTTERWAVE', method: 'FLUTTERWAVE', purpose: `Application fee · ${application.applicationNumber}`, amount: application.feeAmount, currency: application.currency, status: 'PENDING', academicSession: application.cycle.academicSession } });
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
        const racedPayment = await this.prisma.admissionPayment.findUnique({ where: { applicationId: application.id } });
        if (racedPayment?.status === 'PENDING') return { checkoutUrl: racedPayment.checkoutUrl };
      }
      throw error;
    }
    return { checkoutUrl: result.data.link };
  }

  private async verifyAndApplyPayment(transactionReference: string, transactionId: string) {
    const payment = await this.prisma.admissionPayment.findUnique({ where: { transactionReference }, include: { application: { include: { cycle: true } } } });
    if (!payment) throw new NotFoundException('Payment reference not found.');
    if (payment.status === 'PAID') {
      if (payment.providerTransactionId !== transactionId) throw new ConflictException('This application fee was confirmed with a different transaction.');
      return this.publicApplicationPaymentStatus(payment.application.applicationNumber);
    }
    const { secretKey } = this.flutterwaveConfig();
    let response: Response;
    try {
      response = await fetch(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(transactionId)}/verify`, { headers: { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    } catch (error) {
      this.logger.error(`Flutterwave verification request failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new ServiceUnavailableException('Could not verify the payment with Flutterwave.');
    }
    const result = await response.json().catch(() => null) as { status?: string; data?: { id?: number; tx_ref?: string; status?: string; amount?: number; currency?: string } } | null;
    const transaction = result?.data;
    if (!response.ok || result?.status !== 'success' || String(transaction?.id) !== transactionId || transaction?.status !== 'successful' || transaction.tx_ref !== payment.transactionReference || transaction.currency?.toUpperCase() !== payment.currency.toUpperCase() || transaction.amount !== payment.amount) {
      throw new ConflictException('Flutterwave has not confirmed a matching payment for this application.');
    }
    await this.prisma.$transaction(async (tx) => {
      const currentPayment = await tx.admissionPayment.findUnique({ where: { id: payment.id } });
      if (currentPayment?.status === 'PAID') return;
      await tx.admissionPayment.update({ where: { id: payment.id }, data: { status: 'PAID', providerTransactionId: transactionId } });
      await tx.admissionApplication.update({ where: { id: payment.applicationId }, data: { feeStatus: 'PAID', status: payment.application.status === 'PAYMENT_REQUIRED' ? 'UNDER_REVIEW' : payment.application.status } });
      const institution = await tx.institution.findUnique({ where: { id: payment.institutionId }, select: { name: true, legalName: true, registrationNumber: true, contactEmail: true, phone: true, website: true, addressLine1: true, addressLine2: true, city: true, state: true, country: true, timezone: true } });
      const receiptNumber = `RCP-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(5).toString('hex').toUpperCase()}`;
      const receivedAt = new Date();
      const amount = Number(payment.amount);
      const receiptData = {
        schemaVersion: 1, receiptNumber, transactionReference: payment.transactionReference, status: 'SUCCESSFUL',
        issuedAt: receivedAt.toISOString(), receivedAt: receivedAt.toISOString(), timezone: institution?.timezone ?? 'Africa/Lagos',
        institution: { name: institution?.legalName || institution?.name || 'Institution', legalName: institution?.legalName ?? null, registrationNumber: institution?.registrationNumber ?? null, email: institution?.contactEmail ?? null, phone: institution?.phone ?? null, website: institution?.website ?? null, address: [institution?.addressLine1, institution?.addressLine2, institution?.city, institution?.state, institution?.country].filter(Boolean).join(', ') },
        payer: { name: payment.application.name, email: payment.application.email, phone: payment.application.phone, applicationNumber: payment.application.applicationNumber, programme: payment.application.programme },
        payment: { description: `Application fee · ${payment.application.cycle.title}`, amount, currency: payment.currency, method: 'FLUTTERWAVE', provider: 'FLUTTERWAVE', providerReference: payment.transactionReference, providerTransactionId: transactionId, academicSession: payment.application.cycle.academicSession, notes: null },
        invoice: null, totals: { subtotal: amount, discount: 0, tax: 0, fees: 0, total: amount, amountReceived: amount, balanceDueAfterPayment: 0 }, capturedBy: 'Flutterwave',
      };
      const financeRecord = await tx.financeTransaction.findUnique({ where: { admissionPaymentId: payment.id }, select: { id: true } });
      if (financeRecord) {
        await tx.financeTransaction.update({ where: { id: financeRecord.id }, data: { receiptNumber, providerTransactionId: transactionId, status: 'SUCCESSFUL', receivedAt, receiptData } });
      } else {
        await tx.financeTransaction.create({ data: { institutionId: payment.institutionId, admissionPaymentId: payment.id, transactionReference: payment.transactionReference, receiptNumber, providerTransactionId: transactionId, provider: 'FLUTTERWAVE', method: 'FLUTTERWAVE', purpose: `Application fee · ${payment.application.applicationNumber}`, amount, currency: payment.currency, status: 'SUCCESSFUL', academicSession: payment.application.cycle.academicSession, receivedAt, receiptData } });
      }
    });
    return this.publicApplicationPaymentStatus(payment.application.applicationNumber);
  }

  async handlePublicPaymentCallback(query: Record<string, string>) {
    const reference = query.tx_ref ?? '';
    const status = query.status ?? '';
    let result = 'pending';
    if (status === 'successful' && reference && /^\d+$/.test(query.transaction_id ?? '')) {
      try {
        await this.verifyAndApplyPayment(reference, query.transaction_id!);
        result = 'success';
      } catch (error) {
        if (error instanceof ServiceUnavailableException) throw error;
        this.logger.warn(`Flutterwave callback could not verify payment reference ${reference}.`);
        result = 'failed';
      }
    } else if (status === 'cancelled' || status === 'failed') result = 'failed';
    const payment = reference ? await this.prisma.admissionPayment.findUnique({ where: { transactionReference: reference }, select: { application: { select: { applicationNumber: true } } } }) : null;
    return this.paymentResultUrl(payment?.application.applicationNumber ?? '', result);
  }

  private paymentResultUrl(applicationNumber: string, result: string) {
    const origins = this.config.get<string[]>('frontendOrigins') ?? ['https://cesmas.onrender.com'];
    const url = new URL('/apply/payment-result', origins[0] ?? 'https://cesmas.onrender.com');
    if (applicationNumber) url.searchParams.set('reference', applicationNumber);
    url.searchParams.set('result', result);
    return url.toString();
  }

  async handleFlutterwaveWebhook(signature: string | undefined, body: Record<string, unknown>) {
    const { secretHash } = this.flutterwaveConfig();
    const received = typeof signature === 'string' ? Buffer.from(signature) : Buffer.alloc(0);
    const expected = Buffer.from(secretHash);
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new UnauthorizedException('Invalid Flutterwave webhook signature.');
    const data = body && typeof body.data === 'object' && body.data !== null ? body.data as Record<string, unknown> : {};
    const reference = typeof data.tx_ref === 'string' ? data.tx_ref : '';
    const transactionId = typeof data.id === 'number' || typeof data.id === 'string' ? String(data.id) : '';
    if (body.event !== 'charge.completed' && data.status !== 'successful') return { received: true };
    if (!reference || !/^\d+$/.test(transactionId)) throw new BadRequestException('Invalid Flutterwave payment event.');
    await this.verifyAndApplyPayment(reference, transactionId);
    return { received: true };
  }

  async publicApplicationPaymentStatus(applicationNumber: string) {
    const application = await this.prisma.admissionApplication.findUnique({ where: { applicationNumber }, select: { applicationNumber: true, status: true, feeStatus: true, feeAmount: true, currency: true } });
    if (!application) throw new NotFoundException('Application not found.');
    return { id: application.applicationNumber, status: ({ PAYMENT_REQUIRED: 'Payment required', UNDER_REVIEW: 'Under review', OFFER_ISSUED: 'Offer issued', ACCEPTED: 'Accepted', DOCUMENTS_NEEDED: 'Documents needed', DECLINED: 'Declined' } as Record<string, string>)[application.status] ?? 'Under review', feeStatus: ({ NOT_REQUIRED: 'Not required', PENDING: 'Pending', PAID: 'Paid' } as Record<string, string>)[application.feeStatus] ?? 'Not required', feeAmount: application.feeAmount, currency: application.currency };
  }
}
