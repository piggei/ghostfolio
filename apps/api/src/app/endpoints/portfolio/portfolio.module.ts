import { PerformanceLoggingModule } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.module';
import { RedactValuesInResponseModule } from '@ghostfolio/api/interceptors/redact-values-in-response/redact-values-in-response.module';
import { TransformDataSourceInRequestModule } from '@ghostfolio/api/interceptors/transform-data-source-in-request/transform-data-source-in-request.module';
import { TransformDataSourceInResponseModule } from '@ghostfolio/api/interceptors/transform-data-source-in-response/transform-data-source-in-response.module';
import { ActivitiesModule } from '@ghostfolio/api/services/activities/activities.module';
import { ApiModule } from '@ghostfolio/api/services/api/api.module';
import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { ExchangeRateDataModule } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.module';
import { ImpersonationModule } from '@ghostfolio/api/services/impersonation/impersonation.module';
import { PortfolioModule as PortfolioServiceModule } from '@ghostfolio/api/services/portfolio/portfolio.module';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';
import { RedisCacheModule } from '@ghostfolio/api/services/redis-cache/redis-cache.module';

import { Module } from '@nestjs/common';

import { PortfolioResponseRevisionInterceptor } from './portfolio-response-revision.interceptor';
import { PortfolioController } from './portfolio.controller';

@Module({
  controllers: [PortfolioController],
  imports: [
    ActivitiesModule,
    ApiModule,
    ConfigurationModule,
    ExchangeRateDataModule,
    ImpersonationModule,
    PerformanceLoggingModule,
    PortfolioServiceModule,
    PrismaModule,
    RedactValuesInResponseModule,
    RedisCacheModule,
    TransformDataSourceInRequestModule,
    TransformDataSourceInResponseModule
  ],
  providers: [PortfolioResponseRevisionInterceptor]
})
export class PortfolioModule {}
