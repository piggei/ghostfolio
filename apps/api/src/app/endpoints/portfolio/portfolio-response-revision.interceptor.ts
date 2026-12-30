import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { PortfolioResponseFxRateUnavailableError } from '@ghostfolio/api/services/exchange-rate-data/interfaces/portfolio-response-fx-capture.interface';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PortfolioSnapshotRevisionService } from '@ghostfolio/api/services/redis-cache/portfolio-snapshot-revision.service';
import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';
import type { UserSettings } from '@ghostfolio/common/interfaces';
import type { RequestWithUser } from '@ghostfolio/common/types';

import {
  CallHandler,
  ExecutionContext,
  Injectable,
  InternalServerErrorException,
  NestInterceptor,
  ServiceUnavailableException
} from '@nestjs/common';
import { defer, lastValueFrom, Observable } from 'rxjs';

/**
 * Optimistic boundary for unary HTTP portfolio reads. This is not a database
 * snapshot: only dependencies tracked by the durable revision are protected.
 * The optional response FX context additionally binds current-rate conversions.
 * Never retry the handler or emit a result before validation.
 */
@Injectable()
export class PortfolioResponseRevisionInterceptor implements NestInterceptor {
  public constructor(
    private readonly configurationService: ConfigurationService,
    private readonly prismaService: PrismaService,
    private readonly revisionService: PortfolioSnapshotRevisionService,
    private readonly exchangeRateDataService?: ExchangeRateDataService
  ) {}

  public intercept(
    context: ExecutionContext,
    next: CallHandler
  ): Observable<unknown> {
    if (
      this.configurationService.get('GHOSTFOLIO_NG') !== true ||
      this.configurationService.get(
        'ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD'
      ) !== true
    ) {
      return next.handle();
    }

    return defer(async () => {
      const { impersonation } =
        context.switchToHttp().getRequest<RequestWithUser>() ?? {};
      if (!impersonation?.userId || !impersonation.userSettings) {
        throw new InternalServerErrorException(
          'The impersonation context is missing'
        );
      }

      // The authorized target, not the authenticating account, defines the
      // portfolio and FX dependencies. Guard resolution precedes this interceptor.
      const { userId, userSettings } = impersonation;
      const currency = userSettings.baseCurrency ?? DEFAULT_CURRENCY;
      const requireReady =
        this.configurationService.get(
          'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
        ) === true;
      const before = await this.readRevision(userId, currency, requireReady);

      // Settings may have changed between authentication/impersonation and the
      // first revision read. Do not validate a calculation against the wrong
      // currency universe. Later changes are detected by the final revision.
      await this.assertCurrentCurrency(userId, currency);

      // lastValueFrom deliberately buffers the unary response, including all
      // asynchronous controller work. Errors from the handler remain unchanged.
      const result =
        this.configurationService.get(
          'ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT'
        ) === true
          ? await this.withResponseRates(userId, currency, next)
          : await lastValueFrom(next.handle());
      const after = await this.readRevision(userId, currency, requireReady);
      if (before !== after) {
        throw new ServiceUnavailableException(
          'Portfolio revision changed during request'
        );
      }
      return result;
    });
  }

  private async withResponseRates(
    userId: string,
    userCurrency: string,
    next: CallHandler
  ): Promise<unknown> {
    const exchangeRateDataService = this.exchangeRateDataService;
    if (!exchangeRateDataService) {
      throw new ServiceUnavailableException(
        'Portfolio response FX service unavailable'
      );
    }
    let entered = false;
    try {
      const result = await exchangeRateDataService.withPortfolioResponseRates(
        {
          userId,
          userCurrency,
          ttlMs: this.configurationService.get('CACHE_QUOTES_TTL')
        },
        async () => {
          entered = true;
          const value = await lastValueFrom(next.handle());
          // Unlike the historical revision, this also checks the accounting day.
          try {
            if (
              !(await exchangeRateDataService.isPortfolioResponseFxCurrent())
            ) {
              throw new ServiceUnavailableException(
                'Portfolio response FX revision changed or rate unavailable'
              );
            }
          } catch (error) {
            if (error instanceof ServiceUnavailableException) {
              throw error;
            }
            throw new ServiceUnavailableException(
              'Portfolio response FX revision unavailable'
            );
          }
          // Preserve valid undefined handler responses and distinguish them
          // from a superseded FX capture before the handler was invoked.
          return { value };
        }
      );
      if (!result) {
        throw new ServiceUnavailableException(
          'Portfolio response FX revision changed'
        );
      }
      return result.value;
    } catch (error) {
      if (error instanceof PortfolioResponseFxRateUnavailableError) {
        throw new ServiceUnavailableException(
          'Portfolio response FX rate unavailable'
        );
      }
      if (entered || error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new ServiceUnavailableException(
        'Portfolio response FX unavailable'
      );
    }
  }

  private async readRevision(
    userId: string,
    currency: string,
    requireReady: boolean
  ): Promise<string> {
    try {
      return await this.revisionService.getRevision(
        userId,
        currency,
        requireReady
      );
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new ServiceUnavailableException('Portfolio revision unavailable');
    }
  }

  private async assertCurrentCurrency(
    userId: string,
    currency: string
  ): Promise<void> {
    let user: { settings: { settings: unknown } | null } | null;
    try {
      user = await this.prismaService.user.findUnique({
        where: { id: userId },
        select: { settings: { select: { settings: true } } }
      });
    } catch {
      throw new ServiceUnavailableException('Portfolio settings unavailable');
    }
    // Match UserService's base currency default for missing settings.
    const configuredCurrency = (user?.settings?.settings as UserSettings | null)
      ?.baseCurrency;
    const currentCurrency = Boolean(configuredCurrency)
      ? configuredCurrency!
      : DEFAULT_CURRENCY;
    if (!user || currentCurrency !== currency) {
      throw new ServiceUnavailableException(
        'Portfolio settings changed before request'
      );
    }
  }
}
