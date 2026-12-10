import { Body, Controller, Delete, Get, Patch, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { LoginDto } from './login.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import type { AuthenticatedRequest } from './authenticated-request';
import { OnboardInstitutionDto } from './onboard.dto';
import { ResendInstitutionVerificationDto, VerifyInstitutionEmailDto } from './verify-institution-email.dto';
import { UnsubscribeLoginAlertsDto, UpdateProfileDto } from './update-profile.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login') login(@Body() dto: LoginDto) { return this.auth.login(dto.email, dto.password, dto.rememberMe === true); }
  @Post('login-alerts/unsubscribe') unsubscribeLoginAlerts(@Body() dto: UnsubscribeLoginAlertsDto) { return this.auth.unsubscribeLoginAlerts(dto.token); }
  @Post('invitations/accept') acceptInstitutionInvitation(@Body() body: { token?: unknown; name?: unknown; password?: unknown }) { return this.auth.acceptInstitutionInvitation(body); }
  @Post('institutions') onboard(@Body() dto: OnboardInstitutionDto) { return this.auth.onboardInstitution(dto); }
  @Post('institutions/verify-email') verifyInstitutionEmail(@Body() dto: VerifyInstitutionEmailDto) { return this.auth.verifyInstitutionEmail(dto); }
  @Post('institutions/resend-verification') resendInstitutionVerification(@Body() dto: ResendInstitutionVerificationDto) { return this.auth.resendInstitutionVerification(dto); }
  @Post('refresh') refresh(@Body('refreshToken') token: string) { return this.auth.refresh(token); }
  @UseGuards(JwtAuthGuard) @Get('me') me(@Req() request: AuthenticatedRequest) { return request.authUser; }
  @UseGuards(JwtAuthGuard) @Get('profile') profile(@Req() request: AuthenticatedRequest) { return this.auth.getProfile(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Get('institution-settings') institutionSettings(@Req() request: AuthenticatedRequest) { return this.auth.getInstitutionSettings(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Patch('institution-settings') updateInstitutionSettings(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.auth.updateInstitutionSettings(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Get('access-policy') accessPolicy(@Req() request: AuthenticatedRequest) { return this.auth.getAccessPolicy(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Get('role-permissions') rolePermissions(@Req() request: AuthenticatedRequest, @Query('role') role: string) { return this.auth.getRolePermissions(request.authUser.sub, role); }
  @UseGuards(JwtAuthGuard) @Patch('role-permissions') updateRolePermissions(@Req() request: AuthenticatedRequest, @Body() body: { role?: unknown; modules?: unknown }) { return this.auth.updateRolePermissions(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Get('institution-roles') institutionRoles(@Req() request: AuthenticatedRequest) { return this.auth.listInstitutionRoles(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Post('institution-roles') createInstitutionRole(@Req() request: AuthenticatedRequest, @Body() body: { name?: unknown }) { return this.auth.createInstitutionRole(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Patch('institution-roles/:roleId') renameInstitutionRole(@Req() request: AuthenticatedRequest, @Param('roleId') roleId: string, @Body() body: { name?: unknown }) { return this.auth.renameInstitutionRole(request.authUser.sub, roleId, body); }
  @UseGuards(JwtAuthGuard) @Delete('institution-roles/:roleId') deleteInstitutionRole(@Req() request: AuthenticatedRequest, @Param('roleId') roleId: string) { return this.auth.deleteInstitutionRole(request.authUser.sub, roleId); }
  @UseGuards(JwtAuthGuard) @Get('institution-members') institutionMembers(@Req() request: AuthenticatedRequest) { return this.auth.listInstitutionMembers(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Post('invitations') inviteInstitutionMember(@Req() request: AuthenticatedRequest, @Body() body: { email?: unknown; role?: unknown }) { return this.auth.inviteInstitutionMember(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Post('invitations/:invitationId/resend') resendInstitutionInvitation(@Req() request: AuthenticatedRequest, @Param('invitationId') invitationId: string) { return this.auth.resendInstitutionInvitation(request.authUser.sub, invitationId); }
  @UseGuards(JwtAuthGuard) @Patch('institution-members/:memberId') updateInstitutionMember(@Req() request: AuthenticatedRequest, @Param('memberId') memberId: string, @Body() body: { role?: unknown; active?: unknown }) { return this.auth.updateInstitutionMember(request.authUser.sub, memberId, body); }
  @UseGuards(JwtAuthGuard) @Get('academic-structure') academicStructure(@Req() request: AuthenticatedRequest) { return this.auth.getAcademicStructure(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Patch('academic-structure') updateAcademicStructure(@Req() request: AuthenticatedRequest, @Body() body: unknown) { return this.auth.updateAcademicStructure(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Patch('profile') updateProfile(@Req() request: AuthenticatedRequest, @Body() dto: UpdateProfileDto) { return this.auth.updateProfile(request.authUser.sub, dto); }
  @UseGuards(JwtAuthGuard) @Post('logout') logout(@Req() request: AuthenticatedRequest) { return this.auth.logout(request.authUser.sub); }
}
