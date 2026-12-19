import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { StatisticsGatheringService } from '@ghostfolio/api/services/queues/statistics-gathering/statistics-gathering.service';
import { PortfolioSnapshotRevisionService } from '@ghostfolio/api/services/redis-cache/portfolio-snapshot-revision.service';
import { TwitterBotService } from '@ghostfolio/api/services/twitter-bot/twitter-bot.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import {
  DATA_GATHERING_QUEUE_PRIORITY_LOW,
  GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
  GATHER_ASSET_PROFILE_PROCESS_JOB_OPTIONS,
  PROPERTY_IS_DATA_GATHERING_ENABLED
} from '@ghostfolio/common/config';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';

import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

@Injectable()
export class CronService {
  private static readonly EVERY_HOUR_AT_RANDOM_MINUTE = `${new Date().getMinutes()} * * * *`;
  private static readonly EVERY_SUNDAY_AT_LUNCH_TIME = '0 12 * * 0';

  public constructor(
    private readonly configurationService: ConfigurationService,
    private readonly dataGatheringService: DataGatheringService,
    private readonly propertyService: PropertyService,
    private readonly statisticsGatheringService: StatisticsGatheringService,
    private readonly twitterBotService: TwitterBotService,
    private readonly userService: UserService,
    private readonly portfolioSnapshotRevisionService: PortfolioSnapshotRevisionService
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  public async runEveryHour() {
    if (this.configurationService.get('ENABLE_FEATURE_STATISTICS')) {
      await this.statisticsGatheringService.addJobsToQueue();
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  public async compactSharedPortfolioRevisions() {
    if (this.configurationService.get('GHOSTFOLIO_NG') !== true) {
      return;
    }

    try {
      await this.portfolioSnapshotRevisionService.compactSharedScopes();
    } catch (error) {
      Logger.warn(
        'Shared portfolio revision compaction failed',
        error,
        'CronService'
      );
    }
  }

  @Cron('*/5 * * * *')
  public async recoverPendingSplitAdjustments() {
    if (
      this.configurationService.get('GHOSTFOLIO_NG') !== true ||
      this.configurationService.get(
        'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
      ) !== true
    )
      return;
    try {
      if (await this.isDataGatheringEnabled()) {
        await this.dataGatheringService.schedulePendingSplitAdjustments();
      }
    } catch (error) {
      Logger.warn(
        'Pending split adjustment recovery failed',
        error,
        'CronService'
      );
    }
  }

  @Cron(CronService.EVERY_HOUR_AT_RANDOM_MINUTE)
  public async runEveryHourAtRandomMinute() {
    if (await this.isDataGatheringEnabled()) {
      await this.dataGatheringService.gatherHourlyMarketData();
      await this.dataGatheringService.gatherRecentMarketData();
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_5PM)
  public async runEveryDayAtFivePm() {
    if (this.configurationService.get('ENABLE_FEATURE_SUBSCRIPTION')) {
      await this.twitterBotService.tweetFearAndGreedIndex();
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  public async runEveryDayAtMidnight() {
    if (this.configurationService.get('ENABLE_FEATURE_SUBSCRIPTION')) {
      await this.userService.resetAnalytics();
    }
  }

  @Cron(CronService.EVERY_SUNDAY_AT_LUNCH_TIME)
  public async runEverySundayAtTwelvePm() {
    if (await this.isDataGatheringEnabled()) {
      const assetProfileIdentifiers =
        await this.dataGatheringService.getActiveAssetProfileIdentifiers({
          maxAge: '60 days'
        });

      await this.dataGatheringService.addJobsToQueue(
        assetProfileIdentifiers.map(
          ({ dataSource, expectedProfileId, symbol }) => {
            return {
              data: {
                dataSource,
                symbol,
                ...(expectedProfileId ? { expectedProfileId } : {})
              },
              name: GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
              opts: {
                ...GATHER_ASSET_PROFILE_PROCESS_JOB_OPTIONS,
                jobId: getAssetProfileIdentifier({ dataSource, symbol }),
                priority: DATA_GATHERING_QUEUE_PRIORITY_LOW
              }
            };
          }
        )
      );
    }
  }

  private async isDataGatheringEnabled() {
    return (await this.propertyService.getByKey(
      PROPERTY_IS_DATA_GATHERING_ENABLED
    )) === false
      ? false
      : true;
  }
}
