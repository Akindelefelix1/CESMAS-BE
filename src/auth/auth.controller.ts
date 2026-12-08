import { Body, Controller, Get, Patch, Post, Req, UseGuards } from '@nestjs/common';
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

  @Post('login') login(@Body() dto: LoginDto) { return this.auth.login(dto.email, dto.password); }
  @Post('login-alerts/unsubscribe') unsubscribeLoginAlerts(@Body() dto: UnsubscribeLoginAlertsDto) { return this.auth.unsubscribeLoginAlerts(dto.token); }
  @Post('institutions') onboard(@Body() dto: OnboardInstitutionDto) { return this.auth.onboardInstitution(dto); }
  @Post('institutions/verify-email') verifyInstitutionEmail(@Body() dto: VerifyInstitutionEmailDto) { return this.auth.verifyInstitutionEmail(dto); }
  @Post('institutions/resend-verification') resendInstitutionVerification(@Body() dto: ResendInstitutionVerificationDto) { return this.auth.resendInstitutionVerification(dto); }
  @Post('refresh') refresh(@Body('refreshToken') token: string) { return this.auth.refresh(token); }
  @UseGuards(JwtAuthGuard) @Get('me') me(@Req() request: AuthenticatedRequest) { return request.authUser; }
  @UseGuards(JwtAuthGuard) @Get('profile') profile(@Req() request: AuthenticatedRequest) { return this.auth.getProfile(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Get('academic-structure') academicStructure(@Req() request: AuthenticatedRequest) { return this.auth.getAcademicStructure(request.authUser.sub); }
  @UseGuards(JwtAuthGuard) @Patch('academic-structure') updateAcademicStructure(@Req() request: AuthenticatedRequest, @Body() body: unknown) { return this.auth.updateAcademicStructure(request.authUser.sub, body); }
  @UseGuards(JwtAuthGuard) @Patch('profile') updateProfile(@Req() request: AuthenticatedRequest, @Body() dto: UpdateProfileDto) { return this.auth.updateProfile(request.authUser.sub, dto); }
  @UseGuards(JwtAuthGuard) @Post('logout') logout(@Req() request: AuthenticatedRequest) { return this.auth.logout(request.authUser.sub); }
}
