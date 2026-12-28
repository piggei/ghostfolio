import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';

import { Controller, Logger, OnApplicationBootstrap } from '@nestjs/common';

@Controller()
export class AppController implements OnApplicationBootstrap {
  private readonly logger = new Logger(AppController.name);

  public constructor(
    private readonly exchangeRateDataService: ExchangeRateDataService
  ) {}

  public onApplicationBootstrap() {
    // Load the exchange rates after the initialization of the data providers.
    // The start of the application does not wait for the result.
    void this.initialize();
  }

  private async initialize() {
    try {
      await this.exchangeRateDataService.initialize();
    } catch {
      this.logger.error(
        'Initial FX load failed. The next periodic refresh will retry.'
      );
    }
  }
}
