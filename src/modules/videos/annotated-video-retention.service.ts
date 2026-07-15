import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';

const CHECK_INTERVAL_MS = 24 * 60 * 60_000; // una vez al día

@Injectable()
export class AnnotatedVideoRetentionService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AnnotatedVideoRetentionService.name);
  private readonly storagePath: string;
  private readonly retentionMs: number;

  constructor(config: ConfigService) {
    this.storagePath = path.resolve(config.get<string>('STORAGE_PATH') ?? './uploads');
    this.retentionMs =
      config.get<number>('ANNOTATED_VIDEO_RETENTION_DAYS', 7) * 24 * 60 * 60_000;
  }

  onApplicationBootstrap(): void {
    this.cleanup().catch((e: unknown) =>
      this.logger.error(`Error en cleanup inicial: ${e}`),
    );
    setInterval(() => {
      this.cleanup().catch((e: unknown) =>
        this.logger.error(`Error en cleanup: ${e}`),
      );
    }, CHECK_INTERVAL_MS);
  }

  private async cleanup(): Promise<void> {
    const videosDir = path.join(this.storagePath, 'videos');
    if (!fs.existsSync(videosDir)) return;

    const cutoff = Date.now() - this.retentionMs;
    let deletedCount = 0;

    for (const videoId of fs.readdirSync(videosDir)) {
      const annotatedPath = path.join(videosDir, videoId, 'annotated.mp4');
      if (!fs.existsSync(annotatedPath)) continue;

      const { mtimeMs } = fs.statSync(annotatedPath);
      if (mtimeMs < cutoff) {
        fs.unlinkSync(annotatedPath);
        deletedCount++;
      }
    }

    if (deletedCount > 0) {
      this.logger.log(`cleanup: ${deletedCount} video(s) anotado(s) eliminado(s) por retención`);
    }
  }
}
