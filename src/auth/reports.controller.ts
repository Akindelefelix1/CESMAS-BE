import { Body, Controller, Delete, Get, Header, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ReportsService } from './reports.service';

@ApiTags('reports')
@UseGuards(JwtAuthGuard)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('areas') @Header('Cache-Control', 'no-store, private') areas(@Req() request: AuthenticatedRequest) { return this.reports.availableAreas(request.authUser.sub); }
  @Get('sessions') @Header('Cache-Control', 'no-store, private') sessions(@Req() request: AuthenticatedRequest) { return this.reports.sessions(request.authUser.sub); }
  @Get('analytics') @Header('Cache-Control', 'no-store, private') analytics(@Req() request: AuthenticatedRequest, @Query('area') area: string, @Query('session') session: string) { return this.reports.analytics(request.authUser.sub, area, session); }
  @Get() @Header('Cache-Control', 'no-store, private') list(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.reports.list(request.authUser.sub, query); }
  @Post() @Header('Cache-Control', 'no-store, private') generate(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.reports.generate(request.authUser.sub, body); }
  @Get(':id') @Header('Cache-Control', 'no-store, private') get(@Req() request: AuthenticatedRequest, @Param('id') id: string) { return this.reports.get(request.authUser.sub, id); }
  @Delete(':id') @Header('Cache-Control', 'no-store, private') remove(@Req() request: AuthenticatedRequest, @Param('id') id: string) { return this.reports.remove(request.authUser.sub, id); }
}
