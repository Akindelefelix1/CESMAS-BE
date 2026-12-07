import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { LoginDto } from './login.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import type { AuthenticatedRequest } from './authenticated-request';
import { OnboardInstitutionDto } from './onboard.dto';
import { ResendInstitutionVerificationDto, VerifyInstitutionEmailDto } from './verify-institution-email.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login') login(@Body() dto: LoginDto) { return this.auth.login(dto.email, dto.password); }
  @Post('institutions') onboard(@Body() dto: OnboardInstitutionDto) { return this.auth.onboardInstitution(dto); }
  @Post('institutions/verify-email') verifyInstitutionEmail(@Body() dto: VerifyInstitutionEmailDto) { return this.auth.verifyInstitutionEmail(dto); }
  @Post('institutions/resend-verification') resendInstitutionVerification(@Body() dto: ResendInstitutionVerificationDto) { return this.auth.resendInstitutionVerification(dto); }
  @Post('refresh') refresh(@Body('refreshToken') token: string) { return this.auth.refresh(token); }
  @UseGuards(JwtAuthGuard) @Get('me') me(@Req() request: AuthenticatedRequest) { return request.authUser; }
  @UseGuards(JwtAuthGuard) @Post('logout') logout(@Req() request: AuthenticatedRequest) { return this.auth.logout(request.authUser.sub); }
}
