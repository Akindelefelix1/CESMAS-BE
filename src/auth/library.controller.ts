import { Body, Controller, Delete, Get, Header, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LibraryService } from './library.service';

@ApiTags('library')
@UseGuards(JwtAuthGuard)
@Controller('library')
export class LibraryController {
  constructor(private readonly library: LibraryService) {}
  @Get() @Header('Cache-Control', 'no-store, private') list(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.library.list(request.authUser.sub, query); }
  @Post() @Header('Cache-Control', 'no-store, private') create(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.library.create(request.authUser.sub, body); }
  @Post('import-legacy') @Header('Cache-Control', 'no-store, private') importLegacy(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.library.importLegacy(request.authUser.sub, body); }
  @Delete(':id') @Header('Cache-Control', 'no-store, private') remove(@Req() request: AuthenticatedRequest, @Param('id') id: string) { return this.library.remove(request.authUser.sub, id); }
}
