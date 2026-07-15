export interface OutputJsonMeasurement {
  frameNumber: number;
  offsetMs: number;
  confidence: number;
  /** [x1, y1, x2, y2] en píxeles */
  bbox: [number, number, number, number];
}

export interface OutputJsonPole {
  trackId: number;
  firstFrameNum: number;
  lastFrameNum: number;
  referenceFramePath: string;
  referenceFrameFrameNum: number;
  referenceFrameConfidence: number;
  measurements: OutputJsonMeasurement[];
}

export interface OutputJson {
  schemaVersion: string;
  videoMetadata: {
    durationMs: number;
    fps: number;
    width: number;
    height: number;
    totalFrames: number;
    processedFrames: number;
  };
  processingMetadata: {
    modelPath: string;
    tracker: string;
    confidenceThreshold: number;
    frameSkip: number;
    inferenceSize: number;
    warmupSeconds: number;
    elapsedMs: number;
  };
  poles: OutputJsonPole[];
}
