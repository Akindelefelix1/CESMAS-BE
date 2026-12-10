import { Body, Controller, Delete, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { OfficeHoursService } from './office-hours.service';

@ApiTags('office-hours')
@UseGuards(JwtAuthGuard)
@Controller('office-hours')
export class OfficeHoursController {
  constructor(private readonly officeHours: OfficeHoursService) {}
  @Get('dashboard') @Header('Cache-Control', 'no-store, private') dashboard(@Req() req: AuthenticatedRequest, @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('search') search?: string, @Query('status') status?: string, @Query('staffId') staffId?: string) { return this.officeHours.dashboard(req.authUser.sub, { ...(page ? { page } : {}), ...(pageSize ? { pageSize } : {}), ...(search ? { search } : {}), ...(status ? { status } : {}), ...(staffId ? { staffId } : {}) }); }
  @Get('staff') @Header('Cache-Control', 'no-store, private') staff(@Req() req: AuthenticatedRequest) { return this.officeHours.staff(req.authUser.sub); }
  @Post() @Header('Cache-Control', 'no-store, private') create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.officeHours.create(req.authUser.sub, body); }
  @Patch(':id') @Header('Cache-Control', 'no-store, private') update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.officeHours.update(req.authUser.sub, id, body); }
  @Delete(':id') @Header('Cache-Control', 'no-store, private') remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) { return this.officeHours.remove(req.authUser.sub, id); }
  @Post(':id/book') @Header('Cache-Control', 'no-store, private') book(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.officeHours.book(req.authUser.sub, id, body); }
  @Delete(':id/book') @Header('Cache-Control', 'no-store, private') cancelBooking(@Req() req: AuthenticatedRequest, @Param('id') id: string) { return this.officeHours.cancelBooking(req.authUser.sub, id); }
}
