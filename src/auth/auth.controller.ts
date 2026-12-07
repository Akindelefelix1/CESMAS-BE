import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { LoginDto } from './login.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import type { Request } from 'express';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login') login(@Body() dto: LoginDto) { return this.auth.login(dto.email, dto.password); }
  @Post('refresh') refresh(@Body('refreshToken') token: string) { return this.auth.refresh(token); }
  @UseGuards(JwtAuthGuard) @Get('me') me(@Req() request: Request) { return request['authUser']; }
  @UseGuards(JwtAuthGuard) @Post('logout') logout(@Req() request: Request) { return this.auth.logout(String((request['authUser'] as { sub: string }).sub)); }
}
