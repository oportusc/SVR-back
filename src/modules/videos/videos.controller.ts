import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { VideosService } from './videos.service';
import { uploadMulterOptions } from './upload.config';

@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Get()
  async findAll() {
    return this.videosService.findAll();
  }

  @Post('upload')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileFieldsInterceptor(
      [{ name: 'video', maxCount: 1 }, { name: 'gpx', maxCount: 1 }],
      uploadMulterOptions,
    ),
  )
  async upload(
    @UploadedFiles() files: { video?: Express.Multer.File[]; gpx?: Express.Multer.File[] },
  ) {
    return this.videosService.upload(files?.video?.[0], files?.gpx?.[0]);
  }

  @Get(':id/poles')
  async getPoles(@Param('id', ParseIntPipe) id: number) {
    return this.videosService.findPoles(id);
  }

  @Get(':id/gps-track')
  async getGpsTrack(@Param('id', ParseIntPipe) id: number) {
    return this.videosService.findGpsTrack(id);
  }

  @Get(':id/status')
  async getStatus(
    @Param('id', ParseIntPipe) id: number,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.videosService.getStatus(id, res);
  }

  @Get(':id/annotated-video')
  async getAnnotatedVideo(
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
  ) {
    const filePath = await this.videosService.getAnnotatedVideoPath(id);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(filePath);
  }
}
