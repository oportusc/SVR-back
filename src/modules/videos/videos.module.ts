import { Module } from '@nestjs/common';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';
import { VideoValidationService } from './video-validation.service';
import { VideoProcessor } from './video-processor';
import { StalledVideosService } from './stalled-videos.service';
import { AnnotatedVideoRetentionService } from './annotated-video-retention.service';
import { PrismaModule } from '../../config/prisma.module';
import { QueueModule } from '../../queue/queue.module';

@Module({
  imports: [PrismaModule, QueueModule],
  controllers: [VideosController],
  providers: [
    VideosService,
    VideoValidationService,
    VideoProcessor,
    StalledVideosService,
    AnnotatedVideoRetentionService,
  ],
})
export class VideosModule {}
