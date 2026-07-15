import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  constructor(config: ConfigService) {
    const user = config.get<string>('DB_USER');
    const password = config.get<string>('DB_PASSWORD');
    const host = config.get<string>('DB_HOST');
    const port = config.get<number>('DB_PORT');
    const name = config.get<string>('DB_NAME');

    const adapter = new PrismaPg({
      connectionString: `postgresql://${user}:${password}@${host}:${port}/${name}`,
    });

    super({ adapter });
  }

  async onModuleInit() {
    await this.$connect();
  }
}
