import { Body, Controller, Delete, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ResearchService } from './research.service';

@ApiTags('research')
@UseGuards(JwtAuthGuard)
@Controller('research')
export class ResearchController {
  constructor(private readonly research: ResearchService) {}
  @Get() @Header('Cache-Control', 'no-store, private') list(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.research.list(request.authUser.sub, query); }
  @Post() @Header('Cache-Control', 'no-store, private') create(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.research.create(request.authUser.sub, body); }
  @Patch(':id') @Header('Cache-Control', 'no-store, private') update(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.research.update(request.authUser.sub, id, body); }
  @Delete(':id') @Header('Cache-Control', 'no-store, private') remove(@Req() request: AuthenticatedRequest, @Param('id') id: string) { return this.research.remove(request.authUser.sub, id); }
}
