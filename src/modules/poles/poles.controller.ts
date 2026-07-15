import { Controller, Get, Param, ParseIntPipe, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PolesService } from './poles.service';

@Controller('poles')
export class PolesController {
  constructor(private readonly polesService: PolesService) {}

  @Get(':id/reference-frame')
  async getReferenceFrame(
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
  ) {
    const filePath = await this.polesService.getReferenceFramePath(id);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(filePath);
  }
}
