import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { FetchModule } from '@ghostfolio/api/services/fetch/fetch.module';
import { MarketDataModule as MarketDataServiceModule } from '@ghostfolio/api/services/market-data/market-data.module';
import { CnnMarketSentimentService } from '@ghostfolio/api/services/market-sentiment/cnn-market-sentiment.service';
import { RedisCacheModule } from '@ghostfolio/api/services/redis-cache/redis-cache.module';
import { SymbolProfileModule } from '@ghostfolio/api/services/symbol-profile/symbol-profile.module';
import { SymbolModule } from '@ghostfolio/api/services/symbol/symbol.module';

import { Module } from '@nestjs/common';

import { MarketDataController } from './market-data.controller';
import { MarketSentimentController } from './market-sentiment.controller';

@Module({
  controllers: [MarketDataController, MarketSentimentController],
  imports: [
    ConfigurationModule,
    FetchModule,
    MarketDataServiceModule,
    RedisCacheModule,
    SymbolModule,
    SymbolProfileModule
  ],
  providers: [CnnMarketSentimentService]
})
export class MarketDataModule {}
