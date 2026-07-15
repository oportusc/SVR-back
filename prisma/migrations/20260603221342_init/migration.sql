-- CreateEnum
CREATE TYPE "VideoStatus" AS ENUM ('PENDING', 'PROCESSING_DETECTION', 'PROCESSING_GPS_SYNC', 'PROCESSING_POSITION', 'PROCESSING_PERSIST', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "TrackerType" AS ENUM ('BOTSORT', 'BYTETRACK');

-- CreateEnum
CREATE TYPE "PoleSide" AS ENUM ('LEFT', 'RIGHT', 'UNKNOWN');

-- CreateTable
CREATE TABLE "Video" (
    "id" SERIAL NOT NULL,
    "filename" VARCHAR(255) NOT NULL,
    "filePath" VARCHAR(500) NOT NULL,
    "fileHash" CHAR(64) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "fps" DOUBLE PRECISION NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "tracker" "TrackerType" NOT NULL DEFAULT 'BOTSORT',
    "recordedAt" TIMESTAMP(3),
    "status" "VideoStatus" NOT NULL DEFAULT 'PENDING',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedProcessingAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Video_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GpsPoint" (
    "id" SERIAL NOT NULL,
    "videoId" INTEGER NOT NULL,
    "offsetMs" INTEGER NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "altitude" DOUBLE PRECISION,
    "speedKmh" DOUBLE PRECISION NOT NULL,
    "isOutlier" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "GpsPoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pole" (
    "id" SERIAL NOT NULL,
    "videoId" INTEGER NOT NULL,
    "trackId" INTEGER NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "rawMidLatitude" DOUBLE PRECISION NOT NULL,
    "rawMidLongitude" DOUBLE PRECISION NOT NULL,
    "side" "PoleSide" NOT NULL,
    "headingDegrees" DOUBLE PRECISION,
    "firstFrameNum" INTEGER NOT NULL,
    "lastFrameNum" INTEGER NOT NULL,
    "referenceFramePath" VARCHAR(500),
    "measurementCount" INTEGER NOT NULL,
    "avgConfidence" DOUBLE PRECISION NOT NULL,
    "positionStdDevMeters" DOUBLE PRECISION NOT NULL,
    "lowConfidencePosition" BOOLEAN NOT NULL DEFAULT false,
    "hasElectricity" BOOLEAN NOT NULL DEFAULT false,
    "plannedForFiber" BOOLEAN NOT NULL DEFAULT false,
    "installationNotes" VARCHAR(1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Measurement" (
    "id" SERIAL NOT NULL,
    "poleId" INTEGER NOT NULL,
    "frameNumber" INTEGER NOT NULL,
    "offsetMs" INTEGER NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "bboxX1" DOUBLE PRECISION NOT NULL,
    "bboxY1" DOUBLE PRECISION NOT NULL,
    "bboxX2" DOUBLE PRECISION NOT NULL,
    "bboxY2" DOUBLE PRECISION NOT NULL,
    "cameraLatitude" DOUBLE PRECISION NOT NULL,
    "cameraLongitude" DOUBLE PRECISION NOT NULL,
    "lowConfidenceSync" BOOLEAN NOT NULL,

    CONSTRAINT "Measurement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Video_fileHash_key" ON "Video"("fileHash");

-- CreateIndex
CREATE INDEX "Video_status_idx" ON "Video"("status");

-- CreateIndex
CREATE INDEX "Video_uploadedAt_idx" ON "Video"("uploadedAt");

-- CreateIndex
CREATE INDEX "Video_status_startedProcessingAt_idx" ON "Video"("status", "startedProcessingAt");

-- CreateIndex
CREATE INDEX "GpsPoint_videoId_offsetMs_idx" ON "GpsPoint"("videoId", "offsetMs");

-- CreateIndex
CREATE INDEX "Pole_videoId_idx" ON "Pole"("videoId");

-- CreateIndex
CREATE UNIQUE INDEX "Pole_videoId_trackId_key" ON "Pole"("videoId", "trackId");

-- CreateIndex
CREATE INDEX "Measurement_poleId_idx" ON "Measurement"("poleId");

-- CreateIndex
CREATE INDEX "Measurement_poleId_frameNumber_idx" ON "Measurement"("poleId", "frameNumber");

-- AddForeignKey
ALTER TABLE "GpsPoint" ADD CONSTRAINT "GpsPoint_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pole" ADD CONSTRAINT "Pole_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Measurement" ADD CONSTRAINT "Measurement_poleId_fkey" FOREIGN KEY ("poleId") REFERENCES "Pole"("id") ON DELETE CASCADE ON UPDATE CASCADE;
