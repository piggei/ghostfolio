import { ApiService } from '@ghostfolio/api/services/api/api.service';
import { PortfolioSnapshotService } from '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import {
  DEFAULT_CURRENCY,
  PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE_PRIORITY_LOW,
  PORTFOLIO_SNAPSHOT_PROCESS_JOB_NAME,
  PORTFOLIO_SNAPSHOT_PROCESS_JOB_OPTIONS
} from '@ghostfolio/common/config';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import ms from 'ms';

import { PortfolioChangedEvent } from './portfolio-changed.event';

@Injectable()
export class PortfolioChangedListener {
  private readonly logger = new Logger(PortfolioChangedListener.name);

  private static readonly DEBOUNCE_DELAY = ms('5 seconds');

  private debounceTimers = new Map<string, NodeJS.Timeout>();

  public constructor(
    private readonly apiService: ApiService,
    private readonly portfolioSnapshotService: PortfolioSnapshotService,
    private readonly redisCacheService: RedisCacheService,
    private readonly userService: UserService
  ) {}

  @OnEvent(PortfolioChangedEvent.getName())
  handlePortfolioChangedEvent(event: PortfolioChangedEvent) {
    const userId = event.getUserId();

    // Invalidate on every change; only background recomputation is debounced.
    // Handle failures for both legacy emit() and awaited emitAsync() producers.
    const invalidation = this.redisCacheService
      .removePortfolioSnapshotsByUserId({ userId })
      .then(() => true)
      .catch((error) => {
        this.logger.error(
          `Portfolio snapshot of user '${userId}' could not be invalidated`,
          error
        );
        return false;
      });

    const existingTimer = this.debounceTimers.get(userId);

    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    this.debounceTimers.set(
      userId,
      setTimeout(() => {
        this.debounceTimers.delete(userId);

        void invalidation.then((invalidated) => {
          if (invalidated) {
            return this.processPortfolioChanged({ userId });
          }
        });
      }, PortfolioChangedListener.DEBOUNCE_DELAY)
    );
    return invalidation;
  }

  private async processPortfolioChanged({ userId }: { userId: string }) {
    this.logger.log(`Portfolio of user '${userId}' has changed`);

    try {
      const user = await this.userService.user({ id: userId });

      if (!user) {
        return;
      }

      await this.redisCacheService.compactPortfolioSnapshotRevisions({
        userId
      });

      const userSettings = user.settings.settings;

      const filters = this.apiService.buildFiltersFromUserSettings({
        userSettings
      });

      const calculationType =
        userSettings.performanceCalculationType ??
        PerformanceCalculationType.ROAI;

      const userCurrency = userSettings.baseCurrency ?? DEFAULT_CURRENCY;
      const portfolioSnapshotKey =
        await this.redisCacheService.getCurrentPortfolioSnapshotKey({
          calculationType,
          filters,
          userCurrency,
          userId
        });

      // Recompute in the background to avoid a cold start on the next request
      await this.portfolioSnapshotService.addJobToQueue({
        data: {
          calculationType,
          filters,
          userId,
          userCurrency
        },
        name: PORTFOLIO_SNAPSHOT_PROCESS_JOB_NAME,
        opts: {
          ...PORTFOLIO_SNAPSHOT_PROCESS_JOB_OPTIONS,
          jobId: portfolioSnapshotKey,
          priority: PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE_PRIORITY_LOW
        }
      });
    } catch (error) {
      this.logger.error(
        `Portfolio snapshot of user '${userId}' could not be recomputed`,
        error
      );
    }
  }
}
