import { normalizeActivityAccountingDate } from '@ghostfolio/api/app/portfolio/activity-accounting-date';
import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import {
  DEFAULT_CURRENCY,
  DERIVED_CURRENCIES,
  PROPERTY_CURRENCIES
} from '@ghostfolio/common/config';
import {
  DATE_FORMAT,
  getAssetProfileIdentifier,
  getStartOfUtcDateOfYesterday,
  resetHours
} from '@ghostfolio/common/helper';
import { DataProviderHistoricalResponse } from '@ghostfolio/common/interfaces';

import { utc } from '@date-fns/utc';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource, Prisma } from '@prisma/client';
import { Big } from 'big.js';
import {
  eachDayOfInterval,
  format,
  isBefore,
  isToday,
  subDays
} from 'date-fns';
import { isNumber } from 'lodash-es';
import ms from 'ms';
import { AsyncLocalStorage } from 'node:async_hooks';

import { ExchangeRatesByCurrency } from './interfaces/exchange-rate-data.interface';
import {
  createPortfolioResponseFxCapture,
  PortfolioResponseFxCapture,
  PortfolioResponseFxRateUnavailableError,
  validatePortfolioResponseFxCapture
} from './interfaces/portfolio-response-fx-capture.interface';

interface SnapshotFxContext {
  dependencyKey: string;
  derivedCurrencyFactors: Readonly<Record<string, number>>;
  exchangeRates: Readonly<Record<string, number>>;
}

interface SnapshotFxDependencies {
  currencies: string[];
  dataSource: DataSource;
  key: string;
}

@Injectable()
export class ExchangeRateDataService {
  private readonly logger = new Logger(ExchangeRateDataService.name);

  private currencies: string[] = [];
  private currencyPairs: DataGatheringItem[] = [];
  private derivedCurrencyFactors: { [currencyPair: string]: number } = {};
  private exchangeRates: { [currencyPair: string]: number } = {};
  private pendingRefresh?: {
    initialize: boolean;
    promise: Promise<void>;
  };
  // Scoped rates cannot be replaced by a cron refresh during an async job.
  private readonly snapshotFxContext =
    new AsyncLocalStorage<SnapshotFxContext>();
  private readonly responseFxExecution = new AsyncLocalStorage<{
    capture: PortfolioResponseFxCapture;
    invalidRate: boolean;
  }>();
  private readonly snapshotFxCache = new Map<
    string,
    { context: SnapshotFxContext; expiresAt: number }
  >();
  private readonly pendingSnapshotFx = new Map<
    string,
    Promise<SnapshotFxContext | undefined>
  >();
  private static readonly MAX_SNAPSHOT_FX_CONTEXTS = 32;

  public constructor(
    private readonly dataProviderService: DataProviderService,
    private readonly marketDataService: MarketDataService,
    private readonly prismaService: PrismaService,
    private readonly propertyService: PropertyService
  ) {}

  public getCurrencies() {
    return this.currencies?.length > 0 ? this.currencies : [DEFAULT_CURRENCY];
  }

  public getCurrencyPairs() {
    return this.currencyPairs;
  }

  @LogPerformance
  public async getExchangeRatesByCurrency({
    currencies,
    endDate = new Date(),
    startDate,
    targetCurrency,
    transaction
  }: {
    currencies: string[];
    endDate?: Date;
    startDate: Date;
    targetCurrency: string;
    transaction?: Prisma.TransactionClient;
  }): Promise<ExchangeRatesByCurrency> {
    if (!startDate) {
      return {};
    }

    const exchangeRatesByCurrency: {
      [currency: string]: { [dateString: string]: number };
    } = {};

    for (const currency of currencies) {
      exchangeRatesByCurrency[`${currency}${targetCurrency}`] =
        await this.getExchangeRates({
          endDate,
          startDate,
          currencyFrom: currency,
          currencyTo: targetCurrency,
          transaction
        });

      const dateStrings = Object.keys(
        exchangeRatesByCurrency[`${currency}${targetCurrency}`]
      );
      const lastDateString = dateStrings.reduce((a, b) => {
        return a > b ? a : b;
      }, '');

      let previousExchangeRate =
        exchangeRatesByCurrency[`${currency}${targetCurrency}`]?.[
          lastDateString
        ] ?? 1;

      // Start from the most recent date and fill in missing exchange rates
      // using the latest available rate
      for (
        let date = endDate;
        !isBefore(date, startDate);
        date = subDays(date, 1)
      ) {
        const dateString = format(date, DATE_FORMAT);

        // Check if the exchange rate for the current date is missing
        if (
          isNaN(
            exchangeRatesByCurrency[`${currency}${targetCurrency}`][dateString]
          )
        ) {
          // If missing, fill with the previous exchange rate
          exchangeRatesByCurrency[`${currency}${targetCurrency}`][dateString] =
            previousExchangeRate;

          if (currency === DEFAULT_CURRENCY && isBefore(date, new Date())) {
            this.logger.error(
              `No exchange rate has been found for ${currency}${targetCurrency} at ${dateString}`
            );
          }
        } else {
          // If available, update the previous exchange rate
          previousExchangeRate =
            exchangeRatesByCurrency[`${currency}${targetCurrency}`][dateString];
        }
      }
    }

    return exchangeRatesByCurrency;
  }

  public hasCurrencyPair(currency1: string, currency2: string) {
    return this.currencyPairs.some(({ symbol }) => {
      return (
        symbol === `${currency1}${currency2}` ||
        symbol === `${currency2}${currency1}`
      );
    });
  }

  public initialize(): Promise<void> {
    return this.enqueueRefresh(true);
  }

  public loadCurrencies(): Promise<void> {
    return this.enqueueRefresh(false);
  }

  public toCurrency(
    aValue: number,
    aFromCurrency: string,
    aToCurrency: string
  ) {
    if (aValue === 0) {
      return 0;
    }

    const context = this.snapshotFxContext.getStore();
    const exchangeRates = context?.exchangeRates ?? this.exchangeRates;
    let factor: number;

    if (aFromCurrency === aToCurrency) {
      factor = 1;
    } else {
      if (exchangeRates[`${aFromCurrency}${aToCurrency}`]) {
        factor = exchangeRates[`${aFromCurrency}${aToCurrency}`];
      } else {
        // Calculate indirectly via base currency
        const factor1 = exchangeRates[`${aFromCurrency}${DEFAULT_CURRENCY}`];
        const factor2 = exchangeRates[`${DEFAULT_CURRENCY}${aToCurrency}`];

        factor = factor1 * factor2;
      }
    }

    if (context) {
      if (Number.isFinite(factor) && factor > 0) {
        return factor * aValue;
      }
      const derivedFactor =
        context.derivedCurrencyFactors[`${aFromCurrency}${aToCurrency}`];
      if (Number.isFinite(derivedFactor) && derivedFactor > 0) {
        return derivedFactor * aValue;
      }
      // A guarded response must remain uncertifiable even if an intermediate
      // caller catches the missing current rate and supplies a fallback.
      const execution = this.responseFxExecution.getStore();
      if (execution) {
        execution.invalidRate = true;
        throw new PortfolioResponseFxRateUnavailableError(
          `Snapshot FX rate unavailable for ${aFromCurrency}${aToCurrency}`
        );
      }
      // Do not certify a snapshot that silently used a 1:1 conversion.
      throw new Error(
        `Snapshot FX rate unavailable for ${aFromCurrency}${aToCurrency}`
      );
    }

    if (isNumber(factor) && !isNaN(factor)) {
      return factor * aValue;
    }

    // Fallback with error, if currencies are not available
    this.logger.error(
      `No exchange rate has been found for ${aFromCurrency}${aToCurrency}`
    );

    return aValue;
  }

  public async toCurrencyAtDate(
    aValue: number,
    aFromCurrency: string,
    aToCurrency: string,
    aDate: Date,
    transaction?: Prisma.TransactionClient
  ) {
    if (aValue === 0) {
      return 0;
    }

    const accountingDate = normalizeActivityAccountingDate(aDate);

    if (isToday(accountingDate)) {
      return this.toCurrency(aValue, aFromCurrency, aToCurrency);
    }

    const derivedCurrencyFactor = (this.snapshotFxContext.getStore()
      ?.derivedCurrencyFactors ?? this.derivedCurrencyFactors)[
      `${aFromCurrency}${aToCurrency}`
    ];
    let factor: number | undefined;

    if (aFromCurrency === aToCurrency) {
      factor = 1;
    } else if (derivedCurrencyFactor) {
      factor = derivedCurrencyFactor;
    } else {
      const dataSource =
        this.dataProviderService.getDataSourceForExchangeRates();
      const symbol = `${aFromCurrency}${aToCurrency}`;

      const marketData = await this.marketDataService.get({
        dataSource,
        symbol,
        date: accountingDate,
        transaction
      });

      if (marketData?.marketPrice) {
        factor = marketData?.marketPrice;
      } else {
        // Calculate indirectly via base currency

        let marketPriceBaseCurrencyFromCurrency: number | undefined;
        let marketPriceBaseCurrencyToCurrency: number | undefined;

        try {
          if (aFromCurrency === DEFAULT_CURRENCY) {
            marketPriceBaseCurrencyFromCurrency = 1;
          } else {
            marketPriceBaseCurrencyFromCurrency = (
              await this.marketDataService.get({
                dataSource,
                date: accountingDate,
                symbol: `${DEFAULT_CURRENCY}${aFromCurrency}`,
                transaction
              })
            )?.marketPrice;
          }
        } catch {}

        try {
          if (aToCurrency === DEFAULT_CURRENCY) {
            marketPriceBaseCurrencyToCurrency = 1;
          } else {
            marketPriceBaseCurrencyToCurrency = (
              await this.marketDataService.get({
                dataSource,
                date: accountingDate,
                symbol: `${DEFAULT_CURRENCY}${aToCurrency}`,
                transaction
              })
            )?.marketPrice;
          }
        } catch {}

        if (
          isNumber(marketPriceBaseCurrencyFromCurrency) &&
          isNumber(marketPriceBaseCurrencyToCurrency)
        ) {
          // Calculate the opposite direction
          factor =
            (1 / marketPriceBaseCurrencyFromCurrency) *
            marketPriceBaseCurrencyToCurrency;
        }
      }
    }

    if (isNumber(factor) && !isNaN(factor)) {
      return factor * aValue;
    }

    this.logger.error(
      `No exchange rate has been found for ${aFromCurrency}${aToCurrency} at ${format(
        accountingDate,
        DATE_FORMAT
      )}`
    );

    return undefined;
  }

  /**
   * Bind an immutable FX map to one portfolio calculation. Persistent
   * dependency revisions are checked before and after the read-only load.
   * The regular process-wide cron map is not modified or used as fallback.
   * Undefined means the dependencies changed during loading; the caller
   * must discard the job, not publish a value under a newer namespace.
   */
  public async withSynchronizedSnapshotRates<T>(
    {
      userId,
      userCurrency,
      ttlMs
    }: { userId: string; userCurrency: string; ttlMs: number },
    operation: () => Promise<T>
  ): Promise<T | undefined> {
    const responseCapture = this.getPortfolioResponseFxCapture();
    if (responseCapture) {
      if (
        responseCapture.userId !== userId ||
        responseCapture.userCurrency !== userCurrency
      ) {
        throw new Error('Portfolio response FX scope mismatch');
      }
      return operation();
    }
    const dependencies = await this.readSnapshotFxDependencies(
      userId,
      userCurrency
    );
    let context = this.snapshotFxCache.get(dependencies.key);
    if (context && context.expiresAt <= Date.now()) {
      this.snapshotFxCache.delete(dependencies.key);
      context = undefined;
    }

    if (context) {
      return this.snapshotFxContext.run(context.context, operation);
    }

    let pending = this.pendingSnapshotFx.get(dependencies.key);
    if (!pending) {
      const promise = this.loadSnapshotFxContext({
        dependencies,
        userId,
        userCurrency,
        ttlMs
      });
      this.pendingSnapshotFx.set(dependencies.key, promise);
      const clear = () => {
        if (this.pendingSnapshotFx.get(dependencies.key) === promise) {
          this.pendingSnapshotFx.delete(dependencies.key);
        }
      };
      void promise.then(clear, clear);
      pending = promise;
    }

    const loaded = await pending;
    if (!loaded) {
      return undefined;
    }
    return this.snapshotFxContext.run(loaded, operation);
  }

  /** The capture is present only for the guarded response and its explicit job. */
  public getPortfolioResponseFxCapture():
    PortfolioResponseFxCapture | undefined {
    return this.responseFxExecution.getStore()?.capture;
  }

  /** Freeze current FX before any financial input reads. A cache miss can hand
   * this exact map to another process; a cache hit must match its identity.
   * Historical exchange-rate acquisition retains its existing DB semantics.
   */
  public async withPortfolioResponseRates<T>(
    scope: { userId: string; userCurrency: string; ttlMs: number },
    operation: () => Promise<T>
  ): Promise<T | undefined> {
    const existing = this.getPortfolioResponseFxCapture();
    if (existing) {
      if (
        existing.userId !== scope.userId ||
        existing.userCurrency !== scope.userCurrency
      ) {
        throw new Error('Portfolio response FX scope mismatch');
      }
      return operation();
    }

    return this.withSynchronizedSnapshotRates(scope, async () => {
      const context = this.snapshotFxContext.getStore();
      if (!context) {
        throw new Error('Portfolio response FX context unavailable');
      }
      const capture = createPortfolioResponseFxCapture({
        ...context,
        userId: scope.userId,
        userCurrency: scope.userCurrency
      });
      return this.responseFxExecution.run(
        { capture, invalidRate: false },
        operation
      );
    });
  }

  /** Bind the capture from an internal Bull job, without fetching new quotes.
   * The caller still checks its durable portfolio revision before publication.
   */
  public async withCapturedPortfolioResponseRates<T>(
    scope: { userId: string; userCurrency: string },
    supplied: PortfolioResponseFxCapture,
    operation: () => Promise<T>
  ): Promise<T | undefined> {
    const capture = validatePortfolioResponseFxCapture(supplied);
    if (
      capture.userId !== scope.userId ||
      capture.userCurrency !== scope.userCurrency
    ) {
      throw new Error('Portfolio response FX scope mismatch');
    }
    const existing = this.getPortfolioResponseFxCapture();
    if (existing && existing.id !== capture.id) {
      throw new Error('Portfolio response FX capture mismatch');
    }
    const dependencies = await this.readSnapshotFxDependencies(
      scope.userId,
      scope.userCurrency
    );
    if (dependencies.key !== capture.dependencyKey) {
      return undefined;
    }
    if (existing) {
      return operation();
    }
    return this.responseFxExecution.run({ capture, invalidRate: false }, () =>
      this.snapshotFxContext.run(capture, operation)
    );
  }

  /** Also checks the UTC accounting-day component of the dependency identity. */
  public async isPortfolioResponseFxCurrent(): Promise<boolean> {
    const execution = this.responseFxExecution.getStore();
    if (!execution || execution.invalidRate) {
      return false;
    }
    const { capture } = execution;
    const dependencies = await this.readSnapshotFxDependencies(
      capture.userId,
      capture.userCurrency
    );
    return dependencies.key === capture.dependencyKey;
  }

  private async readSnapshotFxDependencies(
    userId: string,
    userCurrency: string
  ): Promise<SnapshotFxDependencies> {
    const fxDataSource =
      this.dataProviderService.getDataSourceForExchangeRates();
    if (!Object.values(DataSource).includes(fxDataSource)) {
      throw new Error('Persistent snapshot FX data source unavailable');
    }
    const derivedRoots = JSON.stringify(
      Object.fromEntries(
        DERIVED_CURRENCIES.map(({ currency, rootCurrency }) => [
          currency,
          rootCurrency
        ])
      )
    );

    // Match the currency universe of PortfolioSnapshotRevisionService.
    // Read the currency set and its revision in a single MVCC statement.
    const [result] = await this.prismaService.$queryRaw<
      { currencies: string[]; hasGlobal: boolean; revision: string }[]
    >`
      WITH profiles AS (
        SELECT DISTINCT p."id", p."dataSource", p."symbol",
          p."currency" AS "profileCurrency", o."currency" AS "orderCurrency"
        FROM "Order" o JOIN "SymbolProfile" p ON p."id" = o."symbolProfileId"
        WHERE o."userId" = ${userId}
      ), accounts AS (
        SELECT "id", "currency" FROM "Account" WHERE "userId" = ${userId}
      ), native_currencies AS (
        SELECT ${userCurrency}::text AS currency
        UNION SELECT "profileCurrency" FROM profiles
        UNION SELECT "orderCurrency" FROM profiles
        UNION SELECT "currency" FROM accounts
        UNION SELECT s."currency" FROM accounts a
          JOIN "AccountCashState" s ON s."accountId" = a."id" AND s."userId" = ${userId}
        UNION SELECT "transferCounterpartyCurrency" FROM "CashEvent"
          WHERE "userId" = ${userId} AND "transferCounterpartyCurrency" IS NOT NULL
      ), normalized_currencies AS (
        -- Keep raw currencies too: legacy FX and activity conversion may use
        -- their raw pairs, while historical MWR uses normalized root pairs.
        SELECT currency FROM native_currencies
        WHERE currency IS NOT NULL AND currency <> ''
        UNION
        SELECT mapping.root FROM native_currencies n
        JOIN jsonb_each_text(${derivedRoots}::jsonb) AS mapping(derived, root)
          ON mapping.derived = n.currency
      ), fx_currencies AS (
        SELECT currency FROM normalized_currencies
        UNION SELECT ${DEFAULT_CURRENCY}::text
          WHERE (SELECT count(*) FROM normalized_currencies) > 1
      ), scopes AS (
        SELECT 'global' AS scope
        UNION SELECT portfolio_snapshot_market_scope(${fxDataSource}::text, f.currency || t.currency)
        FROM fx_currencies f CROSS JOIN fx_currencies t
        WHERE f.currency <> t.currency
      )
      SELECT
        ARRAY(SELECT currency FROM fx_currencies ORDER BY currency) AS currencies,
        encode(sha256(convert_to(
          COALESCE(string_agg("token"::text, ',' ORDER BY "token"), ''),
          'UTF8'
        )), 'hex') AS revision,
        count(*) FILTER (WHERE "scope" = 'global') > 0 AS "hasGlobal"
      FROM "PortfolioSnapshotRevision"
      WHERE "scope" IN (SELECT scope FROM scopes)
    `;

    if (
      !result?.hasGlobal ||
      !/^[a-f0-9]{64}$/.test(result.revision) ||
      !Array.isArray(result.currencies) ||
      result.currencies.length === 0
    ) {
      throw new Error('Persistent snapshot FX revision unavailable');
    }

    return {
      currencies: result.currencies,
      dataSource: fxDataSource,
      key: JSON.stringify([
        fxDataSource,
        result.currencies,
        result.revision,
        getStartOfUtcDateOfYesterday().toISOString()
      ])
    };
  }

  private async loadSnapshotFxContext({
    dependencies,
    userId,
    userCurrency,
    ttlMs
  }: {
    dependencies: SnapshotFxDependencies;
    userId: string;
    userCurrency: string;
    ttlMs: number;
  }): Promise<SnapshotFxContext | undefined> {
    const currencyPairs =
      dependencies.currencies.length > 1
        ? dependencies.currencies
            .filter((currency) => currency !== DEFAULT_CURRENCY)
            .map((currency) => ({
              dataSource: dependencies.dataSource,
              symbol: `${DEFAULT_CURRENCY}${currency}`
            }))
        : [];
    const derivedCurrencyFactors: Record<string, number> = {};
    for (const { currency, factor, rootCurrency } of DERIVED_CURRENCIES) {
      derivedCurrencyFactors[`${currency}${rootCurrency}`] = 1 / factor;
      derivedCurrencyFactors[`${rootCurrency}${currency}`] = factor;
    }

    // Keep the existing quote-over-yesterday-close priority and conversion
    // arithmetic, but never reuse the previous map or the Redis quote cache.
    const exchangeRates = await this.fetchExchangeRates(
      currencyPairs,
      {},
      true
    );
    const current = await this.readSnapshotFxDependencies(userId, userCurrency);
    if (current.key !== dependencies.key) {
      return undefined;
    }

    const context: SnapshotFxContext = {
      dependencyKey: dependencies.key,
      derivedCurrencyFactors: Object.freeze(derivedCurrencyFactors),
      exchangeRates: Object.freeze(exchangeRates)
    };
    // A partial map may still suffice for a filtered calculation, but must
    // not suppress a new acquisition on the next job if a quote was omitted.
    const complete = currencyPairs.every(({ symbol }) => {
      const rate = exchangeRates[symbol];
      return Number.isFinite(rate) && rate > 0;
    });
    if (complete && Number.isFinite(ttlMs) && ttlMs > 0) {
      // Bounded by count and lifetime; no per-user unbounded retained maps.
      if (
        this.snapshotFxCache.size >=
        ExchangeRateDataService.MAX_SNAPSHOT_FX_CONTEXTS
      ) {
        this.snapshotFxCache.delete(this.snapshotFxCache.keys().next().value);
      }
      this.snapshotFxCache.set(dependencies.key, {
        context,
        expiresAt: Date.now() + ttlMs
      });
    }
    return context;
  }

  private enqueueRefresh(initialize: boolean): Promise<void> {
    const previous = this.pendingRefresh;

    // Concurrent periodic loads can share the same work. Initialization must
    // run again if requested, since new currencies may have been introduced
    // after an earlier initialization read the currency universe.
    if (!initialize && previous && !previous.initialize) {
      return previous.promise;
    }

    const predecessor = previous?.promise.catch(() => undefined);
    const promise = (predecessor ?? Promise.resolve()).then(async () => {
      if (initialize) {
        const currencies = await this.prepareCurrencies();
        const derivedCurrencyFactors: { [currencyPair: string]: number } = {};

        for (const { currency, factor, rootCurrency } of DERIVED_CURRENCIES) {
          derivedCurrencyFactors[`${currency}${rootCurrency}`] = 1 / factor;
          derivedCurrencyFactors[`${rootCurrency}${currency}`] = factor;
        }

        const currencyPairs = this.prepareCurrencyPairs(currencies).map(
          ({ currency1, currency2, dataSource }) => ({
            dataSource,
            symbol: `${currency1}${currency2}`
          })
        );
        const exchangeRates = await this.fetchExchangeRates(currencyPairs);

        // Publish the complete state synchronously, only after all I/O.
        this.currencies = currencies;
        this.currencyPairs = currencyPairs;
        this.derivedCurrencyFactors = derivedCurrencyFactors;
        this.exchangeRates = exchangeRates;
      } else {
        // Preserve the existing periodic-load fallback for absent quotes.
        // Copy it, so even a failed refresh cannot mutate the published map.
        this.exchangeRates = await this.fetchExchangeRates(
          this.currencyPairs,
          this.exchangeRates
        );
      }
    });

    this.pendingRefresh = { initialize, promise };
    const clear = () => {
      if (this.pendingRefresh?.promise === promise) {
        this.pendingRefresh = undefined;
      }
    };
    void promise.then(clear, clear);

    return promise;
  }

  private async fetchExchangeRates(
    currencyPairs: DataGatheringItem[],
    previousRates: { [currencyPair: string]: number } = {},
    strictSnapshot = false
  ): Promise<{ [currencyPair: string]: number }> {
    const exchangeRates = { ...previousRates };
    if (strictSnapshot && currencyPairs.length === 0) {
      return exchangeRates;
    }
    const startOfUtcDateOfYesterday = getStartOfUtcDateOfYesterday();

    const dateStringOfYesterday = format(
      startOfUtcDateOfYesterday,
      DATE_FORMAT,
      { in: utc }
    );

    const historicalData = await this.dataProviderService.getHistorical({
      assetProfileIdentifiers: currencyPairs,
      from: startOfUtcDateOfYesterday,
      to: startOfUtcDateOfYesterday,
      ...(strictSnapshot ? { throwOnError: true } : {})
    });

    const quotes = await this.dataProviderService.getQuotes({
      items: currencyPairs.map(({ dataSource, symbol }) => {
        return { dataSource, symbol };
      }),
      requestTimeout: ms('30 seconds'),
      ...(strictSnapshot ? { useCache: false, persistResults: false } : {})
    });

    const result: {
      [symbol: string]: { [date: string]: DataProviderHistoricalResponse };
    } = {};

    for (const { dataSource, symbol } of currencyPairs) {
      const assetProfileIdentifier = getAssetProfileIdentifier({
        dataSource,
        symbol
      });

      const historical = historicalData[assetProfileIdentifier];
      const close = historical?.[dateStringOfYesterday]?.marketPrice;
      if (
        historical &&
        (!strictSnapshot || (Number.isFinite(close) && close > 0))
      ) {
        result[symbol] = strictSnapshot
          ? { [dateStringOfYesterday]: { marketPrice: close } }
          : historical;
      }

      const quote = quotes[assetProfileIdentifier];

      if (
        isNumber(quote?.marketPrice) &&
        (!strictSnapshot ||
          (Number.isFinite(quote.marketPrice) && quote.marketPrice > 0))
      ) {
        result[symbol] = {
          [dateStringOfYesterday]: {
            marketPrice: quote.marketPrice
          }
        };
      }
    }

    // If only the persisted root close is available, use the same fixed
    // factor as DataProviderService uses for live derived quotes.
    if (strictSnapshot) {
      for (const { currency, rootCurrency, factor } of DERIVED_CURRENCIES) {
        const symbol = `${DEFAULT_CURRENCY}${currency}`;
        const root =
          result[`${DEFAULT_CURRENCY}${rootCurrency}`]?.[dateStringOfYesterday]
            ?.marketPrice;
        if (
          currencyPairs.some((pair) => pair.symbol === symbol) &&
          !result[symbol] &&
          Number.isFinite(root) &&
          root > 0
        ) {
          result[symbol] = {
            [dateStringOfYesterday]: {
              marketPrice: new Big(root).mul(factor).toNumber()
            }
          };
        }
      }
    }

    const resultExtended = result;

    for (const symbol of Object.keys(result)) {
      const [currency1, currency2] = symbol.match(/.{1,3}/g) ?? [];
      const [date] = Object.keys(result[symbol]);

      // Calculate the opposite direction
      resultExtended[`${currency2}${currency1}`] = {
        [date]: {
          marketPrice: 1 / result[symbol][date].marketPrice
        }
      };
    }

    for (const symbol of Object.keys(resultExtended)) {
      const [currency1, currency2] = symbol.match(/.{1,3}/g) ?? [];

      exchangeRates[symbol] =
        resultExtended[symbol]?.[dateStringOfYesterday]?.marketPrice;

      if (!exchangeRates[symbol]) {
        // Not found, calculate indirectly via base currency
        exchangeRates[symbol] =
          resultExtended[`${currency1}${DEFAULT_CURRENCY}`]?.[
            dateStringOfYesterday
          ]?.marketPrice *
          resultExtended[`${DEFAULT_CURRENCY}${currency2}`]?.[
            dateStringOfYesterday
          ]?.marketPrice;

        // Calculate the opposite direction
        exchangeRates[`${currency2}${currency1}`] = 1 / exchangeRates[symbol];
      }
    }

    return exchangeRates;
  }

  private async getExchangeRates({
    currencyFrom,
    currencyTo,
    endDate = new Date(),
    startDate,
    transaction
  }: {
    currencyFrom: string;
    currencyTo: string;
    endDate?: Date;
    startDate: Date;
    transaction?: Prisma.TransactionClient;
  }) {
    const dates = eachDayOfInterval({ end: endDate, start: startDate });

    // Persisted exchange rates use UTC accounting dates.
    const marketStartDate = resetHours(startDate);
    const marketEndDate = resetHours(endDate);

    marketEndDate.setUTCDate(marketEndDate.getUTCDate() + 1);
    const factors: { [dateString: string]: number } = {};

    if (currencyFrom === currencyTo) {
      for (const date of dates) {
        factors[format(date, DATE_FORMAT)] = 1;
      }

      return factors;
    }

    const derivedCurrencyFactor = (this.snapshotFxContext.getStore()
      ?.derivedCurrencyFactors ?? this.derivedCurrencyFactors)[
      `${currencyFrom}${currencyTo}`
    ];

    if (derivedCurrencyFactor) {
      for (const date of dates) {
        factors[format(date, DATE_FORMAT)] = derivedCurrencyFactor;
      }

      return factors;
    }

    const dataSource = this.dataProviderService.getDataSourceForExchangeRates();
    const symbol = `${currencyFrom}${currencyTo}`;

    const marketData = await this.marketDataService.getRange({
      assetProfileIdentifiers: [
        {
          dataSource,
          symbol
        }
      ],
      dateQuery: { gte: marketStartDate, lt: marketEndDate },
      transaction
    });

    if (marketData?.length > 0) {
      for (const { date, marketPrice } of marketData) {
        factors[format(date, DATE_FORMAT, { in: utc })] = marketPrice;
      }
    } else {
      // Calculate indirectly via base currency

      const marketPriceBaseCurrencyFromCurrency: {
        [dateString: string]: number;
      } = {};
      const marketPriceBaseCurrencyToCurrency: {
        [dateString: string]: number;
      } = {};

      try {
        if (currencyFrom === DEFAULT_CURRENCY) {
          for (const date of dates) {
            marketPriceBaseCurrencyFromCurrency[format(date, DATE_FORMAT)] = 1;
          }
        } else {
          const marketData = await this.marketDataService.getRange({
            assetProfileIdentifiers: [
              {
                dataSource,
                symbol: `${DEFAULT_CURRENCY}${currencyFrom}`
              }
            ],
            dateQuery: { gte: marketStartDate, lt: marketEndDate },
            transaction
          });

          for (const { date, marketPrice } of marketData) {
            marketPriceBaseCurrencyFromCurrency[
              format(date, DATE_FORMAT, { in: utc })
            ] = marketPrice;
          }
        }
      } catch {}

      try {
        if (currencyTo === DEFAULT_CURRENCY) {
          for (const date of dates) {
            marketPriceBaseCurrencyToCurrency[format(date, DATE_FORMAT)] = 1;
          }
        } else {
          const marketData = await this.marketDataService.getRange({
            assetProfileIdentifiers: [
              {
                dataSource,
                symbol: `${DEFAULT_CURRENCY}${currencyTo}`
              }
            ],
            dateQuery: {
              gte: marketStartDate,
              lt: marketEndDate
            },
            transaction
          });

          for (const { date, marketPrice } of marketData) {
            marketPriceBaseCurrencyToCurrency[
              format(date, DATE_FORMAT, { in: utc })
            ] = marketPrice;
          }
        }
      } catch {}

      for (const date of dates) {
        try {
          const factor =
            (1 /
              marketPriceBaseCurrencyFromCurrency[format(date, DATE_FORMAT)]) *
            marketPriceBaseCurrencyToCurrency[format(date, DATE_FORMAT)];

          if (isNaN(factor)) {
            throw new Error('Exchange rate is not a number');
          } else {
            factors[format(date, DATE_FORMAT)] = factor;
          }
        } catch {
          let errorMessage = `No exchange rate has been found for ${currencyFrom}${currencyTo} at ${format(
            date,
            DATE_FORMAT
          )}. Please complement market data for ${DEFAULT_CURRENCY}${currencyFrom}`;

          if (DEFAULT_CURRENCY !== currencyTo) {
            errorMessage = `${errorMessage} and ${DEFAULT_CURRENCY}${currencyTo}`;
          }

          this.logger.error(`${errorMessage}.`);
        }
      }
    }

    return factors;
  }

  private async prepareCurrencies(): Promise<string[]> {
    let currencies: string[] = [DEFAULT_CURRENCY];

    (
      await this.prismaService.account.findMany({
        distinct: ['currency'],
        orderBy: [{ currency: 'asc' }],
        select: { currency: true },
        where: {
          currency: {
            not: null
          }
        }
      })
    ).forEach(({ currency }) => {
      if (currency) {
        currencies.push(currency);
      }
    });

    (
      await this.prismaService.symbolProfile.findMany({
        distinct: ['currency'],
        orderBy: [{ currency: 'asc' }],
        select: { currency: true }
      })
    ).forEach(({ currency }) => {
      currencies.push(currency);
    });

    const customCurrencies =
      await this.propertyService.getByKey<string[]>(PROPERTY_CURRENCIES);

    if (customCurrencies?.length > 0) {
      currencies = currencies.concat(customCurrencies);
    }

    // Add derived currencies
    currencies.push('USX');

    for (const { currency, rootCurrency } of DERIVED_CURRENCIES) {
      if (currencies.includes(currency) || currencies.includes(rootCurrency)) {
        currencies.push(currency);
        currencies.push(rootCurrency);
      }
    }

    return Array.from(new Set(currencies)).filter(Boolean).sort();
  }

  private prepareCurrencyPairs(aCurrencies: string[]) {
    return aCurrencies
      .filter((currency) => {
        return currency !== DEFAULT_CURRENCY;
      })
      .map((currency) => {
        return {
          currency1: DEFAULT_CURRENCY,
          currency2: currency,
          dataSource: this.dataProviderService.getDataSourceForExchangeRates(),
          symbol: `${DEFAULT_CURRENCY}${currency}`
        };
      });
  }
}
