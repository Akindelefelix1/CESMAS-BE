import { Body, Controller, Get, Param, Patch, Post, Delete, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { GradingService } from './grading.service';

@ApiTags('grading')
@UseGuards(JwtAuthGuard)
@Controller('grading')
export class GradingController {
  constructor(private readonly grading: GradingService) {}
  @Get('dashboard') dashboard(@Req() req: AuthenticatedRequest) { return this.grading.dashboard(req.authUser.sub); }
  @Get('courses') courses(@Req() req: AuthenticatedRequest) { return this.grading.courses(req.authUser.sub); }
  @Get('transcripts') transcripts(@Req() req: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.grading.transcripts(req.authUser.sub, query); }
  @Post('schemes') create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.grading.saveScheme(req.authUser.sub, body); }
  @Patch('schemes/:id') update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.grading.saveScheme(req.authUser.sub, body, id); }
  @Patch('schemes/:id/active') active(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.grading.setActive(req.authUser.sub, id, body); }
  @Delete('schemes/:id') remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) { return this.grading.removeScheme(req.authUser.sub, id); }
  @Put('approval-policy') policy(@Req() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.grading.savePolicy(req.authUser.sub, body); }
  @Get('gradebook') gradebook(@Req() req: AuthenticatedRequest, @Query('offeringId') offeringId: string) { return this.grading.gradebook(req.authUser.sub, offeringId); }
  @Put('gradebook/:studentNumber/:offeringId') saveMarks(@Req() req: AuthenticatedRequest, @Param('studentNumber') studentNumber: string, @Param('offeringId') offeringId: string, @Body() body: Record<string, unknown>) { return this.grading.saveMarks(req.authUser.sub, studentNumber, offeringId, body); }
  @Post('gradebook/:studentNumber/:offeringId/approve') approve(@Req() req: AuthenticatedRequest, @Param('studentNumber') studentNumber: string, @Param('offeringId') offeringId: string) { return this.grading.approve(req.authUser.sub, studentNumber, offeringId); }
}
