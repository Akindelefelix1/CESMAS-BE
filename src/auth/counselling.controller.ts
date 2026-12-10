import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { CounsellingService } from './counselling.service';
import { JwtAuthGuard } from './jwt-auth.guard';

@ApiTags('counselling')
@UseGuards(JwtAuthGuard)
@Controller('counselling')
export class CounsellingController {
  constructor(private readonly counselling: CounsellingService) {}
  @Get() @Header('Cache-Control', 'no-store, private') list(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.counselling.list(request.authUser.sub, query); }
  @Post('categories') @Header('Cache-Control', 'no-store, private') createCategory(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.counselling.createCategory(request.authUser.sub, body); }
  @Patch('categories/:id') @Header('Cache-Control', 'no-store, private') updateCategory(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.counselling.updateCategory(request.authUser.sub, id, body); }
  @Post('requests') @Header('Cache-Control', 'no-store, private') createRequest(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.counselling.createRequest(request.authUser.sub, body); }
  @Patch('requests/:id') @Header('Cache-Control', 'no-store, private') updateRequest(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) { return this.counselling.updateRequest(request.authUser.sub, id, body); }
  @Patch('requests/:id/cancel') @Header('Cache-Control', 'no-store, private') cancelRequest(@Req() request: AuthenticatedRequest, @Param('id') id: string) { return this.counselling.cancelRequest(request.authUser.sub, id); }
}
