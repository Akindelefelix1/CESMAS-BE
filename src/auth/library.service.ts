import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

type Actor = { id: string; institutionId: string; name: string; role: string; active: boolean };

@Injectable()
export class LibraryService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string): Promise<Actor> {
    const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, name: true, role: true, active: true } });
    if (!actor?.active) throw new UnauthorizedException();
    return actor;
  }

  private async permission(actor: Actor, action: 'view' | 'create' | 'approve') {
    if (actor.role === 'Institution Administrator') return true;
    const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: actor.institutionId, role: actor.role, modulePath: '/library' } }, select: { view: true, create: true, approve: true } });
    return (override ?? defaultPermissions(actor.role).find((module) => module.path === '/library'))?.[action] ?? false;
  }

  private async programmes(institutionId: string) {
    const config = await this.prisma.institutionAcademicConfig.findUnique({ where: { institutionId }, select: { data: true } });
    const data = config?.data && typeof config.data === 'object' && !Array.isArray(config.data) ? config.data as Record<string, unknown> : {};
    const rows = Array.isArray(data.programmes) ? data.programmes : [];
    return [...new Set(rows.flatMap((row) => row && typeof row === 'object' && !Array.isArray(row) && typeof (row as Record<string, unknown>).name === 'string' ? [(row as Record<string, unknown>).name as string] : []).map((name) => name.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  }

  private async validateResource(actor: Actor, input: Record<string, unknown>) {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
    const requestedProgramme = typeof input.programme === 'string' ? input.programme.trim() : '';
    const description = typeof input.description === 'string' ? input.description.trim() : '';
    if (title.length < 2 || title.length > 180) throw new BadRequestException('Resource title must be 2 to 180 characters.');
    if (rawUrl.length > 2048) throw new BadRequestException('Resource links must be 2,048 characters or fewer.');
    let url: URL;
    try { url = new URL(rawUrl); } catch { throw new BadRequestException('Enter a valid http or https resource link.'); }
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new BadRequestException('Enter a valid http or https resource link.');
    if (description.length > 2000) throw new BadRequestException('Description must be 2,000 characters or fewer.');
    const programmes = await this.programmes(actor.institutionId);
    const programme = programmes.find((name) => name.toLocaleLowerCase('en') === requestedProgramme.toLocaleLowerCase('en'));
    if (!programme) throw new BadRequestException(programmes.length ? 'Choose a programme from this institution.' : 'Create a programme in Academic structure before adding resources.');
    return { title, url: url.toString(), programme, description };
  }

  private serialize(resource: { id: string; title: string; url: string; programme: string; type: string; description: string; createdAt: Date; createdByName: string }) {
    return { id: resource.id, title: resource.title, url: resource.url, programme: resource.programme, type: resource.type === 'DOCUMENT' ? 'Document' : 'Link', description: resource.description, createdAt: resource.createdAt.toISOString(), createdBy: resource.createdByName };
  }

  async list(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to the e-library.');
    const page = Number(typeof query.page === 'string' ? query.page : 1);
    const pageSize = Number(typeof query.pageSize === 'string' ? query.pageSize : 24);
    if (!Number.isInteger(page) || page < 1 || page > 100_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const search = (typeof query.search === 'string' ? query.search : '').trim().slice(0, 200);
    const programme = (typeof query.programme === 'string' ? query.programme : '').trim().slice(0, 200);
    const programmes = await this.programmes(actor.institutionId);
    if (programme && !programmes.some((name) => name.toLocaleLowerCase('en') === programme.toLocaleLowerCase('en'))) throw new BadRequestException('Choose a programme from this institution.');
    const baseWhere: Prisma.LibraryResourceWhereInput = { institutionId: actor.institutionId };
    const where: Prisma.LibraryResourceWhereInput = { ...baseWhere, ...(programme ? { programme } : {}), ...(search ? { OR: [{ title: { contains: search, mode: 'insensitive' } }, { description: { contains: search, mode: 'insensitive' } }, { programme: { contains: search, mode: 'insensitive' } }] } : {}) };
    const [rows, total, links, representedProgrammes] = await Promise.all([
      this.prisma.libraryResource.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.libraryResource.count({ where }),
      this.prisma.libraryResource.count({ where: { ...baseWhere, type: 'LINK' } }),
      this.prisma.libraryResource.findMany({ where: baseWhere, distinct: ['programme'], select: { programme: true } }),
    ]);
    return {
      resources: rows.map((row) => this.serialize(row)),
      total, page, pageSize, totalPages: Math.ceil(total / pageSize), programmes,
      summary: { total: await this.prisma.libraryResource.count({ where: baseWhere }), links, programmes: representedProgrammes.length },
      permissions: { canCreate: await this.permission(actor, 'create'), canDelete: await this.permission(actor, 'approve') },
    };
  }

  async create(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to the e-library.');
    if (!await this.permission(actor, 'create')) throw new ForbiddenException('Your role does not have permission to add e-library resources.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Provide a valid library resource.');
    const values = await this.validateResource(actor, input);
    const resource = await this.prisma.libraryResource.create({ data: { institutionId: actor.institutionId, ...values, type: 'LINK', createdById: actor.id, createdByName: actor.name } });
    return this.serialize(resource);
  }

  async importLegacy(userId: string, input: Record<string, unknown>) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to the e-library.');
    if (!await this.permission(actor, 'create')) throw new ForbiddenException('Your role does not have permission to import e-library resources.');
    if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.resources) || input.resources.length < 1 || input.resources.length > 100) throw new BadRequestException('Import between 1 and 100 saved resources at a time.');
    const resources = input.resources as unknown[];
    const sourceIds = new Set<string>();
    const rows = [];
    for (const [index, item] of resources.entries()) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new BadRequestException(`Saved resource ${index + 1} is invalid.`);
      const record = item as Record<string, unknown>;
      const sourceId = typeof record.sourceId === 'string' ? record.sourceId.trim() : '';
      if (!sourceId || sourceId.length > 120 || sourceIds.has(sourceId)) throw new BadRequestException('Each saved resource needs a unique legacy identifier of 1 to 120 characters.');
      sourceIds.add(sourceId);
      const values = await this.validateResource(actor, record);
      rows.push({ institutionId: actor.institutionId, ...values, type: 'LINK', createdById: actor.id, createdByName: actor.name, sourceId });
    }
    const result = await this.prisma.libraryResource.createMany({ data: rows, skipDuplicates: true });
    return { imported: result.count, skipped: rows.length - result.count };
  }

  async remove(userId: string, id: string) {
    const actor = await this.actor(userId);
    if (!await this.permission(actor, 'view')) throw new ForbiddenException('Your role does not have view access to the e-library.');
    if (!await this.permission(actor, 'approve')) throw new ForbiddenException('Your role does not have permission to remove e-library resources.');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new BadRequestException('Choose a valid e-library resource.');
    const result = await this.prisma.libraryResource.deleteMany({ where: { id, institutionId: actor.institutionId } });
    if (!result.count) throw new NotFoundException('E-library resource not found.');
    return { success: true };
  }
}
