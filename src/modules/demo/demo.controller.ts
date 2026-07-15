import { Body, Controller, Get, Headers, Post, UnauthorizedException } from '@nestjs/common';

const DEMO_QR_TOKEN = process.env.DEMO_QR_TOKEN ?? 'dev-demo-token';

let currentQrUrl: string | null = null;

@Controller('demo')
export class DemoController {
  @Get('qr-url')
  getQrUrl(): { url: string | null } {
    return { url: currentQrUrl };
  }

  @Post('qr-url')
  setQrUrl(@Headers('x-demo-token') token: string, @Body('url') url: string): { ok: true } {
    if (token !== DEMO_QR_TOKEN) {
      throw new UnauthorizedException('Invalid demo token');
    }
    currentQrUrl = typeof url === 'string' && url.trim().length > 0 ? url.trim() : null;
    return { ok: true };
  }
}
