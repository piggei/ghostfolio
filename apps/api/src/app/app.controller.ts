import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';

import { Controller, OnApplicationBootstrap } from '@nestjs/common';

@Controller()
export class AppController implements OnApplicationBootstrap {
  public constructor(
    private readonly exchangeRateDataService: ExchangeRateDataService
  ) {}

  public async onApplicationBootstrap(): Promise<void> {
    try {
      await this.exchangeRateDataService.initialize();
    } catch {}
  }
}
