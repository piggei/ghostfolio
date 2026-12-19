import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';

import { Module } from '@nestjs/common';

import { MarketDataService } from './market-data.service';

@Module({
  exports: [MarketDataService],
  imports: [ConfigurationModule, PrismaModule],
  providers: [MarketDataService]
})
export class MarketDataModule {}
