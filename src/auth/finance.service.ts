import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { defaultPermissions } from './role-permissions';

const amountOf = (value: unknown) => {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  let amount: Prisma.Decimal;
  try { amount = new Prisma.Decimal(raw); } catch { throw new BadRequestException('Enter an amount greater than zero with no more than two decimal places.'); }
  if (!amount.isFinite() || !amount.gt(0) || amount.decimalPlaces() > 2 || amount.gt('999999999999.99')) throw new BadRequestException('Enter an amount greater than zero, no more than 999,999,999,999.99, with at most two decimal places.');
  return amount;
};

@Injectable()
export class FinanceService {
  constructor(private readonly prisma: PrismaService) {}

  private async actor(userId: string, action: 'view' | 'create' | 'export') {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, institutionId: true, active: true, role: true, name: true } });
    if (!user?.active) throw new UnauthorizedException();
    if (user.role === 'Parent / Sponsor') throw new ForbiddenException('Finance account details are not available without a linked student sponsorship record.');
    if (user.role !== 'Institution Administrator') {
      const override = await this.prisma.institutionRolePermission.findUnique({ where: { institutionId_role_modulePath: { institutionId: user.institutionId, role: user.role, modulePath: '/finance' } }, select: { view: true, create: true, export: true } });
      const permission = override ?? defaultPermissions(user.role).find((item) => item.path === '/finance');
      if (!permission?.[action]) throw new ForbiddenException(`Your role does not have ${action} access to Finance.`);
    }
    return user;
  }

  private async receiptSnapshot(tx: Prisma.TransactionClient, institutionId: string, transaction: { transactionReference: string; receiptNumber: string; providerTransactionId?: string | null; provider: string; method: string; purpose: string; amount: Prisma.Decimal; currency: string; academicSession: string | null; receivedAt: Date | null; notes: string | null }, student: { id: string; studentNumber: string; name: string; email: string; phone: string | null; programme: string; level: string | null } | null, invoice?: { invoiceNumber: string; description: string; amount: Prisma.Decimal; paidAmount: Prisma.Decimal; dueDate: Date | null } | null, capturedBy = 'Finance Office') {
    const institution = await tx.institution.findUnique({ where: { id: institutionId }, select: { name: true, legalName: true, contactEmail: true, phone: true, website: true, addressLine1: true, addressLine2: true, city: true, state: true, country: true, registrationNumber: true, currency: true, timezone: true } });
    const paidAfter = invoice ? invoice.paidAmount.add(transaction.amount) : null;
    return {
      schemaVersion: 1, receiptNumber: transaction.receiptNumber, transactionReference: transaction.transactionReference,
      status: 'SUCCESSFUL', issuedAt: new Date().toISOString(), receivedAt: (transaction.receivedAt ?? new Date()).toISOString(), timezone: institution?.timezone ?? 'Africa/Lagos',
      institution: { name: institution?.legalName || institution?.name || 'Institution', legalName: institution?.legalName ?? null, registrationNumber: institution?.registrationNumber ?? null, email: institution?.contactEmail ?? null, phone: institution?.phone ?? null, website: institution?.website ?? null, address: [institution?.addressLine1, institution?.addressLine2, institution?.city, institution?.state, institution?.country].filter(Boolean).join(', ') },
      payer: student ? { studentNumber: student.studentNumber, name: student.name, email: student.email, phone: student.phone, programme: student.programme, level: student.level } : null,
      payment: { description: transaction.purpose, amount: Number(transaction.amount), currency: transaction.currency, method: transaction.method, provider: transaction.provider, providerReference: transaction.transactionReference, ...(transaction.providerTransactionId ? { providerTransactionId: transaction.providerTransactionId } : {}), academicSession: transaction.academicSession, notes: transaction.notes },
      invoice: invoice ? { number: invoice.invoiceNumber, description: invoice.description, total: Number(invoice.amount), paidToDate: Number(paidAfter), remaining: Number(Prisma.Decimal.max(invoice.amount.sub(paidAfter!), 0)), dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? null } : null,
      totals: { subtotal: Number(transaction.amount), discount: 0, tax: 0, fees: 0, total: Number(transaction.amount), amountReceived: Number(transaction.amount), balanceDueAfterPayment: null },
      capturedBy,
    };
  }

  private async actorSummary(userId: string) { return this.actor(userId, 'view'); }
  async dashboard(userId: string) {
    const actor = await this.actorSummary(userId);
    const institutionId = actor.institutionId;
    const [students, successful, pending, invoiceAmounts, institution] = await Promise.all([
      this.prisma.student.aggregate({ where: { institutionId }, _count: { _all: true }, _sum: { outstandingBalance: true } }),
      this.prisma.financeTransaction.aggregate({ where: { institutionId, status: 'SUCCESSFUL' }, _sum: { amount: true }, _count: { _all: true } }),
      this.prisma.financeTransaction.count({ where: { institutionId, status: 'PENDING' } }),
      this.prisma.financeInvoice.count({ where: { institutionId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } } }),
      this.prisma.institution.findUnique({ where: { id: institutionId }, select: { currency: true } }),
    ]);
    return { outstanding: Number(students._sum.outstandingBalance ?? 0), collected: Number(successful._sum.amount ?? 0), currency: institution?.currency ?? 'NGN', studentsWithBalances: await this.prisma.student.count({ where: { institutionId, outstandingBalance: { gt: 0 } } }), studentCount: students._count._all, pendingPayments: pending + invoiceAmounts, successfulPayments: successful._count._all };
  }

  async accounts(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId, 'view');
    const page = Number(query.page ?? 1); const pageSize = Number(query.pageSize ?? 10);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const search = (query.search ?? '').trim().slice(0, 200);
    const where: Prisma.StudentWhereInput = { institutionId: actor.institutionId, ...(query.owingOnly === 'true' ? { outstandingBalance: { gt: 0 } } : {}), ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { studentNumber: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }, { programme: { contains: search, mode: 'insensitive' } }] } : {}) };
    const [records, total] = await Promise.all([this.prisma.student.findMany({ where, orderBy: { name: 'asc' }, skip: (page - 1) * pageSize, take: pageSize, select: { id: true, studentNumber: true, name: true, email: true, phone: true, programme: true, level: true, status: true, outstandingBalance: true } }), this.prisma.student.count({ where })]);
    const accounts = await Promise.all(records.map(async (student) => {
      const [paid, last] = await Promise.all([this.prisma.financeTransaction.aggregate({ where: { institutionId: actor.institutionId, studentId: student.id, status: 'SUCCESSFUL' }, _sum: { amount: true }, _count: { _all: true } }), this.prisma.financeTransaction.findFirst({ where: { institutionId: actor.institutionId, studentId: student.id, status: 'SUCCESSFUL' }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } })]);
      return { id: student.id, studentId: student.studentNumber, name: student.name, email: student.email, phone: student.phone, programme: student.programme, level: student.level, status: student.status, balance: Number(student.outstandingBalance ?? 0), paid: Number(paid._sum.amount ?? 0), paymentCount: paid._count._all, lastPaymentAt: last?.receivedAt?.toISOString() ?? null };
    }));
    const institution = await this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { currency: true } });
    return { accounts: accounts.map((account) => ({ ...account, currency: institution?.currency ?? 'NGN' })), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  private normalizeTransaction(record: any) {
    const payer = record.student ?? record.admissionPayment?.application;
    const statusLabels: Record<string, string> = { SUCCESSFUL: 'Successful', PENDING: 'Pending', FAILED: 'Failed', REFUNDED: 'Refunded' };
    return { id: record.id, studentId: record.student?.studentNumber ?? null, name: payer?.name ?? 'Unlinked payment', email: payer?.email ?? null, purpose: record.purpose, amount: Number(record.amount), currency: record.currency, status: statusLabels[record.status] ?? record.status, time: (record.receivedAt ?? record.createdAt).toISOString(), reference: record.transactionReference, receiptNumber: record.receiptNumber, provider: record.provider, method: record.method, invoiceNumber: record.invoice?.invoiceNumber ?? null, receiptAvailable: record.status === 'SUCCESSFUL' && Boolean(record.receiptNumber), academicSession: record.academicSession };
  }

  async transactions(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId, 'view');
    const page = Number(query.page ?? 1); const pageSize = Number(query.pageSize ?? 10);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const search = (query.search ?? '').trim().slice(0, 200); const status = query.status?.toUpperCase();
    if (status && !['SUCCESSFUL', 'PENDING', 'FAILED', 'REFUNDED'].includes(status)) throw new BadRequestException('Choose a valid payment status.');
    const where: Prisma.FinanceTransactionWhereInput = {
      institutionId: actor.institutionId,
      ...(status ? { status } : {}),
      ...(search ? { OR: [
        { transactionReference: { contains: search, mode: 'insensitive' } },
        { receiptNumber: { contains: search, mode: 'insensitive' } },
        { purpose: { contains: search, mode: 'insensitive' } },
        { student: { is: { name: { contains: search, mode: 'insensitive' } } } },
        { student: { is: { studentNumber: { contains: search, mode: 'insensitive' } } } },
        { admissionPayment: { is: { application: { is: { name: { contains: search, mode: 'insensitive' } } } } } },
      ] } : {}),
    };
    const [records, total] = await Promise.all([this.prisma.financeTransaction.findMany({ where, include: { student: true, invoice: true, admissionPayment: { include: { application: true } } }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }), this.prisma.financeTransaction.count({ where })]);
    return { transactions: records.map((item) => this.normalizeTransaction(item)), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  async invoices(userId: string, query: Record<string, string>) {
    const actor = await this.actor(userId, 'view');
    const page = Number(query.page ?? 1); const pageSize = Number(query.pageSize ?? 100);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new BadRequestException('Page must be positive and page size must be between 1 and 100.');
    const search = (query.search ?? '').trim().slice(0, 200);
    const status = query.status?.toUpperCase();
    if (status && !['OPEN', 'PARTIALLY_PAID', 'PAID', 'VOID'].includes(status)) throw new BadRequestException('Choose a valid invoice status.');
    const where: Prisma.FinanceInvoiceWhereInput = { institutionId: actor.institutionId, status: status ?? { notIn: ['PAID', 'VOID'] }, ...(search ? { OR: [{ invoiceNumber: { contains: search, mode: 'insensitive' } }, { purpose: { contains: search, mode: 'insensitive' } }, { student: { is: { name: { contains: search, mode: 'insensitive' } } } }, { student: { is: { studentNumber: { contains: search, mode: 'insensitive' } } } }] } : {}) };
    const [invoices, total] = await Promise.all([this.prisma.financeInvoice.findMany({ where, include: { student: { select: { studentNumber: true, name: true, email: true } } }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }), this.prisma.financeInvoice.count({ where })]);
    return { invoices: invoices.map((item) => ({ id: item.id, invoiceNumber: item.invoiceNumber, studentId: item.student.studentNumber, studentName: item.student.name, email: item.student.email, purpose: item.purpose, description: item.description, amount: Number(item.amount), paidAmount: Number(item.paidAmount), balance: Number(item.amount.sub(item.paidAmount)), currency: item.currency, status: item.status, dueDate: item.dueDate?.toISOString().slice(0, 10) ?? null, academicSession: item.academicSession, createdAt: item.createdAt.toISOString() })), total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
  }

  async transaction(userId: string, id: string) {
    const actor = await this.actor(userId, 'view');
    const alternatives: Prisma.FinanceTransactionWhereInput[] = [{ transactionReference: id }, { receiptNumber: id }];
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) alternatives.push({ id });
    const record = await this.prisma.financeTransaction.findFirst({ where: { institutionId: actor.institutionId, OR: alternatives }, include: { student: true, invoice: true, admissionPayment: { include: { application: true } } } });
    if (!record) throw new NotFoundException('Finance transaction not found.');
    return { ...this.normalizeTransaction(record), receipt: record.receiptData, notes: record.notes, createdAt: record.createdAt.toISOString(), capturedBy: record.capturedById ? (await this.prisma.user.findUnique({ where: { id: record.capturedById }, select: { name: true, email: true } })) : null };
  }

  async receipt(userId: string, id: string) {
    const actor = await this.actor(userId, 'view');
    const alternatives: Prisma.FinanceTransactionWhereInput[] = [{ transactionReference: id }, { receiptNumber: id }];
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) alternatives.push({ id });
    const record = await this.prisma.financeTransaction.findFirst({ where: { institutionId: actor.institutionId, OR: alternatives }, select: { id: true, status: true, receiptData: true, receiptNumber: true } });
    if (!record) throw new NotFoundException('Payment receipt not found.');
    if (record.status !== 'SUCCESSFUL' || !record.receiptData) throw new BadRequestException('A receipt is available only after payment is confirmed.');
    return record.receiptData;
  }

  private async nextInvoiceNumber() { return `INV-${new Date().getUTCFullYear()}-${randomBytes(8).toString('hex').toUpperCase()}`; }
  async createInvoice(userId: string, body: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const studentNumber = typeof body.studentNumber === 'string' ? body.studentNumber.trim() : '';
    const purpose = typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 120) : '';
    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 500) : purpose;
    if (!studentNumber || purpose.length < 2 || description.length < 2) throw new BadRequestException('Choose a student and enter an invoice purpose and description.');
    const amount = amountOf(body.amount);
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, studentNumber }, select: { id: true } });
    if (!student) throw new NotFoundException('Student was not found in this institution.');
    const dueDate = typeof body.dueDate === 'string' && body.dueDate ? new Date(`${body.dueDate}T00:00:00.000Z`) : null;
    if (dueDate && Number.isNaN(dueDate.getTime())) throw new BadRequestException('Enter a valid invoice due date.');
    const invoiceNumber = await this.nextInvoiceNumber();
    const institution = await this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { currency: true } });
    const currency = institution?.currency ?? 'NGN';
    if (typeof body.currency === 'string' && body.currency.trim().toUpperCase() !== currency.toUpperCase()) throw new BadRequestException('Invoices must use the institution currency.');
    if (!/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Enter a valid three-letter invoice currency.');
    const invoice = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "students" WHERE "id" = ${student.id}::uuid FOR UPDATE`);
      const currentStudent = await tx.student.findUnique({ where: { id: student.id }, select: { outstandingBalance: true } });
      if (!currentStudent) throw new NotFoundException('Student was not found in this institution.');
      const created = await tx.financeInvoice.create({ data: { institutionId: actor.institutionId, studentId: student.id, invoiceNumber, purpose, description, amount, currency, academicSession: typeof body.academicSession === 'string' ? body.academicSession.trim().slice(0, 20) : null, dueDate, status: 'OPEN', createdById: actor.id } });
      await tx.student.update({ where: { id: student.id }, data: { outstandingBalance: (currentStudent.outstandingBalance ?? new Prisma.Decimal(0)).add(amount) } });
      return created;
    });
    return { id: invoice.id, invoiceNumber: invoice.invoiceNumber, purpose: invoice.purpose, description: invoice.description, amount: Number(invoice.amount), paidAmount: 0, balance: Number(invoice.amount), currency: invoice.currency, status: invoice.status, dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? null };
  }

  async recordManualPayment(userId: string, body: Record<string, unknown>) {
    const actor = await this.actor(userId, 'create');
    const studentNumber = typeof body.studentNumber === 'string' ? body.studentNumber.trim() : '';
    const method = typeof body.method === 'string' ? body.method.trim().toUpperCase() : '';
    const purpose = typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 120) : '';
    const allowedMethods = ['CASH', 'BANK_TRANSFER', 'POS', 'CHEQUE', 'MOBILE_MONEY', 'OTHER'];
    if (!studentNumber || !purpose || !allowedMethods.includes(method)) throw new BadRequestException('Choose a student, payment purpose, and valid payment method.');
    const amount = amountOf(body.amount);
    const student = await this.prisma.student.findFirst({ where: { institutionId: actor.institutionId, studentNumber } });
    if (!student) throw new NotFoundException('Student was not found in this institution.');
    const invoiceId = typeof body.invoiceId === 'string' && body.invoiceId ? body.invoiceId : undefined;
    if (invoiceId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(invoiceId)) throw new BadRequestException('Choose a valid invoice.');
    const institution = await this.prisma.institution.findUnique({ where: { id: actor.institutionId }, select: { currency: true } });
    const paymentCurrency = institution?.currency ?? 'NGN';
    if (typeof body.currency === 'string' && body.currency.trim().toUpperCase() !== paymentCurrency.toUpperCase() && !invoiceId) throw new BadRequestException('Payments must use the institution currency.');
    const reference = typeof body.providerReference === 'string' ? body.providerReference.trim().slice(0, 120) : '';
    const transactionReference = `MAN-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(6).toString('hex').toUpperCase()}`;
    const receiptNumber = `RCP-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(5).toString('hex').toUpperCase()}`;
    const receivedAt = typeof body.receivedAt === 'string' ? new Date(body.receivedAt) : new Date();
    if (Number.isNaN(receivedAt.getTime()) || receivedAt.getTime() > Date.now() + 60_000) throw new BadRequestException('Enter a valid payment date and time.');
    let result;
    try { result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "students" WHERE "id" = ${student.id}::uuid FOR UPDATE`);
      const currentStudent = await tx.student.findUnique({ where: { id: student.id } });
      if (!currentStudent || currentStudent.institutionId !== actor.institutionId) throw new NotFoundException('Student was not found in this institution.');
      let invoice: any = null;
      if (invoiceId) {
        invoice = await tx.financeInvoice.findFirst({ where: { id: invoiceId, institutionId: actor.institutionId, studentId: student.id } });
        if (!invoice) throw new NotFoundException('Invoice was not found for this student.');
        if (invoice.status === 'VOID' || invoice.currency.toUpperCase() !== paymentCurrency.toUpperCase()) throw new BadRequestException('This invoice cannot accept the payment.');
        if (amount.gt(invoice.amount.sub(invoice.paidAmount))) throw new BadRequestException('Payment exceeds the remaining invoice balance.');
      } else if (amount.gt(currentStudent.outstandingBalance ?? new Prisma.Decimal(0))) throw new BadRequestException('Payment exceeds this student’s outstanding balance.');
      const updatedInvoice = invoice ? await tx.financeInvoice.update({ where: { id: invoice.id }, data: { paidAmount: { increment: amount }, status: invoice.paidAmount.add(amount).gte(invoice.amount) ? 'PAID' : 'PARTIALLY_PAID' } }) : null;
      const balanceBefore = currentStudent.outstandingBalance ?? new Prisma.Decimal(0);
      const balanceAfter = Prisma.Decimal.max(balanceBefore.sub(amount), 0);
      await tx.student.update({ where: { id: student.id }, data: { outstandingBalance: balanceAfter } });
      const transaction = { transactionReference, receiptNumber, providerTransactionId: reference || null, provider: 'MANUAL', method, purpose, amount, currency: invoice?.currency ?? paymentCurrency, academicSession: typeof body.academicSession === 'string' ? body.academicSession.trim().slice(0, 20) : invoice?.academicSession ?? null, receivedAt, notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 1000) || null : null };
      const receiptData = await this.receiptSnapshot(tx, actor.institutionId, transaction, currentStudent, updatedInvoice ? { invoiceNumber: updatedInvoice.invoiceNumber, description: updatedInvoice.description, amount: updatedInvoice.amount, paidAmount: invoice.paidAmount, dueDate: updatedInvoice.dueDate } : null, actor.name);
      if (receiptData && typeof receiptData === 'object' && !Array.isArray(receiptData)) (receiptData as Record<string, any>).totals.balanceDueAfterPayment = Number(balanceAfter);
      const saved = await tx.financeTransaction.create({ data: { institutionId: actor.institutionId, studentId: student.id, ...(invoice ? { invoiceId: invoice.id } : {}), transactionReference, receiptNumber, providerTransactionId: reference || null, provider: 'MANUAL', method, purpose, amount, currency: transaction.currency, status: 'SUCCESSFUL', academicSession: transaction.academicSession, receivedAt, capturedById: actor.id, notes: transaction.notes, receiptData: receiptData as Prisma.InputJsonValue } });
      return saved;
    }); } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new ConflictException('This provider reference has already been recorded. Check the payment records before trying again.');
      throw error;
    }
    return this.transaction(userId, result.id);
  }
}
