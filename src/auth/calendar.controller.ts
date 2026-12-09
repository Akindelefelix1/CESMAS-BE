import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { CalendarService } from './calendar.service';

@ApiTags('calendar')
@UseGuards(JwtAuthGuard)
@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('options') options(@Req() req: AuthenticatedRequest) { return this.calendar.options(req.authUser.sub); }
  @Get('events') list(@Req() req: AuthenticatedRequest) { return this.calendar.list(req.authUser.sub); }
  @Post('events') create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.calendar.create(req.authUser.sub, body); }
  @Patch('events/:id') update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.calendar.update(req.authUser.sub, id, body); }
  @Post('events/:id/review') review(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.calendar.review(req.authUser.sub, id, body); }
}
