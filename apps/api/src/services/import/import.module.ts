import { CashManagementModule } from '@ghostfolio/api/app/account-balance/cash-management.module';
import { AccountModule } from '@ghostfolio/api/services/account/account.module';
import { ActivitiesModule } from '@ghostfolio/api/services/activities/activities.module';
import { ApiModule } from '@ghostfolio/api/services/api/api.module';
import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { DataProviderModule } from '@ghostfolio/api/services/data-provider/data-provider.module';
import { ExchangeRateDataModule } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.module';
import { FetchModule } from '@ghostfolio/api/services/fetch/fetch.module';
import { MarketDataModule } from '@ghostfolio/api/services/market-data/market-data.module';
import { PlatformModule } from '@ghostfolio/api/services/platform/platform.module';
import { PortfolioModule } from '@ghostfolio/api/services/portfolio/portfolio.module';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';
import { DataGatheringQueueModule } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.module';
import { SymbolProfileModule } from '@ghostfolio/api/services/symbol-profile/symbol-profile.module';
import { TagModule } from '@ghostfolio/api/services/tag/tag.module';

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { BrokerImportService } from './broker/broker-import.service';
import { BrokerInstrumentResolver } from './broker/broker-instrument-resolver.service';
import { IbkrFlexPreviewService } from './broker/ibkr-flex-preview.service';
import { QuestradePrismaExecutionBoundary } from './broker/questrade-execution-boundary';
import { QuestradePreviewService } from './broker/questrade-preview.service';
import { QuestradeProfileFreshnessService } from './broker/questrade-profile-freshness.service';
import { QuestradeProgressiveResolutionService } from './broker/questrade-progressive-resolution.service';
import { QuestradeYahooListingProvider } from './broker/questrade-yahoo-listing-provider';
import { ImportService } from './import.service';
import { PortfolioRestoreService } from './portfolio-restore.service';

@Module({
  exports: [
    ImportService,
    PortfolioRestoreService,
    BrokerImportService,
    QuestradePreviewService
  ],
  imports: [
    ConfigModule,
    CashManagementModule,
    FetchModule,
    AccountModule,
    ActivitiesModule,
    ApiModule,
    ConfigurationModule,
    DataGatheringQueueModule,
    DataProviderModule,
    ExchangeRateDataModule,
    MarketDataModule,
    PlatformModule,
    PortfolioModule,
    PrismaModule,
    SymbolProfileModule,
    TagModule
  ],
  providers: [
    ImportService,
    PortfolioRestoreService,
    BrokerImportService,
    BrokerInstrumentResolver,
    IbkrFlexPreviewService,
    QuestradePreviewService,
    QuestradePrismaExecutionBoundary,
    QuestradeProfileFreshnessService,
    QuestradeProgressiveResolutionService,
    QuestradeYahooListingProvider
  ]
})
export class ImportModule {}
