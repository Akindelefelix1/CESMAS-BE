import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { DefermentsService } from './deferments.service';
import { JwtAuthGuard } from './jwt-auth.guard';

@ApiTags('deferments')
@UseGuards(JwtAuthGuard)
@Controller('deferments')
export class DefermentsController {
  constructor(private readonly deferments: DefermentsService) {}

  @Get() @Header('Cache-Control', 'no-store, private') list(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) {
    return this.deferments.list(request.authUser.sub, query);
  }

  @Post() @Header('Cache-Control', 'no-store, private') create(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    return this.deferments.create(request.authUser.sub, body);
  }

  @Patch(':id/review') @Header('Cache-Control', 'no-store, private') review(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.deferments.review(request.authUser.sub, id, body);
  }
}
