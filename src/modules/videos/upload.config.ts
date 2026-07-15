import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { diskStorage } from 'multer';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const uploadMulterOptions: MulterOptions = {
  storage: diskStorage({
    destination: (req: any, _file, cb) => {
      if (!req._uploadTmpDir) {
        const base = path.resolve(process.env.STORAGE_PATH ?? './uploads');
        req._uploadTmpDir = path.join(base, 'tmp', crypto.randomUUID());
        fs.mkdirSync(req._uploadTmpDir, { recursive: true });
      }
      cb(null, req._uploadTmpDir);
    },
    filename: (_req, file, cb) => {
      cb(null, file.fieldname === 'video' ? 'video.mp4' : 'track.gpx');
    },
  }),
  limits: {
    fileSize: (Number.parseInt(process.env.MAX_UPLOAD_MB ?? '200') + 10) * 1024 * 1024,
  },
};
