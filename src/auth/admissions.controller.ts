import { Body, Controller, Get, Header, Headers, Param, Patch, Post, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ApplicantAuthGuard, type ApplicantRequest } from './applicant-auth.guard';
import { AdmissionsService } from './admissions.service';

@ApiTags('admissions')
@Controller('admissions')
export class AdmissionsController {
  constructor(private readonly admissions: AdmissionsService) {}

  @UseGuards(JwtAuthGuard) @Get() dashboard(@Req() request: AuthenticatedRequest, @Query('cyclePage') cyclePage?: string, @Query('pageSize') pageSize?: string) { return this.admissions.dashboard(request.authUser.sub, { ...(cyclePage ? { cyclePage } : {}), ...(pageSize ? { pageSize } : {}) }); }
  @UseGuards(JwtAuthGuard) @Get('applications') applications(@Req() request: AuthenticatedRequest, @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('search') search?: string, @Query('status') status?: string) { return this.admissions.listApplications(request.authUser.sub, { ...(page ? { page } : {}), ...(pageSize ? { pageSize } : {}), ...(search ? { search } : {}), ...(status ? { status } : {}) }); }
  @UseGuards(JwtAuthGuard) @Get('my-application') studentApplications(@Req() request: AuthenticatedRequest) { return this.admissions.studentApplications(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Get('summary') summary(@Req() request: AuthenticatedRequest, @Query('session') session: string, @Res({ passthrough: true }) response: Response) { response.setHeader('Cache-Control', 'no-store, private'); response.setHeader('X-Cesmas-Cache-TTL', '60'); return this.admissions.dashboardSummary(request.authUser.sub, session); }
  @UseGuards(JwtAuthGuard) @Get('pending-count') pendingCount(@Req() request: AuthenticatedRequest) { return this.admissions.pendingReviewCount(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Get('search') search(@Req() request: AuthenticatedRequest, @Query('q') query: string) { return this.admissions.searchApplications(request.authUser.sub, query ?? ''); }
  @UseGuards(JwtAuthGuard) @Post('cycles') createCycle(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.admissions.createCycle(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Patch('cycles/:cycleId') updateCycle(@Req() request: AuthenticatedRequest, @Param('cycleId') cycleId: string, @Body() body: Record<string, unknown>) { return this.admissions.updateCycle(request.authUser.sub, cycleId, body); }
  @UseGuards(JwtAuthGuard) @Get('applications/:applicationNumber/document') @Header('Cache-Control', 'private, no-store') async applicationDocument(@Req() request: AuthenticatedRequest, @Param('applicationNumber') applicationNumber: string, @Res() response: Response) {
    const resource = await this.admissions.downloadApplicationDocument(request.authUser.sub, applicationNumber);
    response.setHeader('Content-Type', resource.contentType);
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(resource.fileName)}`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (resource.body) resource.body.pipe(response); else response.end();
  }
  @UseGuards(JwtAuthGuard) @Get('applications/:applicationNumber') application(@Req() request: AuthenticatedRequest, @Param('applicationNumber') applicationNumber: string) { return this.admissions.application(request.authUser.sub, applicationNumber); }
  @UseGuards(JwtAuthGuard) @Patch('applications/:applicationNumber') updateApplication(@Req() request: AuthenticatedRequest, @Param('applicationNumber') applicationNumber: string, @Body() body: Record<string, unknown>) { return this.admissions.updateApplication(request.authUser.sub, applicationNumber, body); }

  @Post('public/applicants/register') registerApplicant(@Body() body: Record<string, unknown>) { return this.admissions.registerApplicant(body); }
  @Post('public/applicants/verify') verifyApplicant(@Body() body: Record<string, unknown>) { return this.admissions.verifyApplicant(body); }
  @Post('public/applicants/resend-verification') resendApplicantVerification(@Body() body: Record<string, unknown>) { return this.admissions.resendApplicantVerification(body); }
  @Post('public/applicants/login') loginApplicant(@Body() body: Record<string, unknown>) { return this.admissions.loginApplicant(body); }
  @Post('public/applicants/password/forgot') requestApplicantPasswordReset(@Body() body: Record<string, unknown>) { return this.admissions.requestApplicantPasswordReset(body); }
  @Post('public/applicants/password/reset') resetApplicantPassword(@Body() body: Record<string, unknown>) { return this.admissions.resetApplicantPassword(body); }
  @Post('public/applicants/refresh') refreshApplicant(@Body() body: Record<string, unknown>) { return this.admissions.refreshApplicant(body); }
  @UseGuards(ApplicantAuthGuard) @Post('public/applicants/logout') logoutApplicant(@Req() request: ApplicantRequest) { return this.admissions.logoutApplicant(request.applicant.sub); }
  @UseGuards(ApplicantAuthGuard) @Get('public/applicants/me') applicantProfile(@Req() request: ApplicantRequest) { return this.admissions.applicantProfile(request.applicant.sub); }
  @UseGuards(ApplicantAuthGuard) @Get('public/applicants/applications') applicantApplications(@Req() request: ApplicantRequest) { return this.admissions.applicantApplications(request.applicant.sub); }
  @UseGuards(ApplicantAuthGuard) @Get('public/applicants/applications/:applicationNumber/document') @Header('Cache-Control', 'private, no-store') async applicantApplicationDocument(@Req() request: ApplicantRequest, @Param('applicationNumber') applicationNumber: string, @Res() response: Response) {
    const resource = await this.admissions.downloadApplicantApplicationDocument(request.applicant.sub, applicationNumber);
    response.setHeader('Content-Type', resource.contentType);
    response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(resource.fileName)}`);
    response.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (resource.body) resource.body.pipe(response); else response.end();
  }
  @UseGuards(ApplicantAuthGuard) @Post('public/applicants/applications/:applicationNumber/document') @Header('Cache-Control', 'no-store, private') @UseInterceptors(FileInterceptor('supportingDocument', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0, parts: 1 } })) uploadRequestedApplicantDocument(@Req() request: ApplicantRequest, @Param('applicationNumber') applicationNumber: string, @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined) { return this.admissions.uploadRequestedApplicantDocument(request.applicant.sub, applicationNumber, file); }
  @UseGuards(ApplicantAuthGuard) @Post('public/applicants/student-session') studentSession(@Req() request: ApplicantRequest, @Body() body: Record<string, unknown>) { return this.admissions.exchangeAcceptedApplicantSession(request.applicant.sub, body?.institutionId); }
  @Get('public/cycles/:slug') publicCycle(@Param('slug') slug: string) { return this.admissions.publicCycle(slug); }
  @UseGuards(ApplicantAuthGuard) @Post('public/cycles/:slug/applications') @Header('Cache-Control', 'no-store, private') @UseInterceptors(FileInterceptor('supportingDocument', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10, parts: 11 } })) submitApplication(@Param('slug') slug: string, @Body() body: Record<string, unknown>, @UploadedFile() file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined, @Req() request: ApplicantRequest) { return this.admissions.submitPublicApplication(slug, body, request.applicant.sub, file); }
  @Post('public/applications/lookup') publicApplicationLookup(@Body() body: Record<string, unknown>) { return this.admissions.publicApplicationLookup(body); }
  @Post('public/applications/:applicationNumber/payment') startPublicApplicationPayment(@Param('applicationNumber') applicationNumber: string, @Body() body: Record<string, unknown>) { return this.admissions.startPublicApplicationPayment(applicationNumber, body); }
  @Get('public/applications/:applicationNumber/payment-status') publicApplicationPaymentStatus(@Param('applicationNumber') applicationNumber: string) { return this.admissions.publicApplicationPaymentStatus(applicationNumber); }
  @Get('public/payments/callback') async paymentCallback(@Query() query: Record<string, string>, @Res() response: Response) { response.redirect(303, await this.admissions.handlePublicPaymentCallback(query)); }
  @Post('public/payments/webhook') flutterwaveWebhook(@Headers('verif-hash') signature: string | undefined, @Body() body: Record<string, unknown>) { return this.admissions.handleFlutterwaveWebhook(signature, body); }
}
