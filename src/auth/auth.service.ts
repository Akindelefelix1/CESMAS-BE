import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { OnboardInstitutionDto } from './onboard.dto';
import type { ResendInstitutionVerificationDto, VerifyInstitutionEmailDto } from './verify-institution-email.dto';
import type { UpdateProfileDto } from './update-profile.dto';
import { isDisposableEmail } from './disposable-email';
import { EmailService } from './email.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  async login(email: string, password: string) {
    const candidates = await this.prisma.user.findMany({
      where: {
        email: email.trim().toLowerCase(),
        active: true,
      },
      include: { institution: true },
    });
    const matches = [];
    for (const candidate of candidates) if (await argon2.verify(candidate.passwordHash, password)) matches.push(candidate);
    if (matches.length === 0) throw new UnauthorizedException('Invalid email or password');
    if (matches.length > 1) throw new BadRequestException('This email and password match more than one institution account. Contact CESMAS support for help signing in.');
    const user = matches[0];
    if (!user) throw new UnauthorizedException('Invalid email or password');
    const session = await this.issue(user);
    if (user.loginEmailAlerts) void this.sendLoginAlert(user.id, user.email, user.name, user.institution.name);
    return session;
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { institution: { select: { name: true } } } });
    if (!user || !user.active) throw new UnauthorizedException();
    return this.profileResponse(user);
  }

  async getAcademicStructure(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, name: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId: user.institutionId } });
    const data = (config?.data ?? { units: [], departments: [], programmes: [], tutorAssignments: [] }) as Record<string, unknown>;
    const assignments = Array.isArray(data.tutorAssignments) ? data.tutorAssignments : [];
    const canViewAssignments = ['Institution Administrator', 'Registrar'].includes(user.role);
    const tutorAssignments = canViewAssignments ? assignments : user.role === 'Class Tutor'
      ? assignments.filter((assignment) => Boolean(assignment && typeof assignment === 'object' && 'tutorName' in assignment && typeof assignment.tutorName === 'string' && assignment.tutorName.trim().toLowerCase() === user.name.trim().toLowerCase()))
      : [];
    return { ...data, tutorAssignments };
  }

  async updateAcademicStructure(userId: string, input: unknown) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { institutionId: true, active: true, role: true } });
    if (!user?.active) throw new UnauthorizedException();
    if (!['Institution Administrator', 'Registrar'].includes(user.role)) throw new ForbiddenException('You do not have permission to manage academic structure.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Academic structure must be an object.');
    const data = input as Record<string, unknown>;
    const keys = ['units', 'departments', 'programmes', 'tutorAssignments'] as const;
    for (const key of keys) {
      if (data[key] !== undefined && !Array.isArray(data[key])) throw new BadRequestException(`${key} must be a list.`);
      const maximum = key === 'departments' || key === 'programmes' ? 5000 : key === 'units' ? 500 : 1000;
      if (Array.isArray(data[key]) && data[key].length > maximum) throw new BadRequestException(`${key} cannot contain more than ${maximum} records.`);
    }
    const units = (data.units ?? []) as unknown[];
    const departments = (data.departments ?? []) as unknown[];
    const programmes = (data.programmes ?? []) as unknown[];
    const assignments = (data.tutorAssignments ?? []) as unknown[];
    const rows = (values: unknown[], key: string, required: string[]) => values.map((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException(`${key}[${index}] must be an object.`);
      const row = value as Record<string, unknown>;
      for (const field of required) if (typeof row[field] !== 'string' || !(row[field] as string).trim() || (row[field] as string).length > 200) throw new BadRequestException(`${key}[${index}].${field} must be a non-empty string of at most 200 characters.`);
      return row;
    });
    const unitRows = rows(units, 'units', ['id', 'name', 'type']);
    const departmentRows = rows(departments, 'departments', ['id', 'name']);
    const programmeRows = rows(programmes, 'programmes', ['id', 'name']);
    const assignmentRows = rows(assignments, 'tutorAssignments', ['tutorName']);
    const uniqueNames = (records: Record<string, unknown>[], key: string) => {
      const names = records.map((row) => String(row.name).trim().toLowerCase());
      if (new Set(names).size !== names.length) throw new BadRequestException(`${key} names must be unique.`);
    };
    uniqueNames(unitRows, 'units'); uniqueNames(departmentRows, 'departments'); uniqueNames(programmeRows, 'programmes');
    const uniqueIds = (records: Record<string, unknown>[], key: string) => {
      const ids = records.map((row) => row.id);
      if (new Set(ids).size !== ids.length) throw new BadRequestException(`${key} record IDs must be unique.`);
    };
    uniqueIds(unitRows, 'units'); uniqueIds(departmentRows, 'departments'); uniqueIds(programmeRows, 'programmes');
    const unitIds = new Set(unitRows.map((row) => row.id));
    const departmentIds = new Set(departmentRows.map((row) => row.id));
    const programmeNames = new Set(programmeRows.map((row) => String(row.name).trim().toLowerCase()));
    const tutorNames = assignmentRows.map((row) => String(row.tutorName).trim().toLowerCase());
    if (new Set(tutorNames).size !== tutorNames.length) throw new BadRequestException('Tutor assignments must have unique tutor names.');
    for (const [key, records, fields, allowed] of [
      ['units', unitRows, ['parentUnitId'], unitIds],
      ['departments', departmentRows, ['unitId'], unitIds],
      ['programmes', programmeRows, ['unitId', 'departmentId'], undefined],
    ] as const) for (const row of records) for (const field of fields) {
      const id = row[field];
      if (id !== undefined && id !== null && id !== '' && (!(typeof id === 'string') || (allowed && !allowed.has(id)) || (field === 'departmentId' && !departmentIds.has(id)))) throw new BadRequestException(`${key}.${field} refers to an unknown record.`);
      if (field === 'parentUnitId' && id === row.id) throw new BadRequestException('An organizational unit cannot be its own parent.');
    }
    for (const unit of unitRows) {
      const seen = new Set([unit.id]);
      let parentId = unit.parentUnitId;
      while (typeof parentId === 'string') {
        if (seen.has(parentId)) throw new BadRequestException('Organizational unit parent relationships cannot contain a cycle.');
        seen.add(parentId);
        parentId = unitRows.find((candidate) => candidate.id === parentId)?.parentUnitId;
      }
    }
    for (const programme of programmeRows) if (programme.departmentId && programme.unitId) throw new BadRequestException('A programme can belong to a department or a unit, not both.');
    for (const [index, row] of assignmentRows.entries()) {
      if (!Array.isArray(row.programmes) || row.programmes.some((name) => typeof name !== 'string' || !name.trim() || name.length > 200)) throw new BadRequestException(`tutorAssignments[${index}].programmes must be a list of programme names.`);
      if (new Set((row.programmes as string[]).map((name) => name.trim().toLowerCase())).size !== (row.programmes as string[]).length || (row.programmes as string[]).some((name) => !programmeNames.has(name.trim().toLowerCase()))) throw new BadRequestException(`tutorAssignments[${index}].programmes must reference unique existing programmes.`);
      if (row.fixedLectureTimes !== undefined && !Array.isArray(row.fixedLectureTimes)) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes must be a list.`);
      const slots = (row.fixedLectureTimes ?? []) as unknown[];
      for (const [slotIndex, slot] of slots.entries()) {
        if (!slot || typeof slot !== 'object' || Array.isArray(slot)) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes[${slotIndex}] must be an object.`);
        const lecture = slot as Record<string, unknown>;
        for (const field of ['id', 'title', 'programme', 'cohort', 'day', 'startTime', 'endTime', 'location']) if (typeof lecture[field] !== 'string' || !(lecture[field] as string).trim() || (lecture[field] as string).length > 200) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes[${slotIndex}].${field} must be a non-empty string of at most 200 characters.`);
        if (!programmeNames.has((lecture.programme as string).trim().toLowerCase()) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(lecture.startTime as string) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(lecture.endTime as string) || (lecture.endTime as string) <= (lecture.startTime as string)) throw new BadRequestException(`tutorAssignments[${index}].fixedLectureTimes[${slotIndex}] has an invalid programme or time range.`);
      }
    }
    const json = JSON.parse(JSON.stringify({ units, departments, programmes, tutorAssignments: assignments }));
    return (await this.prisma.institutionAcademicConfig.upsert({ where: { institutionId: user.institutionId }, create: { institutionId: user.institutionId, data: json }, update: { data: json } })).data;
  }

  async updateProfile(userId: string, input: UpdateProfileDto) {
    const name = input.name?.trim();
    if (input.name !== undefined && (name?.length ?? 0) < 2) throw new BadRequestException('Name must contain at least two non-space characters.');
    const data = {
      ...(name !== undefined ? { name } : {}),
      ...(input.loginEmailAlerts !== undefined ? { loginEmailAlerts: input.loginEmailAlerts } : {}),
    };
    if (Object.keys(data).length === 0) throw new BadRequestException('Provide a profile field to update.');
    const updated = await this.prisma.user.updateMany({ where: { id: userId, active: true }, data });
    if (updated.count !== 1) throw new UnauthorizedException();
    return this.getProfile(userId);
  }

  async unsubscribeLoginAlerts(token: string) {
    const [userId, signature] = token.split('.');
    if (!userId || !signature || !/^[0-9a-f-]{36}$/i.test(userId)) throw new BadRequestException('This login-alert link is invalid.');
    const expected = Buffer.from(this.loginAlertUnsubscribeSignature(userId), 'hex');
    let supplied: Buffer;
    try { supplied = Buffer.from(signature, 'hex'); } catch { throw new BadRequestException('This login-alert link is invalid.'); }
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) throw new BadRequestException('This login-alert link is invalid.');
    const updated = await this.prisma.user.updateMany({ where: { id: userId }, data: { loginEmailAlerts: false } });
    if (updated.count !== 1) throw new BadRequestException('This login-alert link is invalid or expired.');
    return { success: true };
  }

  private profileResponse(user: { id: string; email: string; name: string; role: string; loginEmailAlerts: boolean; institution: { name: string } }) {
    return { id: user.id, email: user.email, name: user.name, role: user.role, institutionName: user.institution.name, loginEmailAlerts: user.loginEmailAlerts };
  }

  private loginAlertUnsubscribeSignature(userId: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_REFRESH_SECRET')).update(`login-alert-unsubscribe:${userId}`).digest('hex');
  }

  private loginAlertUnsubscribeToken(userId: string): string {
    return `${userId}.${this.loginAlertUnsubscribeSignature(userId)}`;
  }

  private async sendLoginAlert(userId: string, email: string, name: string, institutionName: string): Promise<void> {
    try {
      await this.email.sendLoginAlert(email, name, institutionName, this.loginAlertUnsubscribeToken(userId));
    } catch (error) {
      this.logger.warn(`Could not send login alert for user ${userId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async issue(user: { id: string; email: string; name: string; role: string }) {
    const payload = { sub: user.id, email: user.email, role: user.role };
    const accessToken = await this.jwt.signAsync(payload, { expiresIn: '15m' });
    const refreshToken = await this.jwt.signAsync(payload, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'), expiresIn: '7d' });
    await this.prisma.user.update({ where: { id: user.id }, data: { refreshHash: this.hash(refreshToken) } });
    return { accessToken, refreshToken, user: { id: user.id, email: user.email, name: user.name, role: user.role } };
  }

  async refresh(token: string) {
    try {
      const data = await this.jwt.verifyAsync<{ sub: string }>(token, { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET') });
      const user = await this.prisma.user.findUnique({ where: { id: data.sub } });
      if (!user?.active || user.refreshHash !== this.hash(token)) throw new UnauthorizedException();
      return this.issue(user);
    } catch { throw new UnauthorizedException('Refresh token is invalid or expired'); }
  }

  async logout(userId: string) {
    await this.prisma.user.updateMany({ where: { id: userId }, data: { refreshHash: null } });
    return { success: true };
  }

  async bootstrapAdmin() {
    const email = this.config.get<string>('BOOTSTRAP_ADMIN_EMAIL');
    const password = this.config.get<string>('BOOTSTRAP_ADMIN_PASSWORD');
    if (!email || !password) return;
    const key = email.trim().toLowerCase();
    return;
  }

  async onboardInstitution(input: OnboardInstitutionDto) {
    const slug = input.slug.trim().toLowerCase();
    const email = input.ownerEmail.trim().toLowerCase();
    const contactEmail = input.contactEmail.trim().toLowerCase();
    if (isDisposableEmail(email) || isDisposableEmail(contactEmail)) {
      throw new BadRequestException('Disposable email addresses are not allowed for institution onboarding.');
    }
    if (await this.prisma.institution.findUnique({ where: { slug } })) throw new ConflictException('Institution URL is already in use');
    const passwordHash = await argon2.hash(input.ownerPassword);
    const ownerCode = this.createVerificationCode();
    const expiresAt = this.verificationExpiry();
    const result = await this.prisma.$transaction(async (tx) => {
      const institution = await tx.institution.create({ data: { name: input.institutionName.trim(), slug, institutionType: input.institutionType, contactEmail, phone: input.phone.trim(), addressLine1: input.addressLine1.trim(), city: input.city.trim(), state: input.state.trim(), country: input.country.trim(), countryCode: input.countryCode.toUpperCase(), timezone: input.timezone, currency: input.currency, academicYearStartMonth: input.academicYearStartMonth, status: 'PENDING_EMAIL_VERIFICATION', ...(input.legalName ? { legalName: input.legalName.trim() } : {}), ...(input.website ? { website: input.website.trim() } : {}), ...(input.addressLine2 ? { addressLine2: input.addressLine2.trim() } : {}), ...(input.postalCode ? { postalCode: input.postalCode.trim() } : {}), ...(input.registrationNumber ? { registrationNumber: input.registrationNumber.trim() } : {}) } });
      await tx.user.create({ data: { institutionId: institution.id, email, name: input.ownerName.trim(), role: 'Institution Administrator', passwordHash, active: false } });
      await tx.institutionEmailVerification.create({ data: { institutionId: institution.id, contactEmail, ownerEmail: email, ownerCodeHash: this.verificationCodeHash(ownerCode), expiresAt } });
      return institution;
    }).catch((error: unknown) => {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('Institution or administrator email already exists');
      throw error;
    });
    try {
      await this.email.sendInstitutionVerificationCode(email, result.name, ownerCode);
    } catch (error) {
      await this.prisma.institution.delete({ where: { id: result.id } });
      throw error;
    }
    return { verificationRequired: true, contactEmail, ownerEmail: email, expiresAt };
  }

  async verifyInstitutionEmail(input: VerifyInstitutionEmailDto) {
    const contactEmail = input.contactEmail.trim().toLowerCase();
    const ownerEmail = input.ownerEmail.trim().toLowerCase();
    const verification = await this.prisma.institutionEmailVerification.findFirst({
      where: { contactEmail, ownerEmail, institution: { status: 'PENDING_EMAIL_VERIFICATION' } },
      include: { institution: true },
    });
    const now = new Date();
    if (!verification || verification.expiresAt <= now || verification.attempts >= 5) {
      throw new BadRequestException('Verification codes are invalid or expired. Request new codes and try again.');
    }

    if (!this.matchesVerificationCode(input.ownerCode, verification.ownerCodeHash)) {
      await this.prisma.institutionEmailVerification.updateMany({
        where: { id: verification.id, attempts: { lt: 5 }, expiresAt: { gt: now } },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('One or more verification codes are incorrect.');
    }

    const user = await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.institutionEmailVerification.deleteMany({
        where: { id: verification.id, attempts: { lt: 5 }, expiresAt: { gt: now } },
      });
      if (consumed.count !== 1) throw new BadRequestException('Verification codes are invalid or expired. Request new codes and try again.');
      await tx.institution.update({ where: { id: verification.institutionId }, data: { status: 'ACTIVE' } });
      return tx.user.update({
        where: { institutionId_email: { institutionId: verification.institutionId, email: ownerEmail } },
        data: { active: true },
      });
    });

    const tokens = await this.issue(user);
    if (user.loginEmailAlerts) void this.sendLoginAlert(user.id, user.email, user.name, verification.institution.name);
    return { ...tokens, institution: { id: verification.institution.id, name: verification.institution.name, slug: verification.institution.slug } };
  }

  async resendInstitutionVerification(input: ResendInstitutionVerificationDto) {
    const contactEmail = input.contactEmail.trim().toLowerCase();
    const ownerEmail = input.ownerEmail.trim().toLowerCase();
    if (isDisposableEmail(contactEmail) || isDisposableEmail(ownerEmail)) {
      throw new BadRequestException('Disposable email addresses are not allowed for institution onboarding.');
    }
    const verification = await this.prisma.institutionEmailVerification.findFirst({
      where: { contactEmail, ownerEmail, institution: { status: 'PENDING_EMAIL_VERIFICATION' } },
      include: { institution: true },
    });
    if (!verification) throw new BadRequestException('No pending institution verification was found.');
    if (verification.resendCount >= 5) throw new HttpException('The verification code resend limit has been reached.', HttpStatus.TOO_MANY_REQUESTS);
    if (Date.now() - verification.lastSentAt.getTime() < 60_000) {
      throw new HttpException('Wait one minute before requesting new verification codes.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const ownerCode = this.createVerificationCode();
    const expiresAt = this.verificationExpiry();
    await this.email.sendInstitutionVerificationCode(ownerEmail, verification.institution.name, ownerCode);
    await this.prisma.institutionEmailVerification.update({
      where: { id: verification.id },
      data: {
        ownerCodeHash: this.verificationCodeHash(ownerCode),
        expiresAt,
        attempts: 0,
        resendCount: { increment: 1 },
        lastSentAt: new Date(),
      },
    });
    return { sent: true, expiresAt };
  }

  private hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
  private createVerificationCode(): string { return String(randomInt(100_000, 1_000_000)); }
  private verificationExpiry(): Date { return new Date(Date.now() + 15 * 60_000); }
  private verificationCodeHash(code: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_REFRESH_SECRET')).update(`institution-email-verification:${code}`).digest('hex');
  }
  private matchesVerificationCode(code: string, expectedHash: string): boolean {
    const providedHash = Buffer.from(this.verificationCodeHash(code), 'hex');
    const storedHash = Buffer.from(expectedHash, 'hex');
    return providedHash.length === storedHash.length && timingSafeEqual(providedHash, storedHash);
  }
}
