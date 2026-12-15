import { Body, Controller, Get, Header, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { AttendanceService } from './attendance.service';

@ApiTags('attendance')
@UseGuards(JwtAuthGuard)
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}
  @Get('dashboard') @Header('Cache-Control', 'no-store, private') dashboard(@Req() request: AuthenticatedRequest) { return this.attendance.dashboard(request.authUser.sub); }
  @Post('sessions') createSession(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.attendance.createSession(request.authUser.sub, body); }
  @Patch('sessions/:sessionId') updateSession(@Req() request: AuthenticatedRequest, @Param('sessionId') sessionId: string, @Body() body: Record<string, unknown>) { return this.attendance.updateSession(request.authUser.sub, sessionId, body); }
  @Patch('sessions/:sessionId/status') updateStatus(@Req() request: AuthenticatedRequest, @Param('sessionId') sessionId: string, @Body() body: Record<string, unknown>) { return this.attendance.updateSessionStatus(request.authUser.sub, sessionId, body.status); }
  @Post('sessions/:sessionId/check-in') checkIn(@Req() request: AuthenticatedRequest, @Param('sessionId') sessionId: string, @Body() body: Record<string, unknown>) { return this.attendance.checkIn(request.authUser.sub, sessionId, body); }
  @Patch('sessions/:sessionId/students/:studentId') markStudent(@Req() request: AuthenticatedRequest, @Param('sessionId') sessionId: string, @Param('studentId') studentId: string, @Body() body: Record<string, unknown>) { return this.attendance.markStudent(request.authUser.sub, sessionId, studentId, body); }
  @Get('students/:studentId/summary') @Header('Cache-Control', 'no-store, private') studentSummary(@Req() request: AuthenticatedRequest, @Param('studentId') studentId: string) { return this.attendance.studentSummary(request.authUser.sub, studentId); }
}
