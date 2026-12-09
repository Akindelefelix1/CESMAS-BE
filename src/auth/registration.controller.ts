import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RegistrationService } from './registration.service';

@ApiTags('course registration')
@UseGuards(JwtAuthGuard)
@Controller('registration')
export class RegistrationController {
  constructor(private readonly registration: RegistrationService) {}

  @Get('dashboard') dashboard(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.registration.dashboard(request.authUser.sub, query); }
  @Get('selections') listSelections(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.registration.listRegistrations(request.authUser.sub, query); }
  @Post('offerings') createOffering(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.registration.createOffering(request.authUser.sub, body); }
  @Post('selections') submitSelections(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.registration.submitSelections(request.authUser.sub, body); }
  @Patch('selections/:registrationId') updateStatus(@Req() request: AuthenticatedRequest, @Param('registrationId') id: string, @Body() body: Record<string, unknown>) { return this.registration.updateStatus(request.authUser.sub, id, body); }
}
