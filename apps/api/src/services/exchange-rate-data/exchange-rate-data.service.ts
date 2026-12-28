import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { NG_HISTORICAL_FX_POLICY_VERSION } from '@ghostfolio/api/services/exchange-rate-data/historical-fx-policy';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { normalizeActivityAccountingDate } from '@ghostfolio/api/services/portfolio/activity-accounting-date';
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
import {
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException
} from '@nestjs/common';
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
  private hasPublishedRates = false;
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
    private readonly propertyService: PropertyService,
    private readonly configurationService?: ConfigurationService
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
      if (this.configurationService?.get('GHOSTFOLIO_NG') === true) {
        exchangeRatesByCurrency[`${currency}${targetCurrency}`] =
          await this.getCausalExchangeRates({
            currencyFrom: currency,
            currencyTo: targetCurrency,
            startDate,
            endDate,
            transaction
          });
        continue;
      }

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

      if (dateStrings.length === 0) {
        this.logger.error(
          `No exchange rate has been found for ${currency}${targetCurrency}`
        );

        continue;
      }

      const lastDateString = dateStrings.reduce((a, b) => {
        return a > b ? a : b;
      }, '');

      let previousExchangeRate =
        exchangeRatesByCurrency[`${currency}${targetCurrency}`][lastDateString];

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

    const factor = this.resolveCurrentExchangeRate(aFromCurrency, aToCurrency);

    if (factor !== undefined) {
      return factor * aValue;
    }

    this.logger.error(
      `No exchange rate has been found for ${aFromCurrency}${aToCurrency}`
    );

    return undefined;
  }

  /**
   * Resolve a current rate without introducing a synthetic
   * cross-currency 1:1 conversion.
   */
  private isValidExchangeRate(rate: number | undefined): rate is number {
    return typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
  }

  private resolveCurrentExchangeRate(
    fromCurrency: string,
    toCurrency: string
  ): number | undefined {
    if (fromCurrency === toCurrency) {
      return 1;
    }

    const context = this.snapshotFxContext.getStore();
    const exchangeRates = context?.exchangeRates ?? this.exchangeRates;
    const pair = `${fromCurrency}${toCurrency}`;

    const directRate = exchangeRates[pair];

    if (this.isValidExchangeRate(directRate)) {
      return directRate;
    }

    const factor1 = exchangeRates[`${fromCurrency}${DEFAULT_CURRENCY}`];
    const factor2 = exchangeRates[`${DEFAULT_CURRENCY}${toCurrency}`];

    if (
      this.isValidExchangeRate(factor1) &&
      this.isValidExchangeRate(factor2)
    ) {
      const indirectRate = factor1 * factor2;

      if (this.isValidExchangeRate(indirectRate)) {
        return indirectRate;
      }
    }

    if (context) {
      const derivedFactor = context.derivedCurrencyFactors[pair];

      if (this.isValidExchangeRate(derivedFactor)) {
        return derivedFactor;
      }

      const execution = this.responseFxExecution.getStore();

      if (execution) {
        execution.invalidRate = true;

        throw new PortfolioResponseFxRateUnavailableError(
          `Snapshot FX rate unavailable for ${pair}`
        );
      }

      throw new Error(`Snapshot FX rate unavailable for ${pair}`);
    }

    return undefined;
  }

  private rejectRequiredConversion(
    fromCurrency: string,
    toCurrency: string,
    date?: Date
  ): never {
    const execution = this.responseFxExecution.getStore();

    if (execution) {
      execution.invalidRate = true;
    }

    const message =
      `Required FX conversion unavailable for ` +
      `${fromCurrency}${toCurrency}` +
      (date ? ` at ${format(date, DATE_FORMAT)}` : '');

    throw new PortfolioResponseFxRateUnavailableError(message);
  }

  public toCurrencyRequired(
    value: number,
    fromCurrency: string,
    toCurrency: string
  ): number {
    if (!Number.isFinite(value)) {
      return this.rejectRequiredConversion(fromCurrency, toCurrency);
    }

    if (value === 0 || fromCurrency === toCurrency) {
      return value;
    }

    const rate = this.resolveCurrentExchangeRate(fromCurrency, toCurrency);

    if (rate === undefined) {
      this.requirePublishedRates();
      return this.rejectRequiredConversion(fromCurrency, toCurrency);
    }

    const converted = value * rate;

    if (!Number.isFinite(converted)) {
      return this.rejectRequiredConversion(fromCurrency, toCurrency);
    }

    return converted;
  }

  public async toCurrencyAtDateRequired(
    value: number,
    fromCurrency: string,
    toCurrency: string,
    date: Date,
    transaction?: Prisma.TransactionClient
  ): Promise<number> {
    if (!Number.isFinite(value)) {
      return this.rejectRequiredConversion(fromCurrency, toCurrency, date);
    }

    if (value === 0 || fromCurrency === toCurrency) {
      return value;
    }

    const converted = await this.toCurrencyAtDate(
      value,
      fromCurrency,
      toCurrency,
      date,
      transaction
    );

    if (
      converted === undefined &&
      isToday(normalizeActivityAccountingDate(date))
    ) {
      this.requirePublishedRates();
    }

    if (converted === undefined || !Number.isFinite(converted)) {
      return this.rejectRequiredConversion(fromCurrency, toCurrency, date);
    }

    return converted;
  }

  public toFinancialCurrency(
    value: number,
    fromCurrency: string,
    toCurrency: string,
    { allowMissingRate = false } = {}
  ): number | undefined {
    if (this.configurationService?.get('GHOSTFOLIO_NG') !== true) {
      return this.toCurrency(value, fromCurrency, toCurrency);
    }

    if (!allowMissingRate || !Number.isFinite(value)) {
      return this.toCurrencyRequired(value, fromCurrency, toCurrency);
    }

    const converted = this.toCurrency(value, fromCurrency, toCurrency);
    if (converted === undefined) {
      this.requirePublishedRates();
    } else if (!Number.isFinite(converted)) {
      return this.rejectRequiredConversion(fromCurrency, toCurrency);
    }

    return converted;
  }

  public async toFinancialCurrencyAtDate(
    value: number,
    fromCurrency: string,
    toCurrency: string,
    date: Date,
    transaction?: Prisma.TransactionClient
  ): Promise<number | undefined> {
    if (this.configurationService?.get('GHOSTFOLIO_NG') === true) {
      return this.toCurrencyAtDateRequired(
        value,
        fromCurrency,
        toCurrency,
        date,
        transaction
      );
    }

    return this.toCurrencyAtDate(
      value,
      fromCurrency,
      toCurrency,
      date,
      transaction
    );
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

    const ng = this.configurationService?.get('GHOSTFOLIO_NG') === true;
    const accountingDay = resetHours(accountingDate);
    const today = resetHours(new Date());

    if (ng && accountingDay > today && aFromCurrency !== aToCurrency) {
      return undefined;
    }

    if (isToday(accountingDate)) {
      const factor = this.resolveCurrentExchangeRate(
        aFromCurrency,
        aToCurrency
      );

      if (factor !== undefined) {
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

    const derivedCurrencyFactor = (this.snapshotFxContext.getStore()
      ?.derivedCurrencyFactors ?? this.derivedCurrencyFactors)[
      `${aFromCurrency}${aToCurrency}`
    ];
    let factor: number | undefined;

    if (aFromCurrency === aToCurrency) {
      factor = 1;
    } else if (this.configurationService?.get('GHOSTFOLIO_NG') === true) {
      const rates = await this.getCausalExchangeRates({
        currencyFrom: aFromCurrency,
        currencyTo: aToCurrency,
        startDate: aDate,
        endDate: aDate,
        transaction
      });
      factor = rates[format(accountingDay, DATE_FORMAT, { in: utc })];
    } else if (this.isValidExchangeRate(derivedCurrencyFactor)) {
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

      if (this.isValidExchangeRate(marketData?.marketPrice)) {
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
          this.isValidExchangeRate(marketPriceBaseCurrencyFromCurrency) &&
          this.isValidExchangeRate(marketPriceBaseCurrencyToCurrency)
        ) {
          // Calculate the opposite direction
          factor =
            (1 / marketPriceBaseCurrencyFromCurrency) *
            marketPriceBaseCurrencyToCurrency;
        }
      }
    }

    if (this.isValidExchangeRate(factor)) {
      return factor * aValue;
    }

    this.logger.error(
      `No exchange rate has been found for ${aFromCurrency}${aToCurrency} at ${format(
        accountingDate,
        DATE_FORMAT
      )}`
    );

    const execution = this.responseFxExecution.getStore();

    if (execution) {
      execution.invalidRate = true;

      throw new PortfolioResponseFxRateUnavailableError(
        `Historical FX rate unavailable for ${aFromCurrency}${aToCurrency} at ${format(
          accountingDate,
          DATE_FORMAT
        )}`
      );
    }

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
        NG_HISTORICAL_FX_POLICY_VERSION,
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

  private requirePublishedRates() {
    if (
      !this.hasPublishedRates &&
      this.configurationService?.get('GHOSTFOLIO_NG') === true
    ) {
      throw new ServiceUnavailableException({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        message: 'Exchange rates are not ready',
        reason: 'FX_NOT_READY'
      });
    }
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
      if (initialize || !this.hasPublishedRates) {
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
        this.hasPublishedRates = true;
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
    if (currencyPairs.length === 0) {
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

  /** Historical NG rates: only original closes on or before each day. */
  private async getCausalExchangeRates({
    currencyFrom,
    currencyTo,
    startDate,
    endDate,
    transaction
  }: {
    currencyFrom: string;
    currencyTo: string;
    startDate: Date;
    endDate: Date;
    transaction?: Prisma.TransactionClient;
  }): Promise<Record<string, number>> {
    const start = resetHours(normalizeActivityAccountingDate(startDate));
    const requestedEnd = resetHours(normalizeActivityAccountingDate(endDate));
    const today = resetHours(new Date());
    const end = requestedEnd > today ? today : requestedEnd;
    const maxAgeDays = 7;
    const dayMs = 86_400_000;
    if (start > end) return {};
    const dates = eachDayOfInterval({ start, end }, { in: utc }).map((date) =>
      format(date, DATE_FORMAT, { in: utc })
    );
    const constant = (rate: number) =>
      Object.fromEntries(dates.map((date) => [date, rate]));
    if (currencyFrom === currencyTo) return constant(1);
    const fixed = (this.snapshotFxContext.getStore()?.derivedCurrencyFactors ??
      this.derivedCurrencyFactors)[`${currencyFrom}${currencyTo}`];
    if (this.isValidExchangeRate(fixed)) return constant(fixed);

    const fromDenomination = DERIVED_CURRENCIES.find(
      ({ currency }) => currency === currencyFrom
    );
    const toDenomination = DERIVED_CURRENCIES.find(
      ({ currency }) => currency === currencyTo
    );
    if (fromDenomination || toDenomination) {
      const rootRates = await this.getCausalExchangeRates({
        currencyFrom: fromDenomination?.rootCurrency ?? currencyFrom,
        currencyTo: toDenomination?.rootCurrency ?? currencyTo,
        startDate,
        endDate,
        transaction
      });
      const result: Record<string, number> = {};
      for (const [date, rootRate] of Object.entries(rootRates)) {
        const rate = new Big(rootRate)
          .div(fromDenomination?.factor ?? 1)
          .mul(toDenomination?.factor ?? 1)
          .toNumber();
        if (this.isValidExchangeRate(rate)) result[date] = rate;
      }
      return result;
    }

    const dataSource = this.dataProviderService.getDataSourceForExchangeRates();
    const prisma = transaction ?? this.prismaService;
    const exclusiveEnd = new Date(end);
    exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
    const load = async (symbol: string): Promise<Record<string, number>> => {
      const where = {
        dataSource,
        symbol,
        isCarriedForward: false,
        state: 'CLOSE' as const,
        marketPrice: { gt: 0 }
      };
      const seedRows = await prisma.marketData.findMany({
        where: {
          ...where,
          date: {
            gte: new Date(start.getTime() - maxAgeDays * dayMs),
            lt: start
          }
        },
        orderBy: { date: 'desc' }
      });
      const seed = seedRows.find((row) =>
        this.isValidExchangeRate(row.marketPrice)
      );
      const rows = await prisma.marketData.findMany({
        where: { ...where, date: { gte: start, lt: exclusiveEnd } },
        orderBy: { date: 'asc' }
      });
      const observations = new Map<string, number>();
      for (const row of rows) {
        if (this.isValidExchangeRate(row.marketPrice)) {
          observations.set(
            format(row.date, DATE_FORMAT, { in: utc }),
            row.marketPrice
          );
        }
      }
      let rate = seed?.marketPrice;
      let observedAt = seed
        ? Date.parse(format(seed.date, DATE_FORMAT, { in: utc }))
        : Number.NaN;
      const result: Record<string, number> = {};
      for (const date of dates) {
        const observation = observations.get(date);
        const timestamp = Date.parse(date);
        if (observation !== undefined) {
          rate = observation;
          observedAt = timestamp;
        }
        if (
          this.isValidExchangeRate(rate) &&
          timestamp >= observedAt &&
          timestamp - observedAt <= maxAgeDays * dayMs
        ) {
          result[date] = rate;
        }
      }
      return result;
    };
    const direct = await load(`${currencyFrom}${currencyTo}`);
    if (dates.every((date) => this.isValidExchangeRate(direct[date])))
      return direct;
    const from =
      currencyFrom === DEFAULT_CURRENCY
        ? constant(1)
        : await load(`${DEFAULT_CURRENCY}${currencyFrom}`);
    const to =
      currencyTo === DEFAULT_CURRENCY
        ? constant(1)
        : await load(`${DEFAULT_CURRENCY}${currencyTo}`);
    for (const date of dates) {
      if (this.isValidExchangeRate(direct[date])) continue;
      if (
        this.isValidExchangeRate(from[date]) &&
        this.isValidExchangeRate(to[date])
      ) {
        const rate = to[date] / from[date];
        if (this.isValidExchangeRate(rate)) direct[date] = rate;
      }
    }
    return direct;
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

    if (this.isValidExchangeRate(derivedCurrencyFactor)) {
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
        if (this.isValidExchangeRate(marketPrice)) {
          factors[format(date, DATE_FORMAT, { in: utc })] = marketPrice;
        }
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
          const dateString = format(date, DATE_FORMAT);
          const fromRate = marketPriceBaseCurrencyFromCurrency[dateString];
          const toRate = marketPriceBaseCurrencyToCurrency[dateString];

          if (
            !this.isValidExchangeRate(fromRate) ||
            !this.isValidExchangeRate(toRate)
          ) {
            throw new Error('Invalid exchange rate component');
          }

          const factor = (1 / fromRate) * toRate;

          if (!this.isValidExchangeRate(factor)) {
            throw new Error('Invalid exchange rate');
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
