import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VideoStatus } from '@prisma/client';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Response } from 'express';
import { PrismaService } from '../../config/database.service';
import { VideoValidationService } from './video-validation.service';

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);
  private readonly storagePath: string;
  private readonly maxUploadMb: number;
  private readonly statusCacheSeconds: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
    private readonly videoValidationService: VideoValidationService,
  ) {
    this.storagePath = path.resolve(config.get<string>('STORAGE_PATH') ?? './uploads');
    this.maxUploadMb = config.get<number>('MAX_UPLOAD_MB') ?? 200;
    this.statusCacheSeconds = config.get<number>('STATUS_CACHE_SECONDS') ?? 300;
  }

  async upload(
    videoFile: Express.Multer.File | undefined,
    gpxFile: Express.Multer.File | undefined,
  ) {
    if (!videoFile) {
      throw new BadRequestException({
        errorCode: 'UPLOAD_MISSING_FILE',
        message: 'Falta el archivo de video.',
      });
    }
    if (!gpxFile) {
      this.deleteFiles([path.dirname(videoFile.path)]);
      throw new BadRequestException({
        errorCode: 'UPLOAD_MISSING_GPX',
        message: 'Falta el archivo GPX.',
      });
    }

    this.validateFiles(videoFile, gpxFile);

    const hash = await this.computeHash(videoFile.path);

    const existing = await this.prisma.video.findUnique({ where: { fileHash: hash } });
    if (existing) {
      this.deleteFiles([path.dirname(videoFile.path)]);
      throw new ConflictException({
        errorCode: 'UPLOAD_DUPLICATE',
        message: 'Este video ya fue subido. Eliminá el anterior antes de reintentar.',
        existingVideoId: existing.id,
      });
    }

    const sanitizedFilename = this.sanitizeFilename(videoFile.originalname);
    let video: { id: number };

    try {
      video = await this.prisma.video.create({
        data: { filename: sanitizedFilename, filePath: '', fileHash: hash },
        select: { id: true },
      });
    } catch (e: any) {
      this.logger.error(`prisma.video.create falló: ${e?.message ?? e}`, e?.stack);
      this.deleteFiles([path.dirname(videoFile.path)]);
      if (e?.code === 'P2002') {
        const dup = await this.prisma.video.findUnique({ where: { fileHash: hash } });
        throw new ConflictException({
          errorCode: 'UPLOAD_DUPLICATE',
          message: 'Este video ya fue subido. Eliminá el anterior antes de reintentar.',
          existingVideoId: dup?.id,
        });
      }
      throw new InternalServerErrorException('Error al registrar el video.');
    }

    const finalDir = path.join(this.storagePath, 'videos', String(video.id));
    const finalVideoPath = path.join(finalDir, 'video.mp4');
    const finalGpxPath = path.join(finalDir, 'track.gpx');
    const tmpDir = path.dirname(videoFile.path);

    try {
      fs.mkdirSync(finalDir, { recursive: true });
      fs.renameSync(videoFile.path, finalVideoPath);
      fs.renameSync(gpxFile.path, finalGpxPath);
    } catch {
      await this.prisma.video.delete({ where: { id: video.id } });
      this.deleteFiles([tmpDir, finalDir]);
      throw new InternalServerErrorException('Error al mover los archivos al almacenamiento.');
    }

    this.deleteFiles([tmpDir]);

    await this.prisma.video.update({
      where: { id: video.id },
      data: { filePath: finalVideoPath },
    });

    const videoId = video.id;
    setImmediate(() => {
      this.videoValidationService.validate(videoId).catch((err) => {
        this.logger.error(`Error no manejado en validación del video ${videoId}: ${err}`);
      });
    });

    return { videoId, status: 'PENDING', filename: sanitizedFilename };
  }

  async findAll() {
    const videos = await this.prisma.video.findMany({
      orderBy: { uploadedAt: 'desc' },
      select: {
        id: true,
        filename: true,
        status: true,
        progress: true,
        uploadedAt: true,
        completedAt: true,
        _count: { select: { poles: true } },
      },
    });

    return videos.map((v) => ({
      id: v.id,
      filename: v.filename,
      status: v.status,
      progress: v.progress,
      uploadedAt: v.uploadedAt,
      completedAt: v.completedAt ?? null,
      polesDetected: v.status === VideoStatus.COMPLETED ? v._count.poles : null,
    }));
  }

  async findPoles(videoId: number) {
    const video = await this.prisma.video.findUnique({ where: { id: videoId }, select: { id: true } });
    if (!video) throw new NotFoundException('Video no encontrado');

    const poles = await this.prisma.pole.findMany({
      where: { videoId },
      orderBy: { trackId: 'asc' },
      select: {
        id: true,
        trackId: true,
        latitude: true,
        longitude: true,
        rawMidLatitude: true,
        rawMidLongitude: true,
        side: true,
        hasElectricity: true,
        plannedForFiber: true,
        lowConfidencePosition: true,
        installationNotes: true,
        measurementCount: true,
        avgConfidence: true,
        referenceFramePath: true,
      },
    });

    return poles.map((p) => ({
      ...p,
      referenceFrameUrl: `/api/poles/${p.id}/reference-frame`,
      referenceFramePath: undefined,
    }));
  }

  async findGpsTrack(videoId: number) {
    const video = await this.prisma.video.findUnique({ where: { id: videoId }, select: { id: true } });
    if (!video) throw new NotFoundException('Video no encontrado');

    const points = await this.prisma.gpsPoint.findMany({
      where: { videoId },
      orderBy: { offsetMs: 'asc' },
      select: { latitude: true, longitude: true, isOutlier: true },
    });

    const trackPoints: [number, number][] = [];
    const outliers: [number, number][] = [];

    for (const p of points) {
      if (p.isOutlier) outliers.push([p.latitude, p.longitude]);
      else trackPoints.push([p.latitude, p.longitude]);
    }

    return { videoId, trackPoints, outliers };
  }

  async getStatus(id: number, res: Response) {
    const video = await this.prisma.video.findUnique({
      where: { id },
      select: {
        id: true,
        filename: true,
        status: true,
        progress: true,
        errorMessage: true,
        uploadedAt: true,
        startedProcessingAt: true,
        completedAt: true,
        durationMs: true,
        fps: true,
        width: true,
        height: true,
        _count: { select: { poles: true } },
      },
    });

    if (!video) throw new NotFoundException('Video no encontrado');

    const terminal =
      video.status === VideoStatus.COMPLETED || video.status === VideoStatus.FAILED;
    res.setHeader(
      'Cache-Control',
      terminal ? `public, max-age=${this.statusCacheSeconds}` : 'no-store',
    );

    const totalFrames =
      video.fps == null || video.durationMs == null
        ? null
        : Math.round((video.fps * video.durationMs) / 1000);
    const framesProcessed =
      totalFrames === null ? null : Math.round((totalFrames * video.progress) / 100);

    return {
      id: video.id,
      filename: video.filename,
      status: video.status,
      progress: video.progress,
      error: video.errorMessage ?? null,
      uploadedAt: video.uploadedAt,
      startedProcessingAt: video.startedProcessingAt ?? null,
      completedAt: video.completedAt ?? null,
      videoMetadata: {
        durationMs: video.durationMs ?? null,
        fps: video.fps ?? null,
        width: video.width ?? null,
        height: video.height ?? null,
      },
      detectionStats: {
        polesDetected: video.status === VideoStatus.COMPLETED ? video._count.poles : null,
        framesProcessed,
        totalFrames,
      },
      resultUrl: video.status === VideoStatus.COMPLETED ? `/videos/${id}/poles` : null,
    };
  }

  async getAnnotatedVideoPath(id: number): Promise<string> {
    const video = await this.prisma.video.findUnique({ where: { id }, select: { id: true } });
    if (!video) throw new NotFoundException('Video no encontrado');

    const annotatedPath = path.join(this.storagePath, 'videos', String(id), 'annotated.mp4');
    if (!fs.existsSync(annotatedPath)) {
      throw new NotFoundException('Video anotado no disponible');
    }
    return annotatedPath;
  }

  private validateFiles(videoFile: Express.Multer.File, gpxFile: Express.Multer.File) {
    const maxBytes = this.maxUploadMb * 1024 * 1024;

    if (videoFile.size > maxBytes) {
      this.deleteFiles([path.dirname(videoFile.path)]);
      throw new BadRequestException({
        errorCode: 'UPLOAD_FILE_TOO_LARGE',
        message: `El video supera el límite de ${this.maxUploadMb} MB.`,
      });
    }
    if (!videoFile.originalname.toLowerCase().endsWith('.mp4')) {
      this.deleteFiles([path.dirname(videoFile.path)]);
      throw new BadRequestException({
        errorCode: 'UPLOAD_INVALID_FORMAT',
        message: 'Formato no soportado. Solo aceptamos MP4.',
      });
    }
    if (!gpxFile.originalname.toLowerCase().endsWith('.gpx')) {
      this.deleteFiles([path.dirname(videoFile.path)]);
      throw new BadRequestException({
        errorCode: 'UPLOAD_INVALID_FORMAT',
        message: 'El archivo GPS debe ser .gpx.',
      });
    }
  }

  private sanitizeFilename(filename: string): string {
    return (
      filename
        .replaceAll('..', '')
        .replaceAll(/[^\w.-]/g, '_')
        .substring(0, 255) || 'video.mp4'
    );
  }

  private computeHash(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (d) => hash.update(d));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  private deleteFiles(paths: string[]) {
    for (const p of paths) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  }
}
