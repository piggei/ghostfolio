import { AccountBalanceService } from '@ghostfolio/api/services/account-balance/account-balance.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { PortfolioCalculatorFactory } from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator.factory';
import { PortfolioSnapshotValue } from '@ghostfolio/api/services/portfolio/interfaces/snapshot-value.interface';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import {
  DEFAULT_PROCESSOR_PORTFOLIO_SNAPSHOT_COMPUTATION_CONCURRENCY,
  PORTFOLIO_SNAPSHOT_PROCESS_JOB_NAME,
  PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE
} from '@ghostfolio/common/config';

import { Process, Processor } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { Job } from 'bull';
import { addMilliseconds } from 'date-fns';
import ms from 'ms';

import { PortfolioSnapshotQueueJob } from './interfaces/portfolio-snapshot-queue-job.interface';

@Injectable()
@Processor(PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE)
export class PortfolioSnapshotProcessor {
  private readonly logger = new Logger(PortfolioSnapshotProcessor.name);

  public constructor(
    private readonly accountBalanceService: AccountBalanceService,
    private readonly activitiesService: ActivitiesService,
    private readonly calculatorFactory: PortfolioCalculatorFactory,
    private readonly configurationService: ConfigurationService,
    private readonly redisCacheService: RedisCacheService,
    private readonly exchangeRateDataService?: ExchangeRateDataService
  ) {}

  @Process({
    concurrency: parseInt(
      process.env.PROCESSOR_PORTFOLIO_SNAPSHOT_COMPUTATION_CONCURRENCY ??
        DEFAULT_PROCESSOR_PORTFOLIO_SNAPSHOT_COMPUTATION_CONCURRENCY.toString(),
      10
    ),
    name: PORTFOLIO_SNAPSHOT_PROCESS_JOB_NAME
  })
  public async calculatePortfolioSnapshot(job: Job<PortfolioSnapshotQueueJob>) {
    try {
      const startTime = performance.now();
      const snapshotScope = {
        calculationType: job.data.calculationType,
        filters: job.data.filters,
        ...(job.data.fxContext ? { fxContextId: job.data.fxContext.id } : {}),
        userCurrency: job.data.userCurrency,
        userId: job.data.userId,
        withHiddenCash: job.data.withHiddenCash
      };
      const snapshotKey =
        await this.redisCacheService.getCurrentPortfolioSnapshotKey(
          snapshotScope
        );

      // Do not promote an old queued job into the current generation.
      // This also discards jobs queued by pre-v3 application versions.
      if (job.id !== snapshotKey) {
        return;
      }

      if (job.data.fxContext) {
        if (
          this.configurationService.get('GHOSTFOLIO_NG') !== true ||
          !this.exchangeRateDataService
        ) {
          throw new Error('Portfolio response FX synchronization unavailable');
        }
        return await this.exchangeRateDataService.withCapturedPortfolioResponseRates(
          {
            userId: job.data.userId,
            userCurrency: job.data.userCurrency
          },
          job.data.fxContext,
          async () => {
            if (
              (await this.redisCacheService.getCurrentPortfolioSnapshotKey(
                snapshotScope
              )) !== snapshotKey
            ) {
              return;
            }
            return this.computeSnapshot(job, snapshotKey, startTime);
          }
        );
      }

      if (this.configurationService.get('GHOSTFOLIO_NG') === true) {
        if (!this.exchangeRateDataService) {
          throw new Error('Snapshot FX synchronization service unavailable');
        }
        return await this.exchangeRateDataService.withSynchronizedSnapshotRates(
          {
            userId: job.data.userId,
            userCurrency: job.data.userCurrency,
            ttlMs: this.configurationService.get('CACHE_QUOTES_TTL')
          },
          async () => {
            // FX acquisition may take time. Do not start a financial read for
            // a job that was superseded while the context was being loaded.
            if (
              (await this.redisCacheService.getCurrentPortfolioSnapshotKey(
                snapshotScope
              )) !== snapshotKey
            ) {
              return;
            }
            return this.computeSnapshot(job, snapshotKey, startTime);
          }
        );
      }

      return await this.computeSnapshot(job, snapshotKey, startTime);
    } catch (error) {
      this.logger.error(
        `Portfolio snapshot calculation of user '${job.data.userId}' has failed: ${error.message}`
      );

      throw new Error(error);
    }
  }

  private async computeSnapshot(
    job: Job<PortfolioSnapshotQueueJob>,
    snapshotKey: string,
    startTime: number
  ) {
    const snapshotScope = {
      calculationType: job.data.calculationType,
      filters: job.data.filters,
      ...(job.data.fxContext ? { fxContextId: job.data.fxContext.id } : {}),
      userCurrency: job.data.userCurrency,
      userId: job.data.userId,
      withHiddenCash: job.data.withHiddenCash
    };
    this.logger.log(
      `Portfolio snapshot calculation of user '${job.data.userId}' has been started`
    );

    const { activities } =
      await this.activitiesService.getActivitiesForPortfolioCalculator({
        filters: job.data.filters,
        userCurrency: job.data.userCurrency,
        userId: job.data.userId,
        withHiddenCash: job.data.withHiddenCash,
        withCash: true
      });

    const accountBalanceItems =
      await this.accountBalanceService.getAccountBalanceItems({
        filters: job.data.filters,
        userCurrency: job.data.userCurrency,
        userId: job.data.userId,
        withHiddenCash: job.data.withHiddenCash
      });

    const portfolioCalculator = this.calculatorFactory.createCalculator({
      accountBalanceItems,
      activities,
      calculationType: job.data.calculationType,
      currency: job.data.userCurrency,
      filters: job.data.filters,
      usePortfolioSnapshotCache: false,
      userId: job.data.userId,
      withHiddenCash: job.data.withHiddenCash
    });

    const snapshot = await portfolioCalculator.getSnapshot();

    this.logger.log(
      `Portfolio snapshot calculation of user '${job.data.userId}' has been completed in ${(
        (performance.now() - startTime) /
        1000
      ).toFixed(3)} seconds`
    );

    if (
      job.data.fxContext &&
      !(await this.exchangeRateDataService?.isPortfolioResponseFxCurrent())
    ) {
      return;
    }

    if (
      (await this.redisCacheService.getCurrentPortfolioSnapshotKey(
        snapshotScope
      )) !== snapshotKey
    ) {
      return;
    }

    const freshnessTtl = this.configurationService.get('CACHE_QUOTES_TTL');
    const expiration = addMilliseconds(new Date(), freshnessTtl);

    // Even if invalidation happens after the last check, this write only
    // targets the captured namespace. Expire unreachable snapshots instead
    // of retaining generations indefinitely. Keep the existing freshness TTL.
    await this.redisCacheService.set(
      snapshotKey,
      JSON.stringify({
        calculationContext: portfolioCalculator.getCalculationContext(),
        expiration: expiration.getTime(),
        ...(job.data.fxContext ? { fxContextId: job.data.fxContext.id } : {}),
        portfolioSnapshot: snapshot
      } satisfies PortfolioSnapshotValue),
      Math.max(ms('1 day'), freshnessTtl)
    );

    return snapshot;
  }
}
