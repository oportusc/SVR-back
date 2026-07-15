import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../config/database.service';

@Injectable()
export class PolesService {
  constructor(private readonly prisma: PrismaService) {}

  async getReferenceFramePath(poleId: number): Promise<string> {
    const pole = await this.prisma.pole.findUnique({
      where: { id: poleId },
      select: { referenceFramePath: true },
    });

    if (!pole) throw new NotFoundException('Poste no encontrado');
    if (!pole.referenceFramePath) throw new NotFoundException('Frame de referencia no disponible');

    return pole.referenceFramePath;
  }
}
