import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as ffmpeg from 'fluent-ffmpeg';
import GpxParser from 'gpxparser';
import { VideoStatus } from '@prisma/client';
import { PrismaService } from '../../config/database.service';
import { VIDEO_PROCESSING_QUEUE } from '../../queue/queue.module';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ffprobeStatic = require('ffprobe-static') as { path: string };

interface VideoMetadata {
  durationMs: number;
  fps: number;
  width: number;
  height: number;
  codec: string;
}

@Injectable()
export class VideoValidationService {
  private readonly logger = new Logger(VideoValidationService.name);
  private readonly coverageMarginMs: number;
  private readonly maxWidth: number;
  private readonly maxHeight: number;
  private readonly acceptedCodecs: string[];

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE) private readonly queue: Queue,
  ) {
    this.coverageMarginMs =
      (config.get<number>('GPX_COVERAGE_MARGIN_SECONDS') ?? 5) * 1000;
    this.maxWidth = config.get<number>('MAX_VIDEO_WIDTH') ?? 1920;
    this.maxHeight = config.get<number>('MAX_VIDEO_HEIGHT') ?? 1080;
    this.acceptedCodecs = (config.get<string>('ACCEPTED_VIDEO_CODECS') ?? 'h264')
      .split(',')
      .map((c) => c.trim().toLowerCase());

    ffmpeg.setFfprobePath(ffprobeStatic.path);
  }

  async validate(videoId: number): Promise<void> {
    const video = await this.prisma.video.findUnique({
      where: { id: videoId },
      select: { filePath: true, uploadedAt: true },
    });

    if (!video) {
      this.logger.error(`Video ${videoId} no encontrado para validación`);
      return;
    }

    const videoPath = video.filePath;
    const gpxPath = path.join(path.dirname(videoPath), 'track.gpx');

    // 1. Extraer metadatos del video con ffprobe
    let metadata: VideoMetadata;
    try {
      metadata = await this.extractVideoMetadata(videoPath);
    } catch (err) {
      this.logger.debug(`ffprobe error para video ${videoId}: ${err}`);
      await this.failVideo(
        videoId,
        'VALIDATION_VIDEO_UNREADABLE',
        'No se pudo leer el video con ffprobe.',
      );
      return;
    }

    // 2. Validar codec
    if (!this.acceptedCodecs.includes(metadata.codec.toLowerCase())) {
      await this.failVideo(
        videoId,
        'UPLOAD_INVALID_FORMAT',
        `Codec "${metadata.codec}" no soportado. Codecs aceptados: ${this.acceptedCodecs.join(', ')}.`,
      );
      return;
    }

    // 3. Validar resolución (comparando por lado mayor/menor para no penalizar videos verticales)
    const longSide = Math.max(metadata.width, metadata.height);
    const shortSide = Math.min(metadata.width, metadata.height);
    const maxLongSide = Math.max(this.maxWidth, this.maxHeight);
    const maxShortSide = Math.min(this.maxWidth, this.maxHeight);
    if (longSide > maxLongSide || shortSide > maxShortSide) {
      await this.failVideo(
        videoId,
        'VALIDATION_RESOLUTION_TOO_HIGH',
        `Resolución ${metadata.width}×${metadata.height} supera el máximo de ${this.maxWidth}×${this.maxHeight}.`,
      );
      return;
    }

    // 4. Parsear GPX
    let gpxPoints: Array<{ lat: number; lon: number; time: Date }>;
    try {
      gpxPoints = await this.parseGpx(gpxPath);
    } catch (err) {
      this.logger.debug(`gpxparser error para video ${videoId}: ${err}`);
      await this.failVideo(
        videoId,
        'VALIDATION_GPX_INVALID',
        'El archivo GPX no es XML válido o no tiene tracks.',
      );
      return;
    }

    // 5. Verificar mínimo de puntos
    if (gpxPoints.length < 2) {
      await this.failVideo(
        videoId,
        'VALIDATION_GPX_TOO_FEW_POINTS',
        `El GPX contiene ${gpxPoints.length} punto(s). Se requieren al menos 2 para interpolación.`,
      );
      return;
    }

    const gpxStart = gpxPoints[0].time;
    const gpxEnd = gpxPoints.at(-1)!.time;

    // 6. Warning si el GPX es de más de 30 días atrás respecto al uploadedAt
    const daysDiff =
      Math.abs(video.uploadedAt.getTime() - gpxStart.getTime()) /
      (1000 * 60 * 60 * 24);
    if (daysDiff > 30) {
      this.logger.warn(
        `Video ${videoId}: la fecha del GPX (${gpxStart.toISOString()}) ` +
          `difiere de uploadedAt (${video.uploadedAt.toISOString()}) en ${Math.round(daysDiff)} días`,
      );
    }

    // 7. Verificar cobertura temporal: gpxDuration + margin >= videoDuration
    //    Plan A: gpxStart ≈ videoStart (operador aprieta ambos a la vez)
    //    gpxEnd >= videoStart + videoDuration - margin
    //    => gpxDuration >= videoDuration - margin
    const gpxDurationMs = gpxEnd.getTime() - gpxStart.getTime();
    if (gpxDurationMs < metadata.durationMs - this.coverageMarginMs) {
      await this.failVideo(
        videoId,
        'VALIDATION_GPX_NOT_COVERING_VIDEO',
        `El GPX cubre ${(gpxDurationMs / 1000).toFixed(1)}s pero el video dura ` +
          `${(metadata.durationMs / 1000).toFixed(1)}s ` +
          `(margen: ${this.coverageMarginMs / 1000}s).`,
      );
      return;
    }

    // Todo OK: persistir metadatos y encolar
    await this.prisma.video.update({
      where: { id: videoId },
      data: {
        durationMs: metadata.durationMs,
        fps: metadata.fps,
        width: metadata.width,
        height: metadata.height,
      },
    });

    await this.queue.add(
      'process-video',
      { videoId },
      { attempts: 1, removeOnComplete: true, removeOnFail: false },
    );

    this.logger.log(`Video ${videoId} validado y encolado para procesamiento`);
  }

  private extractVideoMetadata(filePath: string): Promise<VideoMetadata> {
    return new Promise((resolve, reject) => {
      ffmpeg.ffprobe(filePath, (err, data) => {
        if (err) return reject(err);

        const videoStream = data.streams.find((s) => s.codec_type === 'video');
        if (!videoStream) return reject(new Error('No se encontró stream de video'));

        const durationMs = Math.round((data.format.duration ?? 0) * 1000);

        let fps = 30;
        if (videoStream.r_frame_rate) {
          const [num, den] = videoStream.r_frame_rate.split('/').map(Number);
          if (den && den !== 0) {
            fps = Math.round((num / den) * 100) / 100;
          }
        }

        resolve({
          durationMs,
          fps,
          width: videoStream.width ?? 0,
          height: videoStream.height ?? 0,
          codec: videoStream.codec_name ?? '',
        });
      });
    });
  }

  private async parseGpx(
    filePath: string,
  ): Promise<Array<{ lat: number; lon: number; time: Date }>> {
    const content = await fs.promises.readFile(filePath, 'utf-8');
    const parser = new GpxParser();
    parser.parse(content);

    if (!parser.tracks?.length) {
      throw new Error('El GPX no contiene tracks');
    }

    const points = parser.tracks
      .flatMap((track) => track.points ?? [])
      .filter((p) => p.time instanceof Date && !Number.isNaN(p.time.getTime()));

    return points.map((p) => ({ lat: p.lat, lon: p.lon, time: p.time }));
  }

  private async failVideo(
    videoId: number,
    errorCode: string,
    message: string,
  ): Promise<void> {
    this.logger.warn(
      `Video ${videoId} falló validación — ${errorCode}: ${message}`,
    );
    await this.prisma.video.update({
      where: { id: videoId },
      data: {
        status: VideoStatus.FAILED,
        errorMessage: `${errorCode}: ${message}`,
      },
    });
  }
}
