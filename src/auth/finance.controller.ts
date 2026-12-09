import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { FinanceService } from './finance.service';

@ApiTags('finance')
@UseGuards(JwtAuthGuard)
@Controller('finance')
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get() dashboard(@Req() req: AuthenticatedRequest) { return this.finance.dashboard(req.authUser.sub); }
  @Get('accounts') accounts(@Req() req: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.finance.accounts(req.authUser.sub, query); }
  @Get('invoices') invoices(@Req() req: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.finance.invoices(req.authUser.sub, query); }
  @Get('transactions') transactions(@Req() req: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.finance.transactions(req.authUser.sub, query); }
  @Get('transactions/:id') transaction(@Req() req: AuthenticatedRequest, @Param('id') id: string) { return this.finance.transaction(req.authUser.sub, id); }
  @Get('transactions/:id/receipt') receipt(@Req() req: AuthenticatedRequest, @Param('id') id: string) { return this.finance.receipt(req.authUser.sub, id); }
  @Post('invoices') createInvoice(@Req() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.finance.createInvoice(req.authUser.sub, body); }
  @Post('payments/manual') recordManualPayment(@Req() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.finance.recordManualPayment(req.authUser.sub, body); }
}
