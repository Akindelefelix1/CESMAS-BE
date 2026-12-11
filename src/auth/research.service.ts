import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const kinds = ['PROJECT', 'GRANT', 'PUBLICATION'] as const;
const statuses = ['DRAFT', 'ACTIVE', 'UNDER_REVIEW', 'COMPLETED', 'REJECTED'] as const;
type Kind = typeof kinds[number];
type Status = typeof statuses[number];

@Injectable()
export class ResearchService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string, action: 'view' | 'create' | 'approve') {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, name: true, role: true, active: true } });
    if (!actor?.active) throw new UnauthorizedException();
    if (actor.role !== 'Institution Administrator') {
      const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/research' } }, select: { view: true, create: true, approve: true } });
      const permissions = override ?? defaultPermissions(actor.role).find((module) => module.path === '/research');
      if (!permissions?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to Research.`);
    }
    return actor;
  }

  private serialize(record: { id: string; reference: string; kind: string; title: string; lead: string; researchArea: string; details: string; status: string; updatedAt: Date }) {
    return { id: record.id, reference: record.reference, kind: record.kind, title: record.title, lead: record.lead, researchArea: record.researchArea, details: record.details, status: record.status, updatedAt: record.updatedAt.toISOString() };
  }

  async list(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId, 'view');
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 24);
    if (!Number.isInteger(page) || page < 1 || page > 100_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const status = query.status && query.status !== 'All statuses' ? query.status.toUpperCase().replaceAll(' ', '_') : undefined;
    const kind = query.kind && query.kind !== 'All types' ? query.kind.toUpperCase() : undefined;
    if (status && !statuses.includes(status as Status)) throw new BadRequestException('Choose a valid research status.');
    if (kind && !kinds.includes(kind as Kind)) throw new BadRequestException('Choose a valid research record type.');
    const search = (query.search ?? '').trim().slice(0, 200);
    const where: Prisma.ResearchRecordWhereInput = { institutionId: actor.institutionId, ...(status ? { status } : {}), ...(kind ? { kind } : {}), ...(search ? { OR: [{ reference: { contains: search, mode: 'insensitive' } }, { title: { contains: search, mode: 'insensitive' } }, { lead: { contains: search, mode: 'insensitive' } }, { researchArea: { contains: search, mode: 'insensitive' } }, { details: { contains: search, mode: 'insensitive' } }] } : {}) };
    const [records, total, grouped, canCreate, canApprove] = await Promise.all([
      this.prisma.researchRecord.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.researchRecord.count({ where }),
      this.prisma.researchRecord.groupBy({ by: ['kind', 'status'], where: { institutionId: actor.institutionId }, _count: { _all: true } }),
      this.can(actor, 'create'), this.can(actor, 'approve'),
    ]);
    const counts = { projects: 0, grants: 0, publications: 0, activeProjects: 0, grantsUnderReview: 0 };
    for (const row of grouped) {
      const count = row._count._all;
      if (row.kind === 'PROJECT') { counts.projects += count; if (row.status === 'ACTIVE') counts.activeProjects += count; }
      if (row.kind === 'GRANT') { counts.grants += count; if (row.status === 'UNDER_REVIEW') counts.grantsUnderReview += count; }
      if (row.kind === 'PUBLICATION') counts.publications += count;
    }
    return { records: records.map((record) => this.serialize(record)), total, page, pageSize, totalPages: Math.ceil(total / pageSize), counts, permissions: { canCreate, canApprove, canDelete: canApprove } };
  }

  private async can(actor: { institutionId: string; role: string }, action: 'create' | 'approve') {
    if (actor.role === 'Institution Administrator') return true;
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/research' } }, select: { create: true, approve: true } });
    return (override ?? defaultPermissions(actor.role).find((module) => module.path === '/research'))?.[action] ?? false;
  }

  private values(input: Record<string, unknown>, partial = false) {
    const values: Record<string, unknown> = {};
    for (const key of ['title', 'lead', 'researchArea', 'details'] as const) {
      if (partial && input[key] === undefined) continue;
      const value = typeof input[key] === 'string' ? input[key].trim() : key === 'details' && !partial ? '' : '';
      const max = key === 'details' ? 5000 : 180;
      if (key !== 'details' && value.length < 2 || value.length > max) throw new BadRequestException(`${key === 'researchArea' ? 'Research area' : key[0]!.toUpperCase() + key.slice(1)} must be ${key === 'details' ? '5,000 characters or fewer' : '2 to 180 characters'}.`);
      values[key] = value;
    }
    if (!partial || input.kind !== undefined) {
      const kind = typeof input.kind === 'string' ? input.kind.toUpperCase() : 'PROJECT';
      if (!kinds.includes(kind as Kind)) throw new BadRequestException('Choose project, grant application, or publication.');
      values.kind = kind;
    }
    if (!partial || input.status !== undefined) {
      const status = typeof input.status === 'string' ? input.status.toUpperCase().replaceAll(' ', '_') : 'ACTIVE';
      if (!statuses.includes(status as Status)) throw new BadRequestException('Choose a valid research status.');
      values.status = status;
    }
    return values;
  }

  async create(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid research record.');
    const values = this.values(input);
    if ((values.status === 'COMPLETED' || values.status === 'REJECTED') && !await this.can(actor, 'approve')) throw new ForbiddenException('Your role does not have approval access to set this research status.');
    const reference = `RSH-${randomBytes(3).toString('hex').toUpperCase()}`;
    try {
      const record = await this.prisma.researchRecord.create({ data: { ...values, institutionId: actor.institutionId, reference, createdById: actor.id, createdByName: actor.name } as Prisma.ResearchRecordUncheckedCreateInput });
      return this.serialize(record);
    } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('A research record with that reference already exists. Retry the save.'); throw error; }
  }

  async update(userId: string, id: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('Choose a valid research record.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide research fields to update.');
    if (input.status !== undefined && !await this.can(actor, 'approve')) throw new ForbiddenException('Your role does not have approval access to change research status.');
    const values = this.values(input, true);
    if (!Object.keys(values).length) throw new BadRequestException('Provide at least one research field to update.');
    const updated = await this.prisma.researchRecord.updateMany({ where: { id, institutionId: actor.institutionId }, data: values as Prisma.ResearchRecordUpdateManyMutationInput });
    if (!updated.count) throw new NotFoundException('Research record not found.');
    return this.serialize(await this.prisma.researchRecord.findUniqueOrThrow({ where: { id } }));
  }

  async remove(userId: string, id: string) {
    const actor = await this.actor(userId, 'approve');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('Choose a valid research record.');
    const result = await this.prisma.researchRecord.deleteMany({ where: { id, institutionId: actor.institutionId } });
    if (!result.count) throw new NotFoundException('Research record not found.');
    return { success: true };
  }
}
