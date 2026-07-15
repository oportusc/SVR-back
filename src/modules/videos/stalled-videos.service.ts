import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VideoStatus } from '@prisma/client';
import { PrismaService } from '../../config/database.service';

const PROCESSING_STATUSES = [
  VideoStatus.PROCESSING_DETECTION,
  VideoStatus.PROCESSING_GPS_SYNC,
  VideoStatus.PROCESSING_POSITION,
  VideoStatus.PROCESSING_PERSIST,
];

@Injectable()
export class StalledVideosService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StalledVideosService.name);
  private readonly intervalMs: number;
  private readonly maxProcessingMs: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.intervalMs =
      config.get<number>('STALLED_CHECK_INTERVAL_MINUTES', 5) * 60_000;
    this.maxProcessingMs =
      config.get<number>('MAX_PROCESSING_MINUTES', 20) * 60_000;
  }

  onApplicationBootstrap(): void {
    setInterval(() => {
      this.detectStalled().catch((e: unknown) =>
        this.logger.error(`Error en detectStalled: ${e}`),
      );
    }, this.intervalMs);
  }

  private async detectStalled(): Promise<void> {
    const cutoff = new Date(Date.now() - this.maxProcessingMs);
    const result = await this.prisma.video.updateMany({
      where: {
        status: { in: PROCESSING_STATUSES },
        startedProcessingAt: { lt: cutoff },
      },
      data: {
        status: VideoStatus.FAILED,
        errorMessage: 'El procesamiento se interrumpió. Eliminá y reintentá',
        completedAt: new Date(),
      },
    });

    if (result.count > 0) {
      this.logger.warn(
        `detectStalled: ${result.count} video(s) marcados FAILED por timeout`,
      );
    }
  }
}
