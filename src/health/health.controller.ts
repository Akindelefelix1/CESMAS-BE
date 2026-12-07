import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../storage/storage.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  @Get()
  @ApiOperation({ summary: 'Check API process health' })
  check(): { status: 'ok'; service: string; timestamp: string } {
    return { status: 'ok', service: 'cesmas-api', timestamp: new Date().toISOString() };
  }

  @Get('integrations')
  @ApiOperation({ summary: 'Verify Postgres and Object Storage connectivity with a temporary round trip' })
  async checkIntegrations(): Promise<{ status: 'ok'; postgres: 'ok'; objectStorage: 'ok' }> {
    await this.prisma.$queryRaw`SELECT 1`;
    await this.storage.verifyRoundTrip();
    return { status: 'ok', postgres: 'ok', objectStorage: 'ok' };
  }
}
