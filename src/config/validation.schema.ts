import * as Joi from 'joi';

export const validationSchema = Joi.object({
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().default(5432),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().allow('').default('dev-secret'),
  JWT_EXPIRES_IN: Joi.string().default('7d'),
  APP_PORT: Joi.number().default(3000),
  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().default(6379),
  REDIS_PASSWORD: Joi.string().allow('').default(''),
  STORAGE_PATH: Joi.string().default('./uploads'),
  MAX_UPLOAD_MB: Joi.number().default(200),
  GPX_COVERAGE_MARGIN_SECONDS: Joi.number().default(5),
  MAX_VIDEO_WIDTH: Joi.number().default(1920),
  MAX_VIDEO_HEIGHT: Joi.number().default(1080),
  ACCEPTED_VIDEO_CODECS: Joi.string().default('h264'),
  // US-04 — procesamiento de detección
  GEOLOMAPPER_URL: Joi.string().default('http://geolomapper:8000'),
  MODEL_PATH: Joi.string().default('/models/poles.pt'),
  TRACKER: Joi.string().valid('botsort', 'bytetrack').default('botsort'),
  CONFIDENCE_THRESHOLD: Joi.number().min(0).max(1).default(0.5),
  FRAME_SKIP: Joi.number().integer().min(1).default(1),
  INFERENCE_SIZE: Joi.number().integer().min(320).default(640),
  WARMUP_SECONDS: Joi.number().min(0).default(2),
  MAX_PROCESSING_MINUTES: Joi.number().min(1).default(20),
  DEBUG_MODE: Joi.string().valid('true', 'false').default('false'),
  PROGRESS_REPORT_EVERY: Joi.number().integer().min(1).default(30),
  BBOX_PADDING_PERCENT: Joi.number().min(0).max(1).default(0.1),
  JPEG_QUALITY: Joi.number().integer().min(1).max(100).default(85),
  // US-05 — sincronización GPS
  GPS_MAX_SPEED_KMH: Joi.number().min(1).default(150),
  GPS_GAP_WARNING_SECONDS: Joi.number().min(1).default(10),
  SYNC_OFFSET_MS: Joi.number().integer().default(0),
  // CORS
  CORS_ORIGIN: Joi.string().default('http://localhost:5173'),
  // US-08 — estado del procesamiento
  STALLED_CHECK_INTERVAL_MINUTES: Joi.number().min(1).default(5),
  STATUS_CACHE_SECONDS: Joi.number().min(0).default(300),
  // Procesamiento (VPS sin GPU)
  VIDEO_PROCESSING_CONCURRENCY: Joi.number().integer().min(1).default(1),
  ANNOTATED_VIDEO_RETENTION_DAYS: Joi.number().min(1).default(7),
  // US-06 — derivación de posición de postes
  MIN_MEASUREMENTS_PER_POLE: Joi.number().integer().min(1).default(5),
  INCLUDE_LOW_CONFIDENCE_IN_MEDIAN: Joi.string().valid('true', 'false').default('true'),
  LOW_CONFIDENCE_POSITION_THRESHOLD: Joi.number().min(0).max(1).default(0.5),
  POSITION_STDDEV_WARN_METERS: Joi.number().min(1).default(30),
  ENABLE_LATERAL_OFFSET: Joi.string().valid('true', 'false').default('true'),
  LATERAL_OFFSET_METERS: Joi.number().min(0).default(3),
  LATERAL_AMBIGUITY_BAND: Joi.number().min(0).max(1).default(0.1),
  // Demo — QR de Expo (push desde script local)
  DEMO_QR_TOKEN: Joi.string().default('dev-demo-token'),
});
