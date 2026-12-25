import { AllowDuringImpersonation } from '@ghostfolio/api/decorators/allow-during-impersonation.decorator';
import { CnnMarketSentimentService } from '@ghostfolio/api/services/market-sentiment/cnn-market-sentiment.service';
import type { RequestWithUser } from '@ghostfolio/common/types';

import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';

@AllowDuringImpersonation()
@Controller('market-data')
export class MarketSentimentController {
  public constructor(
    private readonly cnnMarketSentimentService: CnnMarketSentimentService,
    @Inject(REQUEST) private readonly request: RequestWithUser
  ) {}

  @Get('sentiment')
  @UseGuards(AuthGuard('jwt'))
  public async getMarketSentiment() {
    if (this.request.user.settings?.settings?.viewMode === 'ZEN') {
      return { sentiment: null };
    }

    return {
      sentiment: (await this.cnnMarketSentimentService.get()) ?? null
    };
  }
}
