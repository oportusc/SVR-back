import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import type { Response } from 'express';
import { PrismaService } from '../config/database.service';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.module';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE) private readonly queue: Queue,
  ) {}

  @Get()
  async check(@Res() res: Response): Promise<void> {
    let db = 'up';
    let redis = 'up';

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      db = 'down';
    }

    try {
      await this.queue.isPaused();
    } catch {
      redis = 'down';
    }

    const healthy = db === 'up' && redis === 'up';
    res
      .status(healthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE)
      .json({ status: healthy ? 'ok' : 'degraded', redis, db });
  }
}
