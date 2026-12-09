import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { AdmissionsService } from './admissions.service';

@ApiTags('admissions')
@Controller('admissions')
export class AdmissionsController {
  constructor(private readonly admissions: AdmissionsService) {}

  @UseGuards(JwtAuthGuard) @Get() dashboard(@Req() request: AuthenticatedRequest) { return this.admissions.dashboard(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Post('cycles') createCycle(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.admissions.createCycle(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Patch('cycles/:cycleId') updateCycle(@Req() request: AuthenticatedRequest, @Param('cycleId') cycleId: string, @Body() body: Record<string, unknown>) { return this.admissions.updateCycle(request.authUser.sub, cycleId, body); }
  @UseGuards(JwtAuthGuard) @Get('applications/:applicationNumber') application(@Req() request: AuthenticatedRequest, @Param('applicationNumber') applicationNumber: string) { return this.admissions.application(request.authUser.sub, applicationNumber); }
  @UseGuards(JwtAuthGuard) @Patch('applications/:applicationNumber') updateApplication(@Req() request: AuthenticatedRequest, @Param('applicationNumber') applicationNumber: string, @Body() body: Record<string, unknown>) { return this.admissions.updateApplication(request.authUser.sub, applicationNumber, body); }

  @Get('public/cycles/:slug') publicCycle(@Param('slug') slug: string) { return this.admissions.publicCycle(slug); }
  @Post('public/cycles/:slug/applications') submitApplication(@Param('slug') slug: string, @Body() body: Record<string, unknown>) { return this.admissions.submitPublicApplication(slug, body); }
  @Post('public/applications/lookup') publicApplicationLookup(@Body() body: Record<string, unknown>) { return this.admissions.publicApplicationLookup(body); }
  @Post('public/applications/:applicationNumber/payment') startPublicApplicationPayment(@Param('applicationNumber') applicationNumber: string, @Body() body: Record<string, unknown>) { return this.admissions.startPublicApplicationPayment(applicationNumber, body); }
  @Get('public/applications/:applicationNumber/payment-status') publicApplicationPaymentStatus(@Param('applicationNumber') applicationNumber: string) { return this.admissions.publicApplicationPaymentStatus(applicationNumber); }
  @Get('public/payments/callback') async paymentCallback(@Query() query: Record<string, string>, @Res() response: Response) { response.redirect(303, await this.admissions.handlePublicPaymentCallback(query)); }
  @Post('public/payments/webhook') flutterwaveWebhook(@Headers('verif-hash') signature: string | undefined, @Body() body: Record<string, unknown>) { return this.admissions.handleFlutterwaveWebhook(signature, body); }
}
