import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { StudentsService } from './students.service';

@ApiTags('students')
@UseGuards(JwtAuthGuard)
@Controller('students')
export class StudentsController {
  constructor(private readonly students: StudentsService) {}

  @Get() list(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.students.list(request.authUser.sub, query); }
  @Get(':studentNumber') get(@Req() request: AuthenticatedRequest, @Param('studentNumber') studentNumber: string) { return this.students.get(request.authUser.sub, studentNumber); }
  @Post() create(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.students.create(request.authUser.sub, body); }
  @Patch(':studentNumber') update(@Req() request: AuthenticatedRequest, @Param('studentNumber') studentNumber: string, @Body() body: Record<string, unknown>) { return this.students.update(request.authUser.sub, studentNumber, body); }
  @Delete() removeMany(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.students.removeMany(request.authUser.sub, body); }
  @Delete(':studentNumber') remove(@Req() request: AuthenticatedRequest, @Param('studentNumber') studentNumber: string) { return this.students.remove(request.authUser.sub, studentNumber); }
}
