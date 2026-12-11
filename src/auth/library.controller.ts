import { Body, Controller, Delete, Get, Header, Param, Post, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from './authenticated-request';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LibraryService, type LibraryUploadFile } from './library.service';

@ApiTags('library')
@UseGuards(JwtAuthGuard)
@Controller('library')
export class LibraryController {
  constructor(private readonly library: LibraryService) {}
  @Get() @Header('Cache-Control', 'no-store, private') list(@Req() request: AuthenticatedRequest, @Query() query: Record<string, string>) { return this.library.list(request.authUser.sub, query); }
  @Post() @Header('Cache-Control', 'no-store, private') create(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.library.create(request.authUser.sub, body); }
  @Post('upload') @Header('Cache-Control', 'no-store, private') @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } })) upload(@Req() request: AuthenticatedRequest, @UploadedFile() file: LibraryUploadFile, @Body() body: Record<string, unknown>) { return this.library.upload(request.authUser.sub, file, body); }
  @Get(':id/file') @Header('Cache-Control', 'private, no-store') async file(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Res() response: Response) {
    const resource = await this.library.download(request.authUser.sub, id);
    response.setHeader('Content-Type', resource.contentType);
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(resource.fileName)}`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (resource.body) resource.body.pipe(response);
    else response.end();
  }
  @Post('import-legacy') @Header('Cache-Control', 'no-store, private') importLegacy(@Req() request: AuthenticatedRequest, @Body() body: Record<string, unknown>) { return this.library.importLegacy(request.authUser.sub, body); }
  @Delete(':id') @Header('Cache-Control', 'no-store, private') remove(@Req() request: AuthenticatedRequest, @Param('id') id: string) { return this.library.remove(request.authUser.sub, id); }
}
