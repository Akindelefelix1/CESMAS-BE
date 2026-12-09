import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { AnnouncementsService } from './announcements.service';

@ApiTags('announcements')
@UseGuards(JwtAuthGuard)
@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get('options') options(@Req() req: AuthenticatedRequest) { return this.announcements.options(req.authUser.sub); }
  @Get() list(@Req() req: AuthenticatedRequest) { return this.announcements.list(req.authUser.sub); }
  @Post() create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.announcements.create(req.authUser.sub, body); }
  @Post(':id/retry-failed') retryFailed(@Req() req: AuthenticatedRequest, @Param('id') id: string) { return this.announcements.retryFailed(req.authUser.sub, id); }
}
