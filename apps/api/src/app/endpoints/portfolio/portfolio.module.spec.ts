import { PortfolioModule as PortfolioServiceModule } from '@ghostfolio/api/services/portfolio/portfolio.module';

import {
  INTERCEPTORS_METADATA,
  MODULE_METADATA
} from '@nestjs/common/constants';

import { DailyNavOrchestratorService } from '../../../services/portfolio/daily-nav-orchestrator.service';
import { PortfolioResponseRevisionInterceptor } from './portfolio-response-revision.interceptor';
import { PortfolioController } from './portfolio.controller';
import { PortfolioModule } from './portfolio.module';

// These packages are ECMAScript modules, which Jest cannot load.
jest.mock('@openrouter/ai-sdk-provider', () => {
  return {};
});
jest.mock('ai', () => {
  return {};
});

describe('PortfolioModule', () => {
  it('registers DailyNavOrchestratorService as a provider', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PortfolioServiceModule
    );

    expect(providers).toContain(DailyNavOrchestratorService);
  });

  it('registers the revision guard on all nine read handlers but not the tag mutation', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PortfolioModule
    );
    expect(providers).toContain(PortfolioResponseRevisionInterceptor);
    const methods = [
      'getDetails',
      'getDividends',
      'getHolding',
      'getHoldings',
      'getInvestments',
      'getCalendarPerformance',
      'getDailyPerformance',
      'getPerformanceV2',
      'getReport'
    ] as const;
    for (const method of methods) {
      expect(
        Reflect.getMetadata(
          INTERCEPTORS_METADATA,
          PortfolioController.prototype[method]
        )?.[0]
      ).toBe(PortfolioResponseRevisionInterceptor);
    }
    expect(
      Reflect.getMetadata(
        INTERCEPTORS_METADATA,
        PortfolioController.prototype.updateHoldingTags
      ) ?? []
    ).not.toContain(PortfolioResponseRevisionInterceptor);
  });
});
