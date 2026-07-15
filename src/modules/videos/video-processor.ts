import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import * as fs from 'node:fs';
import * as path from 'node:path';
import GpxParser from 'gpxparser';
import { PoleSide, VideoStatus } from '@prisma/client';
import { PrismaService } from '../../config/database.service';
import { VIDEO_PROCESSING_QUEUE } from '../../queue/queue.module';
import type { OutputJson } from './output-json.types';

interface GpsRecord {
  offsetMs: number;
  latitude: number;
  longitude: number;
  altitude: number | null;
  speedKmh: number;
  isOutlier: boolean;
}

interface MeasurementData {
  frameNumber: number;
  offsetMs: number;
  confidence: number;
  bboxX1: number;
  bboxY1: number;
  bboxX2: number;
  bboxY2: number;
  cameraLatitude: number;
  cameraLongitude: number;
  lowConfidenceSync: boolean;
}

interface PoleData {
  trackId: number;
  latitude: number;
  longitude: number;
  rawMidLatitude: number;
  rawMidLongitude: number;
  side: PoleSide;
  headingDegrees: number | null;
  firstFrameNum: number;
  lastFrameNum: number;
  referenceFramePath: string | null;
  measurementCount: number;
  avgConfidence: number;
  positionStdDevMeters: number;
  lowConfidencePosition: boolean;
  measurements: MeasurementData[];
}

// El decorador se evalúa antes de que Nest inicialice el ConfigModule, así que la
// concurrencia se lee directo de process.env en vez de vía ConfigService.
@Processor(VIDEO_PROCESSING_QUEUE, {
  concurrency: Number(process.env.VIDEO_PROCESSING_CONCURRENCY) || 1,
})
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  // US-04
  private readonly storagePath: string;
  private readonly geolomapperUrl: string;
  private readonly modelPath: string;
  private readonly tracker: string;
  private readonly confidence: number;
  private readonly frameSkip: number;
  private readonly inferenceSize: number;
  private readonly warmupSeconds: number;
  private readonly maxProcessingMs: number;
  private readonly debugMode: boolean;
  private readonly progressReportEvery: number;
  private readonly bboxPadding: number;
  private readonly jpegQuality: number;
  // US-05
  private readonly gpsMaxSpeedKmh: number;
  private readonly gpsGapWarningSec: number;
  private readonly syncOffsetMs: number;
  // US-06
  private readonly minMeasurementsPerPole: number;
  private readonly includeLowConfidenceInMedian: boolean;
  private readonly lowConfidencePositionThreshold: number;
  private readonly positionStddevWarnMeters: number;
  private readonly enableLateralOffset: boolean;
  private readonly lateralOffsetMeters: number;
  private readonly lateralAmbiguityBand: number;
  private readonly spatialDeduplicationThresholdMeters: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    super();
    this.storagePath = config.get<string>('STORAGE_PATH', './uploads');
    this.geolomapperUrl = config.get<string>('GEOLOMAPPER_URL', 'http://geolomapper:8000');
    this.modelPath = config.get<string>('MODEL_PATH', '/models/poles.pt');
    this.tracker = config.get<string>('TRACKER', 'botsort');
    this.confidence = config.get<number>('CONFIDENCE_THRESHOLD', 0.5);
    this.frameSkip = config.get<number>('FRAME_SKIP', 1);
    this.inferenceSize = config.get<number>('INFERENCE_SIZE', 640);
    this.warmupSeconds = config.get<number>('WARMUP_SECONDS', 2);
    this.maxProcessingMs =
      (config.get<number>('MAX_PROCESSING_MINUTES', 20)) * 60_000;
    this.debugMode = config.get<string>('DEBUG_MODE', 'false') === 'true';
    this.progressReportEvery = config.get<number>('PROGRESS_REPORT_EVERY', 30);
    this.bboxPadding = config.get<number>('BBOX_PADDING_PERCENT', 0.1);
    this.jpegQuality = config.get<number>('JPEG_QUALITY', 85);
    this.gpsMaxSpeedKmh = config.get<number>('GPS_MAX_SPEED_KMH', 150);
    this.gpsGapWarningSec = config.get<number>('GPS_GAP_WARNING_SECONDS', 10);
    this.syncOffsetMs = config.get<number>('SYNC_OFFSET_MS', 0);
    this.minMeasurementsPerPole = config.get<number>('MIN_MEASUREMENTS_PER_POLE', 5);
    this.includeLowConfidenceInMedian =
      config.get<string>('INCLUDE_LOW_CONFIDENCE_IN_MEDIAN', 'true') !== 'false';
    this.lowConfidencePositionThreshold = config.get<number>(
      'LOW_CONFIDENCE_POSITION_THRESHOLD', 0.5,
    );
    this.positionStddevWarnMeters = config.get<number>('POSITION_STDDEV_WARN_METERS', 30);
    this.enableLateralOffset =
      config.get<string>('ENABLE_LATERAL_OFFSET', 'true') !== 'false';
    this.lateralOffsetMeters = config.get<number>('LATERAL_OFFSET_METERS', 3);
    this.lateralAmbiguityBand = config.get<number>('LATERAL_AMBIGUITY_BAND', 0.1);
    this.spatialDeduplicationThresholdMeters = config.get<number>(
      'SPATIAL_DEDUPLICATION_THRESHOLD_METERS',
      50,
    );
  }

  async process(job: Job<{ videoId: number }>): Promise<void> {
    const { videoId } = job.data;

    const video = await this.prisma.video.findUnique({ where: { id: videoId } });
    if (!video) {
      this.logger.warn(`Video ${videoId} no encontrado en BD; job descartado`);
      return;
    }

    const videoDir = path.join(this.storagePath, 'videos', String(videoId));
    const videoPath = path.join(videoDir, 'video.mp4');
    const outputJsonPath = path.join(videoDir, 'output.json');
    const annotatedVideoPath = path.join(videoDir, 'annotated.mp4');
    const framesDir = path.join(videoDir, 'frames');
    const logPath = path.join(videoDir, 'processing.log');
    const gpxPath = path.join(videoDir, 'track.gpx');

    // ── US-04: detección con YOLO + BoT-SORT ─────────────────────────────
    try {
      await this.prisma.video.update({
        where: { id: videoId },
        data: {
          status: VideoStatus.PROCESSING_DETECTION,
          startedProcessingAt: new Date(),
        },
      });
      await this.callGeolomapper(videoId, videoPath, outputJsonPath, annotatedVideoPath, framesDir, logPath);
    } catch (err) {
      await this.failVideo(videoId, errMessage(err));
      return;
    }

    let outputJson: OutputJson;
    try {
      const raw = await fs.promises.readFile(outputJsonPath, 'utf-8');
      outputJson = JSON.parse(raw) as OutputJson;
    } catch {
      await this.failVideo(
        videoId,
        'PROCESSING_OUTPUT_UNREADABLE: No se pudo leer output.json',
      );
      return;
    }

    // ── US-05: sincronización GPS ─────────────────────────────────────────
    let gpsRecords: GpsRecord[];
    try {
      await this.prisma.video.update({
        where: { id: videoId },
        data: { status: VideoStatus.PROCESSING_GPS_SYNC },
      });
      gpsRecords = await this.parseGpsRecords(gpxPath);
    } catch (err) {
      await this.failVideo(videoId, `PROCESSING_GPS_SYNC_FAILED: ${errMessage(err)}`);
      return;
    }

    // ── US-06: derivar posición de postes ─────────────────────────────────
    let poles: PoleData[];
    try {
      await this.prisma.video.update({
        where: { id: videoId },
        data: { status: VideoStatus.PROCESSING_POSITION },
      });
      poles = this.derivePoles(outputJson, gpsRecords, video.width ?? 1920);
    } catch (err) {
      await this.failVideo(videoId, `PROCESSING_POSITION_FAILED: ${errMessage(err)}`);
      return;
    }

    // ── US-07: persistencia atómica ───────────────────────────────────────
    try {
      await this.prisma.video.update({
        where: { id: videoId },
        data: { status: VideoStatus.PROCESSING_PERSIST },
      });
      await this.persistResults(videoId, gpsRecords, poles);
    } catch (err) {
      await this.failVideo(videoId, `PERSIST_TRANSACTION_FAILED: ${errMessage(err)}`);
      return;
    }

    if (!this.debugMode) {
      fs.promises.unlink(outputJsonPath).catch(() => {});
    }
  }

  // ── US-04 ─────────────────────────────────────────────────────────────────

  private async callGeolomapper(
    videoId: number,
    videoPath: string,
    outputJsonPath: string,
    annotatedVideoPath: string,
    framesDir: string,
    logPath: string,
  ): Promise<void> {
    let createRes: Response;
    try {
      createRes = await fetch(`${this.geolomapperUrl}/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoPath,
          outputJsonPath,
          outputVideoPath: annotatedVideoPath,
          framesDir,
          logPath,
          modelPath:    this.modelPath,
          tracker:      this.tracker,
          confidence:   this.confidence,
          frameSkip:    this.frameSkip,
          inferenceSize: this.inferenceSize,
          warmupSeconds: this.warmupSeconds,
          bboxPadding:  this.bboxPadding,
          jpegQuality:  this.jpegQuality,
          progressEvery: this.progressReportEvery,
          debugMode:    this.debugMode,
        }),
      });
    } catch (err) {
      throw new Error(`GEOLOMAPPER_UNAVAILABLE: No se pudo conectar al servicio: ${errMessage(err)}`);
    }

    if (!createRes.ok) {
      throw new Error(`GEOLOMAPPER_UNAVAILABLE: POST /jobs respondió ${createRes.status}`);
    }

    const { jobId } = (await createRes.json()) as { jobId: string };

    return new Promise((resolve, reject) => {
      let settled = false;

      const settle = (fn: () => void): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutHandle);
          clearInterval(pollHandle);
          fn();
        }
      };

      const timeoutHandle = setTimeout(() => {
        settle(() =>
          reject(new Error('PROCESSING_TIMEOUT: El job de geolomapper superó el tiempo límite')),
        );
      }, this.maxProcessingMs);

      const pollHandle = setInterval(() => {
        fetch(`${this.geolomapperUrl}/jobs/${jobId}`)
          .then((res) => {
            if (!res.ok) return;
            return res.json();
          })
          .then((job: { status: string; progress: number; error?: string } | undefined) => {
            if (!job) return;

            this.prisma.video
              .update({ where: { id: videoId }, data: { progress: job.progress } })
              .catch((e: unknown) =>
                this.logger.warn(`No se pudo actualizar progreso del video ${videoId}: ${e}`),
              );

            if (job.status === 'done') {
              settle(() => resolve());
            } else if (job.status === 'failed') {
              settle(() =>
                reject(new Error(`PROCESSING_FAILED: ${job.error ?? '(sin detalle)'}`)),
              );
            }
          })
          .catch((e: unknown) =>
            this.logger.warn(`Error al consultar geolomapper job ${jobId}: ${e}`),
          );
      }, 2_000);
    });
  }

  // ── US-05 ─────────────────────────────────────────────────────────────────

  private async parseGpsRecords(gpxPath: string): Promise<GpsRecord[]> {
    const content = await fs.promises.readFile(gpxPath, 'utf-8');
    const parser = new GpxParser();
    parser.parse(content);

    if (!parser.tracks?.length) throw new Error('El GPX no contiene tracks');

    const points = parser.tracks
      .flatMap((t) => t.points ?? [])
      .filter((p) => p.time instanceof Date && !Number.isNaN(p.time.getTime()))
      .sort((a, b) => a.time.getTime() - b.time.getTime());

    if (points.length < 2)
      throw new Error(`El GPX tiene solo ${points.length} punto(s) válido(s)`);

    const t0 = points[0].time.getTime();
    const gapThresholdMs = this.gpsGapWarningSec * 1000;

    const records: GpsRecord[] = points.map((p, i) => {
      let speedKmh = 0;
      if (i > 0) {
        const prev = points[i - 1];
        const dtSec = (p.time.getTime() - prev.time.getTime()) / 1000;
        const dMeters = haversineMeters(prev.lat, prev.lon, p.lat, p.lon);
        speedKmh = dtSec > 0 ? (dMeters / dtSec) * 3.6 : 0;
      }
      return {
        offsetMs: p.time.getTime() - t0,
        latitude: p.lat,
        longitude: p.lon,
        altitude:
          typeof p.ele === 'number' && !Number.isNaN(p.ele) ? p.ele : null,
        speedKmh,
        isOutlier: speedKmh > this.gpsMaxSpeedKmh,
      };
    });

    for (let i = 1; i < records.length; i++) {
      const gapMs = records[i].offsetMs - records[i - 1].offsetMs;
      if (gapMs > gapThresholdMs) {
        this.logger.warn(
          `GPS: hueco de ${(gapMs / 1000).toFixed(1)}s entre offsetMs ` +
          `${records[i - 1].offsetMs} y ${records[i].offsetMs}`,
        );
      }
    }

    const outlierCount = records.filter((r) => r.isOutlier).length;
    if (outlierCount > 0) {
      this.logger.warn(
        `GPS: ${outlierCount} punto(s) marcados como outlier (velocidad > ${this.gpsMaxSpeedKmh} km/h)`,
      );
    }

    return records;
  }

  // ── US-06 ─────────────────────────────────────────────────────────────────

  private derivePoles(
    output: OutputJson,
    gps: GpsRecord[],
    videoWidth: number,
  ): PoleData[] {
    const validGps = gps.filter((g) => !g.isOutlier);
    const gapThresholdMs = this.gpsGapWarningSec * 1000;
    const halfWidth = videoWidth / 2;
    const halfBand = halfWidth * this.lateralAmbiguityBand;
    const result: PoleData[] = [];

    for (const pole of output.poles) {
      const rawMeasurements = this.syncPoleWithGps(pole, validGps, gapThresholdMs);
      const measurements = this.deduplicateByFrame(pole.trackId, rawMeasurements);

      if (measurements.length < this.minMeasurementsPerPole) {
        this.logger.warn(
          `trackId=${pole.trackId} descartado: ${measurements.length} medición(es) < mínimo (${this.minMeasurementsPerPole})`,
        );
        continue;
      }

      const { medLat, medLon, positionStdDevMeters } = this.computeMedianAndStddev(
        pole.trackId, measurements,
      );

      const lowSyncCount = measurements.filter((m) => m.lowConfidenceSync).length;
      const lowConfidencePosition =
        lowSyncCount / measurements.length > this.lowConfidencePositionThreshold;

      const side = this.computeSide(pole.trackId, measurements, halfWidth, halfBand);

      const midM = measurements[Math.floor(measurements.length / 2)];
      const headingDegrees = calcHeading(validGps, (midM?.offsetMs ?? 0) + this.syncOffsetMs);

      const { lat: finalLat, lon: finalLon } =
        this.applyLateralOffset(medLat, medLon, side, headingDegrees);

      const frameNums = measurements.map((m) => m.frameNumber);
      const avgConfidence =
        measurements.reduce((s, m) => s + m.confidence, 0) / measurements.length;

      result.push({
        trackId: pole.trackId,
        latitude: finalLat,
        longitude: finalLon,
        rawMidLatitude: medLat,
        rawMidLongitude: medLon,
        side,
        headingDegrees,
        firstFrameNum: Math.min(...frameNums),
        lastFrameNum: Math.max(...frameNums),
        referenceFramePath: pole.referenceFramePath ?? null,
        measurementCount: measurements.length,
        avgConfidence,
        positionStdDevMeters,
        lowConfidencePosition,
        measurements,
      });
    }

    return this.deduplicateByProximity(result);
  }

  private syncPoleWithGps(
    pole: OutputJson['poles'][number],
    validGps: GpsRecord[],
    gapThresholdMs: number,
  ): MeasurementData[] {
    const result: MeasurementData[] = [];
    for (const m of pole.measurements) {
      const adjustedOffsetMs = m.offsetMs + this.syncOffsetMs;
      const pos = catmullRomInterpolateGps(validGps, adjustedOffsetMs);
      if (pos === null) {
        this.logger.warn(
          `trackId=${pole.trackId} offsetMs=${adjustedOffsetMs} fuera del rango GPS; medición descartada`,
        );
        continue;
      }
      const gap = getInterpolationGapMs(validGps, adjustedOffsetMs);
      result.push({
        frameNumber: m.frameNumber,
        offsetMs: m.offsetMs,
        confidence: m.confidence,
        bboxX1: m.bbox[0],
        bboxY1: m.bbox[1],
        bboxX2: m.bbox[2],
        bboxY2: m.bbox[3],
        cameraLatitude: pos.lat,
        cameraLongitude: pos.lon,
        lowConfidenceSync: gap === null || gap > gapThresholdMs,
      });
    }
    return result;
  }

  private deduplicateByFrame(
    trackId: number,
    rawMeasurements: MeasurementData[],
  ): MeasurementData[] {
    const byFrame = new Map<number, MeasurementData>();
    for (const m of rawMeasurements) {
      const existing = byFrame.get(m.frameNumber);
      if (existing) {
        this.logger.warn(
          `trackId=${trackId} frame=${m.frameNumber}: detección duplicada; conservando mayor confidence`,
        );
        if (m.confidence > existing.confidence) byFrame.set(m.frameNumber, m);
      } else {
        byFrame.set(m.frameNumber, m);
      }
    }
    return [...byFrame.values()].sort((a, b) => a.frameNumber - b.frameNumber);
  }

  private deduplicateByProximity(poles: PoleData[]): PoleData[] {
    if (poles.length === 0) return [];

    const merged: PoleData[] = [];
    const visited = new Set<number>();

    for (let i = 0; i < poles.length; i++) {
      if (visited.has(i)) continue;

      const pole = poles[i];
      const cluster: PoleData[] = [pole];
      visited.add(i);

      for (let j = i + 1; j < poles.length; j++) {
        if (visited.has(j)) continue;

        const otherPole = poles[j];
        const distance = haversineMeters(
          pole.latitude,
          pole.longitude,
          otherPole.latitude,
          otherPole.longitude,
        );

        if (distance <= this.spatialDeduplicationThresholdMeters) {
          cluster.push(otherPole);
          visited.add(j);
        }
      }

      const consolidated = this.consolidatePoleCluster(cluster);
      merged.push(consolidated);
    }

    if (merged.length < poles.length) {
      this.logger.log(
        `Postes deduplicados por proximidad: ${poles.length} → ${merged.length}`,
      );
    }

    return merged;
  }

  private consolidatePoleCluster(cluster: PoleData[]): PoleData {
    const bestPole = cluster.reduce((prev, curr) =>
      curr.avgConfidence > prev.avgConfidence ? curr : prev,
    );

    const avgLat = cluster.reduce((sum, p) => sum + p.latitude, 0) / cluster.length;
    const avgLon = cluster.reduce((sum, p) => sum + p.longitude, 0) / cluster.length;
    const avgConfidence =
      cluster.reduce((sum, p) => sum + p.avgConfidence, 0) / cluster.length;

    const allMeasurements = cluster.flatMap((p) => p.measurements);
    const allTrackIds = cluster.map((p) => p.trackId);

    return {
      ...bestPole,
      latitude: avgLat,
      longitude: avgLon,
      avgConfidence,
      trackId: Math.min(...allTrackIds),
      measurementCount: allMeasurements.length,
      firstFrameNum: Math.min(...cluster.map((p) => p.firstFrameNum)),
      lastFrameNum: Math.max(...cluster.map((p) => p.lastFrameNum)),
      measurements: allMeasurements,
    };
  }

  private computeMedianAndStddev(
    trackId: number,
    measurements: MeasurementData[],
  ): { medLat: number; medLon: number; positionStdDevMeters: number } {
    let forMedian: MeasurementData[];
    if (this.includeLowConfidenceInMedian) {
      forMedian = measurements;
    } else {
      const highConf = measurements.filter((m) => !m.lowConfidenceSync);
      forMedian = highConf.length > 0 ? highConf : measurements;
    }

    const medLat = median(forMedian.map((m) => m.cameraLatitude));
    const medLon = median(forMedian.map((m) => m.cameraLongitude));

    const distances = measurements.map((m) =>
      haversineMeters(medLat, medLon, m.cameraLatitude, m.cameraLongitude),
    );
    const positionStdDevMeters = Math.sqrt(
      distances.reduce((s, d) => s + d * d, 0) / distances.length,
    );

    if (positionStdDevMeters > this.positionStddevWarnMeters) {
      this.logger.warn(
        `trackId=${trackId}: positionStdDevMeters=${positionStdDevMeters.toFixed(1)}m ` +
        `supera el umbral de ${this.positionStddevWarnMeters}m`,
      );
    }

    return { medLat, medLon, positionStdDevMeters };
  }

  private computeSide(
    trackId: number,
    measurements: MeasurementData[],
    halfWidth: number,
    halfBand: number,
  ): PoleSide {
    let leftVotes = 0;
    let rightVotes = 0;
    for (const m of measurements) {
      const cx = (m.bboxX1 + m.bboxX2) / 2;
      if (cx < halfWidth - halfBand) leftVotes++;
      else if (cx > halfWidth + halfBand) rightVotes++;
    }

    if (leftVotes === 0 && rightVotes === 0) {
      this.logger.warn(
        `trackId=${trackId}: todas las mediciones en franja de ambigüedad; side=UNKNOWN`,
      );
      return PoleSide.UNKNOWN;
    }
    if (leftVotes > rightVotes) return PoleSide.LEFT;
    if (rightVotes > leftVotes) return PoleSide.RIGHT;
    return PoleSide.UNKNOWN;
  }

  private applyLateralOffset(
    medLat: number,
    medLon: number,
    side: PoleSide,
    headingDegrees: number | null,
  ): { lat: number; lon: number } {
    if (!this.enableLateralOffset || side === PoleSide.UNKNOWN || headingDegrees === null) {
      return { lat: medLat, lon: medLon };
    }
    const perpHeading =
      side === PoleSide.LEFT
        ? (headingDegrees - 90 + 360) % 360
        : (headingDegrees + 90) % 360;
    return geodesicDestination(medLat, medLon, perpHeading, this.lateralOffsetMeters);
  }

  // ── US-07 ─────────────────────────────────────────────────────────────────

  private async persistResults(
    videoId: number,
    gps: GpsRecord[],
    poles: PoleData[],
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.gpsPoint.createMany({
        data: gps.map((g) => ({
          videoId,
          offsetMs: g.offsetMs,
          latitude: g.latitude,
          longitude: g.longitude,
          altitude: g.altitude,
          speedKmh: g.speedKmh,
          isOutlier: g.isOutlier,
        })),
      });

      for (const pole of poles) {
        const { measurements, ...poleFields } = pole;
        const created = await tx.pole.create({
          data: { ...poleFields, videoId },
        });
        if (measurements.length > 0) {
          await tx.measurement.createMany({
            data: measurements.map((m) => ({ ...m, poleId: created.id })),
          });
        }
      }

      await tx.video.update({
        where: { id: videoId },
        data: {
          status: VideoStatus.COMPLETED,
          progress: 100,
          completedAt: new Date(),
        },
      });
    });

    this.logger.log(
      `Video ${videoId} completado: ${poles.length} poste(s), ${gps.length} punto(s) GPS`,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────

  private async failVideo(videoId: number, message: string): Promise<void> {
    this.logger.warn(`Video ${videoId} falló procesamiento: ${message}`);
    await this.prisma.video
      .update({
        where: { id: videoId },
        data: {
          status: VideoStatus.FAILED,
          errorMessage: message.slice(0, 2000),
        },
      })
      .catch((e: unknown) =>
        this.logger.error(`No se pudo marcar video ${videoId} como FAILED: ${e}`),
      );
  }
}

// ── Helpers puros ─────────────────────────────────────────────────────────────

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6_371_000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Mediana componente-a-componente de un array de números. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Punto de destino en la esfera terrestre dado un origen, rumbo y distancia.
 * Rumbo en grados (0 = Norte, 90 = Este). Distancia en metros.
 */
function geodesicDestination(
  lat: number,
  lon: number,
  bearingDeg: number,
  distMeters: number,
): { lat: number; lon: number } {
  const R = 6_371_000;
  const d = distMeters / R;
  const phi1 = (lat * Math.PI) / 180;
  const lam1 = (lon * Math.PI) / 180;
  const theta = (bearingDeg * Math.PI) / 180;

  const sinPhi2 =
    Math.sin(phi1) * Math.cos(d) + Math.cos(phi1) * Math.sin(d) * Math.cos(theta);
  const phi2 = Math.asin(sinPhi2);
  const lam2 =
    lam1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(d) * Math.cos(phi1),
      Math.cos(d) - Math.sin(phi1) * sinPhi2,
    );

  return { lat: (phi2 * 180) / Math.PI, lon: (lam2 * 180) / Math.PI };
}

/** Catmull-Rom spline interpolation en un array GPS filtrado (sin outliers), ordenado por offsetMs.
 *  Devuelve null si targetMs está fuera del rango del track. */
function catmullRomInterpolateGps(
  gps: GpsRecord[],
  targetMs: number,
): { lat: number; lon: number } | null {
  if (gps.length === 0) return null;
  if (targetMs < gps[0].offsetMs || targetMs > gps.at(-1)!.offsetMs) return null;
  if (gps.length === 1) return { lat: gps[0].latitude, lon: gps[0].longitude };

  let lo = 0;
  let hi = gps.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (gps[mid].offsetMs <= targetMs) lo = mid;
    else hi = mid;
  }

  const span = gps[hi].offsetMs - gps[lo].offsetMs;
  const t = span > 0 ? (targetMs - gps[lo].offsetMs) / span : 0;
  const t2 = t * t;
  const t3 = t2 * t;

  // Puntos de control clampados a los extremos del array (degrada a lineal en los bordes)
  const P0 = gps[Math.max(0, lo - 1)];
  const P1 = gps[lo];
  const P2 = gps[hi];
  const P3 = gps[Math.min(gps.length - 1, hi + 1)];

  const lat =
    0.5 *
    (2 * P1.latitude +
      (-P0.latitude + P2.latitude) * t +
      (2 * P0.latitude - 5 * P1.latitude + 4 * P2.latitude - P3.latitude) * t2 +
      (-P0.latitude + 3 * P1.latitude - 3 * P2.latitude + P3.latitude) * t3);

  const lon =
    0.5 *
    (2 * P1.longitude +
      (-P0.longitude + P2.longitude) * t +
      (2 * P0.longitude - 5 * P1.longitude + 4 * P2.longitude - P3.longitude) * t2 +
      (-P0.longitude + 3 * P1.longitude - 3 * P2.longitude + P3.longitude) * t3);

  return { lat, lon };
}

/** Devuelve la brecha temporal (ms) entre los dos puntos GPS que envuelven targetMs.
 *  Null si targetMs está fuera del rango del track. */
function getInterpolationGapMs(gps: GpsRecord[], targetMs: number): number | null {
  if (gps.length < 2) return null;
  if (targetMs < gps[0].offsetMs || targetMs > gps.at(-1)!.offsetMs) return null;

  let lo = 0;
  let hi = gps.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (gps[mid].offsetMs <= targetMs) lo = mid;
    else hi = mid;
  }
  return gps[hi].offsetMs - gps[lo].offsetMs;
}

/** Rumbo geodésico (°, 0 = Norte, sentido horario) del vehículo en targetMs. */
function calcHeading(gps: GpsRecord[], targetMs: number): number | null {
  if (gps.length < 2) return null;

  let lo = 0;
  let hi = gps.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (gps[mid].offsetMs <= targetMs) lo = mid;
    else hi = mid;
  }

  const p1 = gps[lo];
  const p2 = gps[hi];
  const phi1 = (p1.latitude * Math.PI) / 180;
  const phi2 = (p2.latitude * Math.PI) / 180;
  const dl = ((p2.longitude - p1.longitude) * Math.PI) / 180;
  const y = Math.sin(dl) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
