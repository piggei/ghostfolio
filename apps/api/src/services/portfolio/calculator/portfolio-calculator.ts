import { getFactor } from '@ghostfolio/api/helper/portfolio.helper';
import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { PortfolioResponseFxRateUnavailableError } from '@ghostfolio/api/services/exchange-rate-data/interfaces/portfolio-response-fx-capture.interface';
import type { PortfolioResponseFxCapture } from '@ghostfolio/api/services/exchange-rate-data/interfaces/portfolio-response-fx-capture.interface';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { CurrentRateService } from '@ghostfolio/api/services/portfolio/current-rate.service';
import { projectDailyHoldings } from '@ghostfolio/api/services/portfolio/daily-holdings-projector';
import { PortfolioSnapshotComputationError } from '@ghostfolio/api/services/portfolio/errors/portfolio-snapshot-computation.error';
import { AccumulatedValues } from '@ghostfolio/api/services/portfolio/interfaces/accumulated-values.interface';
import { DateRangeInterval } from '@ghostfolio/api/services/portfolio/interfaces/date-range-interval.interface';
import { HoldingBalancesAtDate } from '@ghostfolio/api/services/portfolio/interfaces/holding-balances-at-date.interface';
import { HoldingPerformance } from '@ghostfolio/api/services/portfolio/interfaces/holding-performance.interface';
import { HoldingValuationItem } from '@ghostfolio/api/services/portfolio/interfaces/holding-valuation-item.interface';
import { HoldingValuation } from '@ghostfolio/api/services/portfolio/interfaces/holding-valuation.interface';
import { InvestedCapital } from '@ghostfolio/api/services/portfolio/interfaces/invested-capital.interface';
import { MethodIndependentHoldingPerformance } from '@ghostfolio/api/services/portfolio/interfaces/method-independent-holding-performance.interface';
import { PortfolioCalculatorActivityItem } from '@ghostfolio/api/services/portfolio/interfaces/portfolio-calculator-activity-item.interface';
import { PortfolioCalculatorActivity } from '@ghostfolio/api/services/portfolio/interfaces/portfolio-calculator-activity.interface';
import { PortfolioCalculatorHolding } from '@ghostfolio/api/services/portfolio/interfaces/portfolio-calculator-holding.interface';
import { PortfolioSnapshotCalculationContext } from '@ghostfolio/api/services/portfolio/interfaces/snapshot-calculation-context.interface';
import { PortfolioSnapshotValue } from '@ghostfolio/api/services/portfolio/interfaces/snapshot-value.interface';
import { PerformancePercentages } from '@ghostfolio/api/services/portfolio/types/performance-percentages.type';
import { PortfolioSnapshotService } from '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import {
  getAnnualizedPerformancePercent,
  getIntervalFromDateRange
} from '@ghostfolio/common/calculation-helper';
import {
  PORTFOLIO_SNAPSHOT_PROCESS_JOB_NAME,
  PORTFOLIO_SNAPSHOT_PROCESS_JOB_OPTIONS,
  PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE_PRIORITY_HIGH,
  PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE_PRIORITY_LOW
} from '@ghostfolio/common/config';
import { SubscriptionType } from '@ghostfolio/common/enums';
import {
  DATE_FORMAT,
  getAssetProfileIdentifier,
  getSum,
  parseDate,
  resetHours
} from '@ghostfolio/common/helper';
import {
  Activity,
  AssetProfileIdentifier,
  DataProviderInfo,
  Filter,
  HistoricalDataItem,
  InvestmentItem,
  ResponseError
} from '@ghostfolio/common/interfaces';
import {
  PortfolioSnapshot,
  PortfolioSnapshotHolding
} from '@ghostfolio/common/models';
import { DateRange, GroupBy } from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { utc } from '@date-fns/utc';
import { Logger } from '@nestjs/common';
import { AssetSubClass, DataSource } from '@prisma/client';
import { Big } from 'big.js';
import { plainToClass } from 'class-transformer';
import {
  addMilliseconds,
  differenceInDays,
  eachDayOfInterval,
  eachYearOfInterval,
  endOfDay,
  endOfYear,
  format,
  isAfter,
  isBefore,
  isFuture,
  isPast,
  isThisYear,
  isWithinInterval,
  min,
  startOfDay,
  startOfYear,
  subDays
} from 'date-fns';
import { groupBy, isNumber, mapValues, sortBy } from 'lodash-es';

import { normalizeActivityAccountingDate } from '../activity-accounting-date';

export abstract class PortfolioCalculator {
  protected static readonly ENABLE_LOGGING = false;

  private static readonly MAX_INITIALIZATION_ATTEMPTS = 3;

  protected readonly logger = new Logger(PortfolioCalculator.name);

  protected accountBalanceItems: HistoricalDataItem[];
  protected activities: PortfolioCalculatorActivity[];

  protected activitiesByAssetProfileIdentifier: {
    [assetProfileIdentifier: string]: PortfolioCalculatorActivity[];
  };

  private configurationService: ConfigurationService;
  private currency: string;
  private currentRateService: CurrentRateService;
  private dataProviderInfos: DataProviderInfo[];
  private endDate: Date;
  private exchangeRateDataService: ExchangeRateDataService;
  private exchangeRatesByCurrency: {
    [currencyPair: string]: { [date: string]: number };
  } = {};
  private filters: Filter[];
  private holdingBalancesByDate: HoldingBalancesAtDate[];
  private portfolioSnapshotService: PortfolioSnapshotService;
  private redisCacheService: RedisCacheService;
  private readonly responseFxCapture?: PortfolioResponseFxCapture;
  private snapshot: PortfolioSnapshot;
  private snapshotPromise: Promise<void>;
  private startDate: Date;
  private subscriptionType?: SubscriptionType;
  private usePortfolioSnapshotCache: boolean;
  private withHiddenCash: boolean;
  private userId: string;

  public constructor({
    accountBalanceItems,
    activities,
    configurationService,
    currency,
    currentRateService,
    exchangeRateDataService,
    filters,
    portfolioSnapshotService,
    redisCacheService,
    usePortfolioSnapshotCache = true,
    withHiddenCash = false,
    subscriptionType,
    userId
  }: {
    accountBalanceItems: HistoricalDataItem[];
    activities: Activity[];
    configurationService: ConfigurationService;
    currency: string;
    currentRateService: CurrentRateService;
    exchangeRateDataService: ExchangeRateDataService;
    filters: Filter[];
    portfolioSnapshotService: PortfolioSnapshotService;
    redisCacheService: RedisCacheService;
    usePortfolioSnapshotCache?: boolean;
    withHiddenCash?: boolean;
    subscriptionType?: SubscriptionType;
    userId: string;
  }) {
    this.accountBalanceItems = accountBalanceItems;
    this.configurationService = configurationService;
    this.currency = currency;
    this.currentRateService = currentRateService;
    this.exchangeRateDataService = exchangeRateDataService;
    this.responseFxCapture =
      exchangeRateDataService?.getPortfolioResponseFxCapture?.();
    if (
      this.responseFxCapture &&
      (this.responseFxCapture.userId !== userId ||
        this.responseFxCapture.userCurrency !== currency)
    ) {
      throw new PortfolioSnapshotComputationError(
        'Portfolio response FX scope mismatch'
      );
    }
    this.filters = filters;

    let dateOfFirstActivity = new Date();

    if (this.accountBalanceItems[0]) {
      dateOfFirstActivity =
        parseDate(this.accountBalanceItems[0].date) ?? dateOfFirstActivity;
    }

    this.activities = activities
      .map(
        ({
          assetProfile,
          date,
          feeInAssetProfileCurrency,
          feeInBaseCurrency,
          quantity,
          taxInAssetProfileCurrency,
          taxInBaseCurrency,
          tags = [],
          type,
          unitPriceInAssetProfileCurrency
        }) => {
          date = normalizeActivityAccountingDate(date);

          if (isBefore(date, dateOfFirstActivity)) {
            dateOfFirstActivity = date;
          }

          if (isFuture(date)) {
            // Adapt date to today if activity is in future (e.g. liability)
            // to include it in the interval
            date = endOfDay(new Date());
          }

          return {
            assetProfile,
            tags,
            type,
            date: format(date, DATE_FORMAT),
            fee: new Big(feeInAssetProfileCurrency ?? 0),
            feeInBaseCurrency: isNumber(feeInBaseCurrency)
              ? new Big(feeInBaseCurrency)
              : undefined,
            quantity: new Big(quantity),
            tax: new Big(taxInAssetProfileCurrency ?? 0),
            taxInBaseCurrency: new Big(taxInBaseCurrency ?? 0),
            unitPrice: new Big(unitPriceInAssetProfileCurrency ?? 0)
          };
        }
      )
      .sort((a, b) => {
        return a.date?.localeCompare(b.date);
      });

    this.activitiesByAssetProfileIdentifier = groupBy(
      this.activities,
      ({ assetProfile }) => {
        return getAssetProfileIdentifier(assetProfile);
      }
    );

    this.portfolioSnapshotService = portfolioSnapshotService;
    this.redisCacheService = redisCacheService;
    this.usePortfolioSnapshotCache = usePortfolioSnapshotCache;
    this.withHiddenCash = withHiddenCash;
    this.subscriptionType = subscriptionType;
    this.userId = userId;

    const { endDate, startDate } = getIntervalFromDateRange({
      dateRange: 'max',
      startDate: subDays(dateOfFirstActivity, 1)
    });

    this.endDate = endOfDay(endDate);
    this.startDate = startOfDay(startDate);

    this.computeHoldingBalancesByDate();

    this.snapshotPromise = this.usePortfolioSnapshotCache
      ? this.initialize()
      : this.computeSnapshot().then((snapshot) => {
          this.snapshot = snapshot;
        });

    // Mark the rejection as handled to prevent an unhandled promise rejection
    // in case the snapshot promise is never awaited. Consumers awaiting it
    // still receive the error.
    this.snapshotPromise.catch(() => undefined);
  }

  protected abstract calculateOverallPerformance({
    accumulatedValuesByDate,
    positions
  }: {
    accumulatedValuesByDate: { [date: string]: AccumulatedValues };
    positions: PortfolioCalculatorHolding[];
  }): PortfolioSnapshot;

  protected abstract calculatePerformancePercentages({
    accumulatedValuesByDate
  }: {
    accumulatedValuesByDate: { [date: string]: AccumulatedValues };
  }): { [date: string]: PerformancePercentages };

  protected abstract calculatePerformancePercentagesForDateRange({
    historicalDataItems
  }: {
    historicalDataItems: HistoricalDataItem[];
  }): { [date: string]: PerformancePercentages };

  @LogPerformance
  public async computeSnapshot(): Promise<PortfolioSnapshot> {
    const latestHoldingBalances = this.holdingBalancesByDate.at(-1);

    const holdingBalancesByDate = this.holdingBalancesByDate.filter(
      ({ date }) => {
        const parsedDate = parseDate(date);

        return parsedDate ? isBefore(parsedDate, this.endDate) : false;
      }
    );

    const latestHoldingBalancesInPeriod = holdingBalancesByDate.at(-1);

    if (!latestHoldingBalances || !latestHoldingBalancesInPeriod) {
      return {
        activitiesCount: 0,
        createdAt: new Date(),
        currentValueInBaseCurrency: new Big(0),
        dividendYieldPercent: new Big(0),
        dividendYieldPercentWithCurrencyEffect: new Big(0),
        errors: [],
        hasErrors: false,
        historicalData: [],
        positions: [],
        totalCashInBaseCurrency: new Big(0),
        totalFeesWithCurrencyEffect: new Big(0),
        totalInterestWithCurrencyEffect: new Big(0),
        totalInvestment: new Big(0),
        totalInvestmentWithCurrencyEffect: new Big(0),
        totalLiabilitiesWithCurrencyEffect: new Big(0)
      };
    }

    const assetProfileIdentifiersWithQuotes: AssetProfileIdentifier[] = [];
    const cashAssetProfileIdentifiers = new Set<string>();
    const currencies: { [assetProfileIdentifier: string]: string } = {};
    const dataGatheringItems: DataGatheringItem[] = [];
    let totalCashInBaseCurrency = new Big(0);
    let totalInterestWithCurrencyEffect = new Big(0);
    let totalLiabilitiesWithCurrencyEffect = new Big(0);

    for (const {
      assetSubClass,
      currency,
      dataSource,
      quantity,
      symbol
    } of latestHoldingBalancesInPeriod.holdings) {
      // Gather data for all assets except CASH
      if (assetSubClass !== 'CASH') {
        dataGatheringItems.push({
          dataSource,
          symbol
        });

        if (!quantity.eq(0)) {
          assetProfileIdentifiersWithQuotes.push({
            dataSource,
            symbol
          });
        }
      }

      currencies[getAssetProfileIdentifier({ dataSource, symbol })] = currency;
    }

    this.exchangeRatesByCurrency =
      await this.exchangeRateDataService.getExchangeRatesByCurrency({
        currencies: Array.from(new Set(Object.values(currencies))),
        endDate: this.endDate,
        startDate: this.startDate,
        targetCurrency: this.currency
      });

    const exchangeRatesByCurrency = this.exchangeRatesByCurrency;

    // Market observations are keyed by UTC accounting dates.
    // Keep the calculator's civil interval separate from the
    // half-open interval used to query persisted market data.
    const marketStartDate = resetHours(this.startDate);
    const marketEndDate = resetHours(this.endDate);

    marketEndDate.setUTCDate(marketEndDate.getUTCDate() + 1);

    const {
      dataProviderInfos,
      errors: currentRateErrors,
      values: marketSymbols
    } = await this.currentRateService.getValues({
      assetProfileIdentifiersWithQuotes,
      dataGatheringItems,
      dateQuery: {
        gte: marketStartDate,
        lt: marketEndDate
      },
      subscriptionType: this.subscriptionType
    });

    this.dataProviderInfos = dataProviderInfos;

    const marketSymbolMap: {
      [date: string]: { [assetProfileIdentifier: string]: Big };
    } = {};

    for (const marketSymbol of marketSymbols) {
      const date = format(marketSymbol.date, DATE_FORMAT, { in: utc });

      if (!marketSymbolMap[date]) {
        marketSymbolMap[date] = {};
      }

      if (marketSymbol.marketPrice) {
        marketSymbolMap[date][getAssetProfileIdentifier(marketSymbol)] =
          new Big(marketSymbol.marketPrice);
      }
    }

    const endDateString = format(this.endDate, DATE_FORMAT);

    const daysInMarket = differenceInDays(this.endDate, this.startDate);

    const chartDateMap = this.getChartDateMap({
      endDate: this.endDate,
      startDate: this.startDate,
      step: Math.round(
        daysInMarket /
          Math.min(
            daysInMarket,
            this.configurationService.get('MAX_CHART_ITEMS')
          )
      )
    });

    for (const accountBalanceItem of this.accountBalanceItems) {
      chartDateMap[accountBalanceItem.date] = true;
    }

    const chartDates = sortBy(Object.keys(chartDateMap), (chartDate) => {
      return chartDate;
    });

    // The chart dates are the same for each holding and each date range. Thus
    // calculate the number of days until the next chart date one time only.
    const parsedChartDates = chartDates.map((chartDate) => {
      return parseDate(chartDate);
    });

    const daysUntilNextChartDate = parsedChartDates
      .slice(1)
      .map((nextChartDate, index) => {
        const previousChartDate = parsedChartDates[index];

        return nextChartDate && previousChartDate
          ? differenceInDays(nextChartDate, previousChartDate)
          : 0;
      });

    const errors: ResponseError['errors'] = [];
    let hasAnyHoldingPerformanceErrors = false;

    const positions: PortfolioCalculatorHolding[] = [];

    const accumulatedValuesByDate: {
      [date: string]: AccumulatedValues;
    } = {};

    const valuesByAssetProfileIdentifier: {
      [assetProfileIdentifier: string]: {
        averageInvestmentValues: { [date: string]: Big };
        averageInvestmentValuesWithCurrencyEffect: { [date: string]: Big };
        currentValues: { [date: string]: Big };
        currentValuesWithCurrencyEffect: { [date: string]: Big };
        dividendValuesWithCurrencyEffect: { [date: string]: Big };
        investmentValuesAccumulated: { [date: string]: Big };
        investmentValuesAccumulatedWithCurrencyEffect: { [date: string]: Big };
        investmentValuesWithCurrencyEffect: { [date: string]: Big };
        netPerformanceValues: { [date: string]: Big };
        netPerformanceValuesWithCurrencyEffect: { [date: string]: Big };
        netWorthValuesWithCurrencyEffect: { [date: string]: Big };
      };
    } = {};

    for (const item of latestHoldingBalances.holdings) {
      const assetProfileIdentifier = getAssetProfileIdentifier(item);
      const exchangeRates =
        exchangeRatesByCurrency[`${item.currency}${this.currency}`];
      const terminalExchangeRate = exchangeRates?.[endDateString];

      const hasMissingExchangeRate =
        item.currency !== this.currency &&
        (typeof terminalExchangeRate !== 'number' ||
          !Number.isFinite(terminalExchangeRate) ||
          terminalExchangeRate <= 0);

      if (
        hasMissingExchangeRate &&
        this.configurationService.get('GHOSTFOLIO_NG') === true
      ) {
        const message =
          `Portfolio FX rate unavailable for ` +
          `${item.currency}${this.currency} at ${endDateString}`;

        if (this.responseFxCapture) {
          throw new PortfolioResponseFxRateUnavailableError(message);
        }

        throw new PortfolioSnapshotComputationError(message);
      }

      const marketPriceInBaseCurrency = hasMissingExchangeRate
        ? new Big(0)
        : (
            marketSymbolMap[endDateString]?.[assetProfileIdentifier] ??
            item.averagePrice
          ).mul(item.currency === this.currency ? 1 : terminalExchangeRate);

      const valueInBaseCurrency = marketPriceInBaseCurrency.mul(item.quantity);

      const isCashInBaseCurrency =
        item.assetSubClass === AssetSubClass.CASH &&
        item.currency === this.currency &&
        item.symbol === this.currency;

      const holdingPerformance = this.getHoldingPerformance({
        chartDates,
        daysUntilNextChartDate,
        marketSymbolMap,
        dataSource: item.dataSource,
        end: this.endDate,
        exchangeRates: exchangeRates ?? {},
        start: this.startDate,
        symbol: item.symbol
      });

      const {
        averageInvestment,
        averageInvestmentValues,
        averageInvestmentValuesWithCurrencyEffect,
        averageInvestmentWithCurrencyEffect,
        currentValues,
        currentValuesWithCurrencyEffect,
        dividendValuesWithCurrencyEffect,
        dividendYieldPercent,
        dividendYieldPercentWithCurrencyEffect,
        grossPerformance,
        grossPerformancePercentage,
        grossPerformancePercentageWithCurrencyEffect,
        grossPerformanceWithCurrencyEffect,
        hasErrors,
        investmentValuesAccumulated,
        investmentValuesAccumulatedWithCurrencyEffect,
        investmentValuesWithCurrencyEffect,
        netPerformance,
        netPerformancePercentage,
        netPerformancePercentageWithCurrencyEffectMap,
        netPerformanceValues,
        netPerformanceValuesWithCurrencyEffect,
        netPerformanceWithCurrencyEffectMap,
        totalDividend,
        totalDividendInBaseCurrency,
        totalInterestInBaseCurrency,
        totalInvestment,
        totalInvestmentWithCurrencyEffect,
        totalLiabilitiesInBaseCurrency
      } = hasMissingExchangeRate
        ? {
            ...this.getEmptyHoldingPerformance(),
            grossPerformancePercentage:
              holdingPerformance.grossPerformancePercentage,
            grossPerformancePercentageWithCurrencyEffect:
              holdingPerformance.grossPerformancePercentageWithCurrencyEffect,
            hasErrors: holdingPerformance.hasErrors,
            netPerformancePercentage:
              holdingPerformance.netPerformancePercentage,
            netPerformancePercentageWithCurrencyEffectMap:
              holdingPerformance.netPerformancePercentageWithCurrencyEffectMap,
            totalDividend: holdingPerformance.totalDividend
          }
        : holdingPerformance;

      hasAnyHoldingPerformanceErrors =
        hasAnyHoldingPerformanceErrors || hasErrors || hasMissingExchangeRate;

      // Cash in the base currency cannot generate a currency effect and thus
      // contributes nothing but its balance to the performance calculation. It
      // is therefore excluded from the value and the investment, while still
      // contributing to the net worth.
      valuesByAssetProfileIdentifier[assetProfileIdentifier] =
        isCashInBaseCurrency
          ? {
              averageInvestmentValues: {},
              averageInvestmentValuesWithCurrencyEffect: {},
              currentValues: {},
              currentValuesWithCurrencyEffect: {},
              dividendValuesWithCurrencyEffect: {},
              investmentValuesAccumulated: {},
              investmentValuesAccumulatedWithCurrencyEffect: {},
              investmentValuesWithCurrencyEffect: {},
              netPerformanceValues: {},
              netPerformanceValuesWithCurrencyEffect: {},
              netWorthValuesWithCurrencyEffect: currentValuesWithCurrencyEffect
            }
          : {
              averageInvestmentValues,
              averageInvestmentValuesWithCurrencyEffect,
              currentValues,
              currentValuesWithCurrencyEffect,
              dividendValuesWithCurrencyEffect,
              investmentValuesAccumulated,
              investmentValuesAccumulatedWithCurrencyEffect,
              investmentValuesWithCurrencyEffect,
              netPerformanceValues,
              netPerformanceValuesWithCurrencyEffect,
              netWorthValuesWithCurrencyEffect: currentValuesWithCurrencyEffect
            };

      const feeInBaseCurrency = hasMissingExchangeRate
        ? new Big(0)
        : item.hasMissingFeeInBaseCurrency
          ? getSum(
              (
                this.activitiesByAssetProfileIdentifier[
                  assetProfileIdentifier
                ] ?? []
              ).map((activity) => {
                return (
                  activity.feeInBaseCurrency ??
                  activity.fee.mul(exchangeRates?.[activity.date] ?? 1)
                );
              })
            )
          : item.feeInBaseCurrency;

      positions.push({
        averageInvestment,
        averageInvestmentWithCurrencyEffect,
        dividendYieldPercent,
        dividendYieldPercentWithCurrencyEffect,
        activitiesCount: item.activitiesCount,
        averagePrice: item.averagePrice,
        currency: item.currency,
        dataSource: item.dataSource,
        dateOfFirstActivity: item.dateOfFirstActivity,
        dividend: totalDividend,
        dividendInBaseCurrency: totalDividendInBaseCurrency,
        fee: item.fee,
        feeInBaseCurrency,
        tax: item.tax,
        taxInBaseCurrency: item.taxInBaseCurrency,
        grossPerformance: !hasErrors ? (grossPerformance ?? null) : null,
        grossPerformancePercentage: !hasErrors
          ? (grossPerformancePercentage ?? null)
          : null,
        grossPerformancePercentageWithCurrencyEffect: !hasErrors
          ? (grossPerformancePercentageWithCurrencyEffect ?? null)
          : null,
        grossPerformanceWithCurrencyEffect: !hasErrors
          ? (grossPerformanceWithCurrencyEffect ?? null)
          : null,
        ...(hasMissingExchangeRate ? { hasMissingExchangeRate: true } : {}),
        includeInHoldings: item.includeInHoldings,
        includeInPerformance: !isCashInBaseCurrency,
        investment: totalInvestment,
        investmentWithCurrencyEffect: totalInvestmentWithCurrencyEffect,
        marketPrice:
          marketSymbolMap[endDateString]?.[
            assetProfileIdentifier
          ]?.toNumber() ?? 1,
        marketPriceInBaseCurrency: marketPriceInBaseCurrency?.toNumber() ?? 1,
        netPerformance: !hasErrors ? (netPerformance ?? null) : null,
        netPerformancePercentage: !hasErrors
          ? (netPerformancePercentage ?? null)
          : null,
        netPerformancePercentageWithCurrencyEffectMap: !hasErrors
          ? (netPerformancePercentageWithCurrencyEffectMap ?? null)
          : null,
        netPerformanceWithCurrencyEffectMap: !hasErrors
          ? (netPerformanceWithCurrencyEffectMap ?? null)
          : null,
        quantity: item.quantity,
        symbol: item.symbol,
        tags: item.tags,
        valueInBaseCurrency
      });

      if (item.assetSubClass === AssetSubClass.CASH) {
        cashAssetProfileIdentifiers.add(assetProfileIdentifier);

        totalCashInBaseCurrency =
          totalCashInBaseCurrency.plus(valueInBaseCurrency);
      }

      totalInterestWithCurrencyEffect = totalInterestWithCurrencyEffect.plus(
        totalInterestInBaseCurrency
      );

      totalLiabilitiesWithCurrencyEffect =
        totalLiabilitiesWithCurrencyEffect.plus(totalLiabilitiesInBaseCurrency);

      if (
        (hasErrors ||
          currentRateErrors?.find(({ dataSource, symbol }) => {
            return dataSource === item.dataSource && symbol === item.symbol;
          })) &&
        item.investment.gt(0) &&
        item.skipErrors === false
      ) {
        errors.push({ dataSource: item.dataSource, symbol: item.symbol });
      }

      if (hasMissingExchangeRate) {
        const hasLiabilityActivity = Boolean(
          this.activitiesByAssetProfileIdentifier[assetProfileIdentifier]?.some(
            ({ type }) => {
              return type === 'LIABILITY';
            }
          )
        );

        if (!item.quantity.eq(0) || hasLiabilityActivity) {
          errors.push({
            currency: item.currency,
            dataSource: item.dataSource,
            reason: 'MISSING_EXCHANGE_RATE',
            symbol: item.symbol
          });
        }
      }
    }

    const assetProfileIdentifiers = Object.keys(valuesByAssetProfileIdentifier);

    for (const dateString of chartDates) {
      for (const assetProfileIdentifier of assetProfileIdentifiers) {
        const assetProfileValues =
          valuesByAssetProfileIdentifier[assetProfileIdentifier];

        const currentValue =
          assetProfileValues.currentValues?.[dateString] ?? new Big(0);

        const currentValueWithCurrencyEffect =
          assetProfileValues.currentValuesWithCurrencyEffect?.[dateString] ??
          new Big(0);

        const dividendValueWithCurrencyEffect =
          assetProfileValues.dividendValuesWithCurrencyEffect?.[dateString] ??
          new Big(0);

        const investmentValueAccumulated =
          assetProfileValues.investmentValuesAccumulated?.[dateString] ??
          new Big(0);

        const investmentValueAccumulatedWithCurrencyEffect =
          assetProfileValues.investmentValuesAccumulatedWithCurrencyEffect?.[
            dateString
          ] ?? new Big(0);

        const investmentValueWithCurrencyEffect =
          assetProfileValues.investmentValuesWithCurrencyEffect?.[dateString] ??
          new Big(0);

        const netPerformanceValue =
          assetProfileValues.netPerformanceValues?.[dateString] ?? new Big(0);

        const netPerformanceValueWithCurrencyEffect =
          assetProfileValues.netPerformanceValuesWithCurrencyEffect?.[
            dateString
          ] ?? new Big(0);

        const netWorthValueWithCurrencyEffect =
          assetProfileValues.netWorthValuesWithCurrencyEffect?.[dateString] ??
          new Big(0);

        const averageInvestmentValue =
          assetProfileValues.averageInvestmentValues?.[dateString] ??
          new Big(0);

        const averageInvestmentValueWithCurrencyEffect =
          assetProfileValues.averageInvestmentValuesWithCurrencyEffect?.[
            dateString
          ] ?? new Big(0);

        accumulatedValuesByDate[dateString] = {
          investmentValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.investmentValueWithCurrencyEffect ?? new Big(0)
          ).add(investmentValueWithCurrencyEffect),
          totalAverageInvestmentValue: (
            accumulatedValuesByDate[dateString]?.totalAverageInvestmentValue ??
            new Big(0)
          ).add(averageInvestmentValue),
          totalAverageInvestmentValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.totalAverageInvestmentValueWithCurrencyEffect ?? new Big(0)
          ).add(averageInvestmentValueWithCurrencyEffect),
          totalCashValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.totalCashValueWithCurrencyEffect ?? new Big(0)
          ).add(
            cashAssetProfileIdentifiers.has(assetProfileIdentifier)
              ? netWorthValueWithCurrencyEffect
              : new Big(0)
          ),
          totalCurrentValue: (
            accumulatedValuesByDate[dateString]?.totalCurrentValue ?? new Big(0)
          ).add(currentValue),
          totalCurrentValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.totalCurrentValueWithCurrencyEffect ?? new Big(0)
          ).add(currentValueWithCurrencyEffect),
          totalDividendValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.totalDividendValueWithCurrencyEffect ?? new Big(0)
          ).add(dividendValueWithCurrencyEffect),
          totalInvestmentValue: (
            accumulatedValuesByDate[dateString]?.totalInvestmentValue ??
            new Big(0)
          ).add(investmentValueAccumulated),
          totalInvestmentValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.totalInvestmentValueWithCurrencyEffect ?? new Big(0)
          ).add(investmentValueAccumulatedWithCurrencyEffect),
          totalNetPerformanceValue: (
            accumulatedValuesByDate[dateString]?.totalNetPerformanceValue ??
            new Big(0)
          ).add(netPerformanceValue),
          totalNetPerformanceValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.totalNetPerformanceValueWithCurrencyEffect ?? new Big(0)
          ).add(netPerformanceValueWithCurrencyEffect),
          totalNetWorthValueWithCurrencyEffect: (
            accumulatedValuesByDate[dateString]
              ?.totalNetWorthValueWithCurrencyEffect ?? new Big(0)
          ).add(netWorthValueWithCurrencyEffect)
        };
      }
    }

    const positionsIncludedInHoldings = positions
      .filter(({ includeInHoldings }) => {
        return includeInHoldings;
      })
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      .map(({ includeInHoldings, includeInPerformance, ...rest }) => {
        return rest;
      });

    const performancePercentagesByDate = this.calculatePerformancePercentages({
      accumulatedValuesByDate
    });

    const historicalData: HistoricalDataItem[] = Object.entries(
      accumulatedValuesByDate
    ).map(([date, values]) => {
      const {
        investmentValueWithCurrencyEffect,
        totalCashValueWithCurrencyEffect,
        totalCurrentValue,
        totalCurrentValueWithCurrencyEffect,
        totalDividendValueWithCurrencyEffect,
        totalInvestmentValue,
        totalInvestmentValueWithCurrencyEffect,
        totalNetPerformanceValue,
        totalNetPerformanceValueWithCurrencyEffect,
        totalNetWorthValueWithCurrencyEffect
      } = values;

      return {
        ...performancePercentagesByDate[date],
        date,
        dividendInBaseCurrency: totalDividendValueWithCurrencyEffect.toNumber(),
        investmentValueWithCurrencyEffect:
          investmentValueWithCurrencyEffect.toNumber(),
        netPerformance: totalNetPerformanceValue.toNumber(),
        netPerformanceWithCurrencyEffect:
          totalNetPerformanceValueWithCurrencyEffect.toNumber(),
        netWorth: totalNetWorthValueWithCurrencyEffect.toNumber(),
        totalCashInBaseCurrency: totalCashValueWithCurrencyEffect.toNumber(),
        totalInvestment: totalInvestmentValue.toNumber(),
        totalInvestmentValueWithCurrencyEffect:
          totalInvestmentValueWithCurrencyEffect.toNumber(),
        value: totalCurrentValue.toNumber(),
        valueWithCurrencyEffect: totalCurrentValueWithCurrencyEffect.toNumber()
      };
    });

    const overall = this.calculateOverallPerformance({
      accumulatedValuesByDate,
      positions
    });

    return {
      ...overall,
      errors,
      historicalData,
      totalCashInBaseCurrency,
      totalInterestWithCurrencyEffect,
      totalLiabilitiesWithCurrencyEffect,
      hasErrors: hasAnyHoldingPerformanceErrors || overall.hasErrors,
      positions: positionsIncludedInHoldings
    };
  }

  protected getActivitiesWithMarketPrices({
    activities,
    assetProfile,
    chartDates,
    endDateString,
    marketSymbolMap,
    startDateString,
    unitPriceAtEndDate,
    unitPriceAtStartDate
  }: {
    activities: PortfolioCalculatorActivityItem[];
    assetProfile: PortfolioCalculatorActivityItem['assetProfile'];
    chartDates: string[];
    endDateString: string;
    marketSymbolMap: {
      [date: string]: { [assetProfileIdentifier: string]: Big };
    };
    startDateString: string;
    unitPriceAtEndDate: Big;
    unitPriceAtStartDate: Big;
  }): PortfolioCalculatorActivityItem[] {
    if (activities.length <= 0) {
      return [];
    }

    const assetProfileIdentifier = getAssetProfileIdentifier(assetProfile);
    const dateStringOfFirstActivity = activities[0].date;

    // Copy the items as they are enriched below. A shallow copy is sufficient
    // because only top-level properties are written.
    const activitiesWithMarketPrices = activities.map((activity) => {
      return { ...activity };
    });

    // Add a synthetic activity at the start and the end date
    activitiesWithMarketPrices.push({
      assetProfile,
      date: startDateString,
      fee: new Big(0),
      feeInBaseCurrency: new Big(0),
      tax: new Big(0),
      taxInBaseCurrency: new Big(0),
      itemType: 'start',
      quantity: new Big(0),
      type: 'BUY',
      unitPrice: unitPriceAtStartDate
    });

    activitiesWithMarketPrices.push({
      assetProfile,
      date: endDateString,
      fee: new Big(0),
      feeInBaseCurrency: new Big(0),
      tax: new Big(0),
      taxInBaseCurrency: new Big(0),
      itemType: 'end',
      quantity: new Big(0),
      type: 'BUY',
      unitPrice: unitPriceAtEndDate
    });

    // Fall back to the unit price of the most recent BUY / SELL activity for
    // the chart dates before the first known market price of the symbol
    let lastActivityUnitPrice: Big | undefined;
    let lastMarketPrice: Big | undefined;

    const activitiesByDate: {
      [date: string]: PortfolioCalculatorActivityItem[];
    } = {};

    for (const activity of activitiesWithMarketPrices) {
      activitiesByDate[activity.date] = activitiesByDate[activity.date] ?? [];
      activitiesByDate[activity.date].push(activity);
    }

    // Carry forward the market prices of all dates, not only of the chart
    // dates, as sparse market data (e.g. MANUAL) can be between two chart dates
    const marketPriceDates = Object.keys(marketSymbolMap)
      .filter((date) => {
        return !!marketSymbolMap[date][assetProfileIdentifier];
      })
      .sort();

    let indexOfMarketPriceDate = 0;

    for (const dateString of chartDates) {
      if (dateString < startDateString) {
        continue;
      } else if (dateString > endDateString) {
        break;
      }

      while (
        indexOfMarketPriceDate < marketPriceDates.length &&
        marketPriceDates[indexOfMarketPriceDate] <= dateString
      ) {
        lastMarketPrice =
          marketSymbolMap[marketPriceDates[indexOfMarketPriceDate]][
            assetProfileIdentifier
          ];

        indexOfMarketPriceDate += 1;
      }

      const activitiesOfDate = activitiesByDate[dateString];

      if (!lastMarketPrice && activitiesOfDate?.length > 0) {
        for (const { itemType, type, unitPrice } of activitiesOfDate) {
          if (!itemType && ['BUY', 'SELL'].includes(type)) {
            lastActivityUnitPrice = unitPrice;
          }
        }
      }

      const unitPrice =
        lastMarketPrice ?? lastActivityUnitPrice ?? unitPriceAtEndDate;

      if (activitiesOfDate?.length > 0) {
        for (const activity of activitiesOfDate) {
          activity.unitPriceFromMarketData = unitPrice;
        }
      } else if (dateString >= dateStringOfFirstActivity) {
        activitiesWithMarketPrices.push({
          assetProfile,
          unitPrice,
          date: dateString,
          fee: new Big(0),
          feeInBaseCurrency: new Big(0),
          quantity: new Big(0),
          tax: new Big(0),
          taxInBaseCurrency: new Big(0),
          type: 'BUY',
          unitPriceFromMarketData: unitPrice
        });
      }
    }

    // Sort the activities so that the start and end placeholder activities
    // are at the correct position
    return sortBy(activitiesWithMarketPrices, ({ date, itemType }) => {
      let sortIndex = new Date(date);

      if (itemType === 'end') {
        sortIndex = addMilliseconds(sortIndex, 1);
      } else if (itemType === 'start') {
        sortIndex = addMilliseconds(sortIndex, -1);
      }

      return sortIndex.getTime();
    });
  }

  // Persist this with the completed snapshot, rather than reloading newer FX
  // rates when the snapshot is read from the cache.
  public getCalculationContext(): PortfolioSnapshotCalculationContext {
    return {
      currency: this.currency,
      exchangeRatesByCurrency: this.exchangeRatesByCurrency,
      version: 1
    };
  }

  public getDataProviderInfos() {
    return this.dataProviderInfos;
  }

  protected getExchangeRatesByCurrency() {
    return this.exchangeRatesByCurrency;
  }

  protected getDividendInBaseCurrencyOfHoldings(
    holdings: PortfolioSnapshotHolding[]
  ) {
    return getSum(
      holdings.map(({ dividendInBaseCurrency }) => {
        return dividendInBaseCurrency;
      })
    );
  }

  protected getEmptyHoldingPerformance(): HoldingPerformance {
    return {
      averageInvestment: new Big(0),
      averageInvestmentValues: {},
      averageInvestmentValuesWithCurrencyEffect: {},
      averageInvestmentWithCurrencyEffect: new Big(0),
      currentValues: {},
      currentValuesWithCurrencyEffect: {},
      dividendValuesWithCurrencyEffect: {},
      dividendYieldPercent: new Big(0),
      dividendYieldPercentWithCurrencyEffect: new Big(0),
      grossPerformance: new Big(0),
      grossPerformancePercentage: new Big(0),
      grossPerformancePercentageWithCurrencyEffect: new Big(0),
      grossPerformanceWithCurrencyEffect: new Big(0),
      hasErrors: false,
      investmentValuesAccumulated: {},
      investmentValuesAccumulatedWithCurrencyEffect: {},
      investmentValuesWithCurrencyEffect: {},
      netPerformance: new Big(0),
      netPerformancePercentage: new Big(0),
      netPerformancePercentageWithCurrencyEffectMap: {},
      netPerformanceValues: {},
      netPerformanceValuesWithCurrencyEffect: {},
      netPerformanceWithCurrencyEffectMap: {},
      totalDividend: new Big(0),
      totalDividendInBaseCurrency: new Big(0),
      totalInterestInBaseCurrency: new Big(0),
      totalInvestment: new Big(0),
      totalInvestmentWithCurrencyEffect: new Big(0),
      totalLiabilitiesInBaseCurrency: new Big(0)
    };
  }

  public async getFeesInBaseCurrency() {
    await this.snapshotPromise;

    return this.snapshot.totalFeesWithCurrencyEffect;
  }

  public getHoldingBalancesByDate() {
    return this.holdingBalancesByDate;
  }

  protected getBaseCurrency() {
    return this.currency;
  }

  protected resolveRequiredExchangeRate({
    currency,
    date,
    rate,
    required = true
  }: {
    currency: string | undefined;
    date: string;
    rate: number | undefined;
    required?: boolean;
  }): number {
    if (this.configurationService.get('GHOSTFOLIO_NG') !== true) {
      return rate ?? 1;
    }

    const hasKnownCurrency =
      typeof currency === 'string' && currency.trim().length > 0;

    if (hasKnownCurrency && currency === this.currency) {
      return 1;
    }

    if (
      hasKnownCurrency &&
      typeof rate === 'number' &&
      Number.isFinite(rate) &&
      rate > 0
    ) {
      return rate;
    }

    if (!required) {
      return 1;
    }

    const message = hasKnownCurrency
      ? `Portfolio FX rate unavailable for ${currency}${this.currency} at ${date}`
      : `Portfolio FX rate unavailable: source currency is unknown at ${date}`;

    if (this.responseFxCapture) {
      throw new PortfolioResponseFxRateUnavailableError(message);
    }

    throw new PortfolioSnapshotComputationError(message);
  }

  protected abstract getHoldingPerformance({
    chartDates,
    dataSource,
    daysUntilNextChartDate,
    end,
    exchangeRates,
    marketSymbolMap,
    start,
    symbol
  }: {
    chartDates: string[];
    daysUntilNextChartDate: number[];
    end: Date;
    exchangeRates: { [dateString: string]: number };
    marketSymbolMap: {
      [date: string]: { [assetProfileIdentifier: string]: Big };
    };
    start: Date;
  } & AssetProfileIdentifier): HoldingPerformance;

  /**
   * Adds the values which depend on the invested capital of the performance
   * calculation type to the holding performance: the percentages and the
   * dividend yield. The average investment fields keep their names and hold
   * the invested capital of each type.
   */
  protected getHoldingPerformanceWithInvestedCapital({
    daysInMarket,
    holdingPerformance,
    investedCapital,
    investedCapitalByDateRange,
    investedCapitalValues = {},
    investedCapitalValuesWithCurrencyEffect = {},
    investedCapitalWithCurrencyEffect
  }: {
    daysInMarket: number;
    holdingPerformance: HoldingPerformance;
    investedCapitalByDateRange: { [key: DateRange]: Big };
    investedCapitalValues?: { [date: string]: Big };
    investedCapitalValuesWithCurrencyEffect?: { [date: string]: Big };
  } & InvestedCapital): HoldingPerformance {
    const {
      grossPerformance,
      grossPerformanceWithCurrencyEffect,
      netPerformance,
      netPerformanceWithCurrencyEffectMap,
      totalDividendInBaseCurrency
    } = holdingPerformance;

    const netPerformancePercentageWithCurrencyEffectMap = mapValues(
      netPerformanceWithCurrencyEffectMap,
      (netPerformanceOfDateRange, dateRange) => {
        const investedCapitalOfDateRange =
          investedCapitalByDateRange[dateRange] ?? new Big(0);

        return investedCapitalOfDateRange.gt(0)
          ? netPerformanceOfDateRange.div(investedCapitalOfDateRange)
          : new Big(0);
      }
    );

    return {
      ...holdingPerformance,
      netPerformancePercentageWithCurrencyEffectMap,
      averageInvestment: investedCapital,
      averageInvestmentValues: investedCapitalValues,
      averageInvestmentValuesWithCurrencyEffect:
        investedCapitalValuesWithCurrencyEffect,
      averageInvestmentWithCurrencyEffect: investedCapitalWithCurrencyEffect,
      dividendYieldPercent: this.getDividendYieldPercent({
        daysInMarket,
        investedCapital,
        dividendInBaseCurrency: totalDividendInBaseCurrency
      }),
      dividendYieldPercentWithCurrencyEffect: this.getDividendYieldPercent({
        daysInMarket,
        dividendInBaseCurrency: totalDividendInBaseCurrency,
        investedCapital: investedCapitalWithCurrencyEffect
      }),
      grossPerformancePercentage: investedCapital.gt(0)
        ? grossPerformance.div(investedCapital)
        : new Big(0),
      grossPerformancePercentageWithCurrencyEffect:
        investedCapitalWithCurrencyEffect.gt(0)
          ? grossPerformanceWithCurrencyEffect.div(
              investedCapitalWithCurrencyEffect
            )
          : new Big(0),
      netPerformancePercentage: investedCapital.gt(0)
        ? netPerformance.div(investedCapital)
        : new Big(0)
    };
  }

  protected getHoldingValuation({
    activities,
    currency,
    exchangeRates,
    unitPriceAtStartDate
  }: {
    activities: PortfolioCalculatorActivityItem[];
    currency?: string;
    exchangeRates: { [dateString: string]: number };
    unitPriceAtStartDate: Big | undefined;
  }): HoldingValuation {
    const currentExchangeRateDate = format(new Date(), DATE_FORMAT);
    const currentExchangeRate = exchangeRates[currentExchangeRateDate];
    const holdingCurrency = currency ?? activities[0]?.assetProfile?.currency;
    const currentValues: { [date: string]: Big } = {};
    const currentValuesWithCurrencyEffect: { [date: string]: Big } = {};
    const dividendValuesWithCurrencyEffect: { [date: string]: Big } = {};
    let dividends = new Big(0);
    let dividendsAtStartDateWithCurrencyEffect = new Big(0);
    let dividendsWithCurrencyEffect = new Big(0);
    let fees = new Big(0);
    let feesAtStartDate = new Big(0);
    let feesAtStartDateWithCurrencyEffect = new Big(0);
    let feesWithCurrencyEffect = new Big(0);
    let taxes = new Big(0);
    let taxesAtStartDate = new Big(0);
    let taxesAtStartDateWithCurrencyEffect = new Big(0);
    let taxesWithCurrencyEffect = new Big(0);
    let grossPerformance = new Big(0);
    let grossPerformanceWithCurrencyEffect = new Big(0);
    let grossPerformanceAtStartDate = new Big(0);
    let grossPerformanceAtStartDateWithCurrencyEffect = new Big(0);
    let grossPerformanceFromSells = new Big(0);
    let grossPerformanceFromSellsWithCurrencyEffect = new Big(0);
    let initialValue: Big | undefined;
    const investmentValuesAccumulated: { [date: string]: Big } = {};

    const investmentValuesAccumulatedWithCurrencyEffect: {
      [date: string]: Big;
    } = {};

    const investmentValuesWithCurrencyEffect: { [date: string]: Big } = {};
    const items: HoldingValuationItem[] = [];
    let lastAveragePrice = new Big(0);
    let lastAveragePriceWithCurrencyEffect = new Big(0);
    const netPerformanceValues: { [date: string]: Big } = {};
    const netPerformanceValuesWithCurrencyEffect: { [date: string]: Big } = {};
    let totalInvestment = new Big(0);
    let totalInvestmentWithCurrencyEffect = new Big(0);
    let totalQuantity = new Big(0);

    const indexOfStartActivity = activities.findIndex(({ itemType }) => {
      return itemType === 'start';
    });

    const indexOfEndActivity = activities.findIndex(({ itemType }) => {
      return itemType === 'end';
    });

    for (let i = 0; i < activities.length; i += 1) {
      const activity = activities[i];

      if (PortfolioCalculator.ENABLE_LOGGING) {
        console.log();
        console.log();
        console.log(
          i + 1,
          activity.date,
          activity.type,
          activity.itemType ? `(${activity.itemType})` : ''
        );
      }

      const requiresExchangeRate =
        !totalQuantity.eq(0) ||
        (['BUY', 'SELL', 'DIVIDEND'].includes(activity.type) &&
          !activity.quantity.eq(0)) ||
        Boolean(activity.fee && !activity.fee.eq(0)) ||
        Boolean(activity.tax && !activity.tax.eq(0));

      const exchangeRateAtActivityDate = this.resolveRequiredExchangeRate({
        currency: holdingCurrency,
        date: activity.date,
        rate: exchangeRates[activity.date],
        required: requiresExchangeRate
      });

      const referenceExchangeRate = this.resolveRequiredExchangeRate({
        currency: holdingCurrency,
        date: currentExchangeRateDate,
        rate: currentExchangeRate,
        required: requiresExchangeRate
      });

      if (activity.itemType === 'start') {
        // Take the unit price of the activity as the market price if there are no
        // activities of this symbol before the start date
        const startUnitPrice =
          indexOfStartActivity === 0
            ? activities[i + 1]?.unitPrice
            : unitPriceAtStartDate;

        if (startUnitPrice) {
          activity.unitPrice = startUnitPrice;
        }
      }

      if (activity.fee) {
        activity.feeInBaseCurrency = activity.fee.mul(referenceExchangeRate);
        activity.feeInBaseCurrencyWithCurrencyEffect = activity.fee.mul(
          exchangeRateAtActivityDate
        );
      }

      if (activity.tax) {
        activity.taxInBaseCurrency = activity.tax.mul(referenceExchangeRate);
        activity.taxInBaseCurrencyWithCurrencyEffect = activity.tax.mul(
          exchangeRateAtActivityDate
        );
      }

      const unitPrice = ['BUY', 'SELL'].includes(activity.type)
        ? activity.unitPrice
        : activity.unitPriceFromMarketData;

      if (unitPrice) {
        activity.unitPriceInBaseCurrency = unitPrice.mul(referenceExchangeRate);

        activity.unitPriceInBaseCurrencyWithCurrencyEffect = unitPrice.mul(
          exchangeRateAtActivityDate
        );
      }

      const marketPriceInBaseCurrency =
        activity.unitPriceFromMarketData?.mul(referenceExchangeRate) ??
        new Big(0);
      const marketPriceInBaseCurrencyWithCurrencyEffect =
        activity.unitPriceFromMarketData?.mul(exchangeRateAtActivityDate) ??
        new Big(0);

      const valueOfInvestmentBeforeTransaction = totalQuantity.mul(
        marketPriceInBaseCurrency
      );

      const valueOfInvestmentBeforeTransactionWithCurrencyEffect =
        totalQuantity.mul(marketPriceInBaseCurrencyWithCurrencyEffect);

      let transactionInvestment = new Big(0);
      let transactionInvestmentWithCurrencyEffect = new Big(0);

      if (activity.type === 'BUY') {
        transactionInvestment = activity.quantity
          .mul(activity.unitPriceInBaseCurrency ?? 0)
          .mul(getFactor(activity.type));

        transactionInvestmentWithCurrencyEffect = activity.quantity
          .mul(activity.unitPriceInBaseCurrencyWithCurrencyEffect ?? 0)
          .mul(getFactor(activity.type));
      } else if (activity.type === 'SELL') {
        if (totalQuantity.gt(0)) {
          const remainingQuantity = totalQuantity.minus(activity.quantity);

          transactionInvestment = totalInvestment
            .mul(remainingQuantity)
            .div(totalQuantity)
            .minus(totalInvestment);

          transactionInvestmentWithCurrencyEffect =
            totalInvestmentWithCurrencyEffect
              .mul(remainingQuantity)
              .div(totalQuantity)
              .minus(totalInvestmentWithCurrencyEffect);
        }
      }

      if (PortfolioCalculator.ENABLE_LOGGING) {
        console.log('activity.quantity', activity.quantity.toNumber());
        console.log('transactionInvestment', transactionInvestment.toNumber());

        console.log(
          'transactionInvestmentWithCurrencyEffect',
          transactionInvestmentWithCurrencyEffect.toNumber()
        );
      }

      const totalInvestmentBeforeTransaction = totalInvestment;

      const totalInvestmentBeforeTransactionWithCurrencyEffect =
        totalInvestmentWithCurrencyEffect;

      totalInvestment = totalInvestment.plus(transactionInvestment);

      totalInvestmentWithCurrencyEffect =
        totalInvestmentWithCurrencyEffect.plus(
          transactionInvestmentWithCurrencyEffect
        );

      if (i >= indexOfStartActivity && !initialValue) {
        if (
          i === indexOfStartActivity &&
          !valueOfInvestmentBeforeTransaction.eq(0)
        ) {
          initialValue = valueOfInvestmentBeforeTransaction;
        } else if (transactionInvestment.gt(0)) {
          initialValue = transactionInvestment;
        }
      }

      fees = fees.plus(activity.feeInBaseCurrency ?? 0);

      feesWithCurrencyEffect = feesWithCurrencyEffect.plus(
        activity.feeInBaseCurrencyWithCurrencyEffect ?? 0
      );

      taxes = taxes.plus(activity.taxInBaseCurrency ?? 0);

      taxesWithCurrencyEffect = taxesWithCurrencyEffect.plus(
        activity.taxInBaseCurrencyWithCurrencyEffect ?? 0
      );

      totalQuantity = totalQuantity.plus(
        activity.quantity.mul(getFactor(activity.type))
      );

      const valueOfInvestment = totalQuantity.mul(marketPriceInBaseCurrency);

      const valueOfInvestmentWithCurrencyEffect = totalQuantity.mul(
        marketPriceInBaseCurrencyWithCurrencyEffect
      );

      const grossPerformanceFromSell =
        activity.type === 'SELL'
          ? (activity.unitPriceInBaseCurrency ?? new Big(0))
              .minus(lastAveragePrice)
              .mul(activity.quantity)
          : new Big(0);

      const grossPerformanceFromSellWithCurrencyEffect =
        activity.type === 'SELL'
          ? (activity.unitPriceInBaseCurrencyWithCurrencyEffect ?? new Big(0))
              .minus(lastAveragePriceWithCurrencyEffect)
              .mul(activity.quantity)
          : new Big(0);

      grossPerformanceFromSells = grossPerformanceFromSells.plus(
        grossPerformanceFromSell
      );

      grossPerformanceFromSellsWithCurrencyEffect =
        grossPerformanceFromSellsWithCurrencyEffect.plus(
          grossPerformanceFromSellWithCurrencyEffect
        );

      // Use the cost basis of the currently held quantity for the next sale.
      lastAveragePrice = totalQuantity.eq(0)
        ? new Big(0)
        : totalInvestment.div(totalQuantity);

      lastAveragePriceWithCurrencyEffect = totalQuantity.eq(0)
        ? new Big(0)
        : totalInvestmentWithCurrencyEffect.div(totalQuantity);

      if (PortfolioCalculator.ENABLE_LOGGING) {
        console.log(
          'grossPerformanceFromSells',
          grossPerformanceFromSells.toNumber()
        );
        console.log(
          'grossPerformanceFromSellWithCurrencyEffect',
          grossPerformanceFromSellWithCurrencyEffect.toNumber()
        );
      }

      if (activity.type === 'DIVIDEND') {
        const dividend = activity.quantity.mul(activity.unitPrice);

        dividends = dividends.plus(dividend.mul(referenceExchangeRate));

        dividendsWithCurrencyEffect = dividendsWithCurrencyEffect.plus(
          dividend.mul(exchangeRateAtActivityDate)
        );
      }

      const newGrossPerformance = valueOfInvestment
        .minus(totalInvestment)
        .plus(grossPerformanceFromSells)
        .plus(dividends);

      const newGrossPerformanceWithCurrencyEffect =
        valueOfInvestmentWithCurrencyEffect
          .minus(totalInvestmentWithCurrencyEffect)
          .plus(grossPerformanceFromSellsWithCurrencyEffect)
          .plus(dividendsWithCurrencyEffect);

      grossPerformance = newGrossPerformance;

      grossPerformanceWithCurrencyEffect =
        newGrossPerformanceWithCurrencyEffect;

      if (activity.itemType === 'start') {
        dividendsAtStartDateWithCurrencyEffect = dividendsWithCurrencyEffect;
        feesAtStartDate = fees;
        feesAtStartDateWithCurrencyEffect = feesWithCurrencyEffect;
        taxesAtStartDate = taxes;
        taxesAtStartDateWithCurrencyEffect = taxesWithCurrencyEffect;
        grossPerformanceAtStartDate = grossPerformance;

        grossPerformanceAtStartDateWithCurrencyEffect =
          grossPerformanceWithCurrencyEffect;
      }

      if (i > indexOfStartActivity) {
        currentValues[activity.date] = valueOfInvestment;

        currentValuesWithCurrencyEffect[activity.date] =
          valueOfInvestmentWithCurrencyEffect;

        dividendValuesWithCurrencyEffect[activity.date] =
          dividendsWithCurrencyEffect.minus(
            dividendsAtStartDateWithCurrencyEffect
          );

        netPerformanceValues[activity.date] = grossPerformance
          .minus(grossPerformanceAtStartDate)
          .minus(fees.minus(feesAtStartDate))
          .minus(taxes.minus(taxesAtStartDate));

        netPerformanceValuesWithCurrencyEffect[activity.date] =
          grossPerformanceWithCurrencyEffect
            .minus(grossPerformanceAtStartDateWithCurrencyEffect)
            .minus(
              feesWithCurrencyEffect.minus(feesAtStartDateWithCurrencyEffect)
            )
            .minus(
              taxesWithCurrencyEffect.minus(taxesAtStartDateWithCurrencyEffect)
            );

        investmentValuesAccumulated[activity.date] = totalInvestment;

        investmentValuesAccumulatedWithCurrencyEffect[activity.date] =
          totalInvestmentWithCurrencyEffect;

        investmentValuesWithCurrencyEffect[activity.date] = (
          investmentValuesWithCurrencyEffect[activity.date] ?? new Big(0)
        ).add(transactionInvestmentWithCurrencyEffect);
      }

      if (PortfolioCalculator.ENABLE_LOGGING) {
        console.log('totalInvestment', totalInvestment.toNumber());

        console.log(
          'totalInvestmentWithCurrencyEffect',
          totalInvestmentWithCurrencyEffect.toNumber()
        );

        console.log(
          'totalGrossPerformance',
          grossPerformance.minus(grossPerformanceAtStartDate).toNumber()
        );

        console.log(
          'totalGrossPerformanceWithCurrencyEffect',
          grossPerformanceWithCurrencyEffect
            .minus(grossPerformanceAtStartDateWithCurrencyEffect)
            .toNumber()
        );
      }

      items.push({
        fees,
        feesWithCurrencyEffect,
        grossPerformance,
        taxes,
        taxesWithCurrencyEffect,
        grossPerformanceWithCurrencyEffect,
        transactionInvestment,
        transactionInvestmentWithCurrencyEffect,
        date: activity.date,
        investment: totalInvestment,
        investmentBeforeTransaction: totalInvestmentBeforeTransaction,
        investmentBeforeTransactionWithCurrencyEffect:
          totalInvestmentBeforeTransactionWithCurrencyEffect,
        investmentWithCurrencyEffect: totalInvestmentWithCurrencyEffect,
        itemType: activity.itemType,
        quantity: totalQuantity,
        type: activity.type,
        value: valueOfInvestment,
        valueBeforeTransaction: valueOfInvestmentBeforeTransaction,
        valueBeforeTransactionWithCurrencyEffect:
          valueOfInvestmentBeforeTransactionWithCurrencyEffect,
        valueWithCurrencyEffect: valueOfInvestmentWithCurrencyEffect
      });

      if (i === indexOfEndActivity) {
        break;
      }
    }

    return {
      currentValues,
      currentValuesWithCurrencyEffect,
      dividendValuesWithCurrencyEffect,
      initialValue,
      investmentValuesAccumulated,
      investmentValuesAccumulatedWithCurrencyEffect,
      investmentValuesWithCurrencyEffect,
      items,
      netPerformanceValues,
      netPerformanceValuesWithCurrencyEffect
    };
  }

  public async getInterestInBaseCurrency() {
    await this.snapshotPromise;

    return this.snapshot.totalInterestWithCurrencyEffect;
  }

  public getInvestments(): { date: string; investment: Big }[] {
    if (this.holdingBalancesByDate.length === 0) {
      return [];
    }

    return this.holdingBalancesByDate.map(({ date, holdings }) => {
      return {
        date,
        investment: holdings.reduce(
          (investment, { investment: investmentOfHolding }) =>
            investment.plus(investmentOfHolding),
          new Big(0)
        )
      };
    });
  }

  public getInvestmentsByGroup({
    data,
    groupBy
  }: {
    data: HistoricalDataItem[];
    groupBy: GroupBy;
  }): InvestmentItem[] {
    const groupedData: { [dateGroup: string]: Big } = {};

    for (const { date, investmentValueWithCurrencyEffect } of data) {
      const dateGroup =
        groupBy === 'month' ? date.substring(0, 7) : date.substring(0, 4);
      groupedData[dateGroup] = (groupedData[dateGroup] ?? new Big(0)).plus(
        investmentValueWithCurrencyEffect ?? 0
      );
    }

    return Object.keys(groupedData).map((dateGroup) => ({
      date: groupBy === 'month' ? `${dateGroup}-01` : `${dateGroup}-01-01`,
      investment: groupedData[dateGroup].toNumber()
    }));
  }

  public async getLiabilitiesInBaseCurrency() {
    await this.snapshotPromise;

    return this.snapshot.totalLiabilitiesWithCurrencyEffect;
  }

  /**
   * Returns the performance of a holding without the values which depend on
   * the performance calculation type: the average investment, the percentages
   * and the dividend yield. The valuation is missing if the holding has no
   * activities or no market price.
   */
  protected getMethodIndependentHoldingPerformance({
    chartDates,
    dataSource,
    end,
    exchangeRates,
    marketSymbolMap,
    start,
    symbol
  }: {
    chartDates: string[];
    end: Date;
    exchangeRates: { [dateString: string]: number };
    marketSymbolMap: {
      [date: string]: { [assetProfileIdentifier: string]: Big };
    };
    start: Date;
  } & AssetProfileIdentifier): MethodIndependentHoldingPerformance {
    const assetProfileIdentifier = getAssetProfileIdentifier({
      dataSource,
      symbol
    });

    let activities: PortfolioCalculatorActivityItem[] =
      this.activitiesByAssetProfileIdentifier[assetProfileIdentifier] ?? [];

    const isCash = activities[0]?.assetProfile?.assetSubClass === 'CASH';

    if (activities.length <= 0) {
      return { holdingPerformance: this.getEmptyHoldingPerformance() };
    }

    // The dividends, the interest and the liabilities are derived from the
    // activities only. Accumulate them upfront so that they survive the bail
    // out for symbols without a market price below.
    const {
      totalDividend,
      totalDividendInBaseCurrency,
      totalInterestInBaseCurrency,
      totalLiabilitiesInBaseCurrency
    } = this.getTotalsFromActivities({ activities, exchangeRates });

    const dateOfFirstActivity = parseDate(activities[0].date);

    const endDateString = format(end, DATE_FORMAT);
    const startDateString = format(start, DATE_FORMAT);

    const unitPriceAtStartDate =
      marketSymbolMap[startDateString]?.[assetProfileIdentifier];

    const unitPriceAtEndDate = this.getUnitPriceAtEndDate({
      activities,
      dataSource,
      isCash,
      marketPriceAtEndDate:
        marketSymbolMap[endDateString]?.[assetProfileIdentifier]
    });

    if (
      !unitPriceAtEndDate ||
      (!unitPriceAtStartDate &&
        dateOfFirstActivity &&
        isBefore(dateOfFirstActivity, start))
    ) {
      // A missing market price can only affect the quantity which is held. The
      // dividends, the interest and the liabilities do not hold any quantity
      // and are therefore not in error.
      const hasActivitiesWithQuantity = activities.some(({ type }) => {
        return ['BUY', 'SELL'].includes(type);
      });

      return {
        holdingPerformance: {
          ...this.getEmptyHoldingPerformance(),
          totalDividend,
          totalDividendInBaseCurrency,
          totalInterestInBaseCurrency,
          totalLiabilitiesInBaseCurrency,
          hasErrors: hasActivitiesWithQuantity
        }
      };
    }

    const holdingCurrency = activities[0].assetProfile.currency;

    activities = this.getActivitiesWithMarketPrices({
      activities,
      chartDates,
      endDateString,
      marketSymbolMap,
      startDateString,
      unitPriceAtEndDate,
      unitPriceAtStartDate,
      assetProfile: {
        dataSource,
        symbol,
        assetSubClass: isCash ? 'CASH' : undefined
      }
    });

    const holdingValuation = this.getHoldingValuation({
      activities,
      currency: holdingCurrency,
      exchangeRates,
      unitPriceAtStartDate
    });

    const {
      currentValues,
      currentValuesWithCurrencyEffect,
      dividendValuesWithCurrencyEffect,
      initialValue,
      investmentValuesAccumulated,
      investmentValuesAccumulatedWithCurrencyEffect,
      investmentValuesWithCurrencyEffect,
      items,
      netPerformanceValues,
      netPerformanceValuesWithCurrencyEffect
    } = holdingValuation;

    const indexOfStartActivity = items.findIndex(({ itemType }) => {
      return itemType === 'start';
    });

    const indexOfEndActivity = items.findIndex(({ itemType }) => {
      return itemType === 'end';
    });

    const {
      fees: feesAtStartDate,
      grossPerformance: grossPerformanceAtStartDate,
      grossPerformanceWithCurrencyEffect:
        grossPerformanceAtStartDateWithCurrencyEffect,
      taxes: taxesAtStartDate
    } = items[indexOfStartActivity];

    const {
      fees,
      grossPerformance,
      grossPerformanceWithCurrencyEffect,
      investment: totalInvestment,
      investmentWithCurrencyEffect: totalInvestmentWithCurrencyEffect,
      quantity: totalQuantity,
      taxes
    } = items[indexOfEndActivity];

    const totalGrossPerformance = grossPerformance.minus(
      grossPerformanceAtStartDate
    );

    const totalGrossPerformanceWithCurrencyEffect =
      grossPerformanceWithCurrencyEffect.minus(
        grossPerformanceAtStartDateWithCurrencyEffect
      );

    const totalNetPerformance = totalGrossPerformance
      .minus(fees.minus(feesAtStartDate))
      .minus(taxes.minus(taxesAtStartDate));

    const dateRanges = (
      [
        '1d',
        '1y',
        '5y',
        'max',
        'mtd',
        'wtd',
        'ytd',
        ...eachYearOfInterval({ end, start })
          .filter((date) => {
            return !isThisYear(date);
          })
          .map((date) => {
            return format(date, 'yyyy');
          })
      ] as DateRange[]
    ).map((dateRange): DateRangeInterval => {
      const dateInterval = getIntervalFromDateRange({ dateRange });
      let startDateOfDateRange = dateInterval.startDate;

      if (isBefore(startDateOfDateRange, start)) {
        startDateOfDateRange = start;
      }

      return {
        dateRange,
        endDateString: format(dateInterval.endDate, DATE_FORMAT),
        startDateString: format(startDateOfDateRange, DATE_FORMAT)
      };
    });

    const netPerformanceWithCurrencyEffectMap: {
      [key: DateRange]: Big;
    } = {};

    for (const {
      dateRange,
      endDateString: rangeEndDateString,
      startDateString: rangeStartDateString
    } of dateRanges) {
      netPerformanceWithCurrencyEffectMap[dateRange] =
        netPerformanceValuesWithCurrencyEffect[rangeEndDateString]?.minus(
          // If the date range is 'max', take 0 as a start value. Otherwise,
          // the value of the end of the day of the start date is taken which
          // differs from the buying price.
          dateRange === 'max'
            ? new Big(0)
            : (netPerformanceValuesWithCurrencyEffect[rangeStartDateString] ??
                new Big(0))
        ) ?? new Big(0);
    }

    return {
      holdingPerformance: {
        ...this.getEmptyHoldingPerformance(),
        currentValues,
        currentValuesWithCurrencyEffect,
        dividendValuesWithCurrencyEffect,
        investmentValuesAccumulated,
        investmentValuesAccumulatedWithCurrencyEffect,
        investmentValuesWithCurrencyEffect,
        netPerformanceValues,
        netPerformanceValuesWithCurrencyEffect,
        netPerformanceWithCurrencyEffectMap,
        totalDividend,
        totalDividendInBaseCurrency,
        totalInterestInBaseCurrency,
        totalInvestment,
        totalInvestmentWithCurrencyEffect,
        totalLiabilitiesInBaseCurrency,
        grossPerformance: totalGrossPerformance,
        grossPerformanceWithCurrencyEffect:
          totalGrossPerformanceWithCurrencyEffect,
        hasErrors:
          totalQuantity.gt(0) && (!initialValue || !unitPriceAtEndDate),
        netPerformance: totalNetPerformance
      },
      valuation: {
        ...holdingValuation,
        activities,
        dateRanges,
        indexOfEndActivity,
        indexOfStartActivity,
        unitPriceAtEndDate,
        daysInMarket: dateOfFirstActivity
          ? differenceInDays(new Date(), dateOfFirstActivity)
          : 0
      }
    };
  }

  /**
   * Returns the overall performance of the holdings. The invested capital of
   * the performance calculation type is the denominator of the dividend yield.
   */
  protected getOverallPerformance({
    investedCapital,
    investedCapitalWithCurrencyEffect,
    positions
  }: {
    positions: PortfolioCalculatorHolding[];
  } & InvestedCapital): PortfolioSnapshot {
    let currentValueInBaseCurrency = new Big(0);
    let hasErrors = false;
    let totalFeesWithCurrencyEffect = new Big(0);
    let totalInvestment = new Big(0);
    let totalInvestmentWithCurrencyEffect = new Big(0);

    for (const {
      feeInBaseCurrency,
      grossPerformance,
      includeInPerformance,
      investment,
      investmentWithCurrencyEffect,
      quantity,
      valueInBaseCurrency
    } of positions) {
      currentValueInBaseCurrency =
        currentValueInBaseCurrency.plus(valueInBaseCurrency);

      if (!includeInPerformance) {
        continue;
      }

      totalFeesWithCurrencyEffect =
        totalFeesWithCurrencyEffect.plus(feeInBaseCurrency);

      totalInvestment = totalInvestment.plus(investment);

      totalInvestmentWithCurrencyEffect =
        totalInvestmentWithCurrencyEffect.plus(investmentWithCurrencyEffect);

      if (!grossPerformance && !quantity.eq(0)) {
        hasErrors = true;
      }
    }

    const dateOfFirstActivity = this.getStartDate();

    const daysInMarket = dateOfFirstActivity
      ? differenceInDays(new Date(), dateOfFirstActivity)
      : 0;

    const totalDividendInBaseCurrency =
      this.getDividendInBaseCurrencyOfHoldings(positions);

    // A holding without a market price, and a holding which is excluded from
    // the performance, gives a dividend but no invested capital. Such a
    // holding makes the dividend yield too high. Therefore the dividend yield
    // stays 0 in this case.
    const hasDividendWithoutInvestedCapital = positions.some(
      ({ averageInvestment, dividendInBaseCurrency, includeInPerformance }) => {
        return (
          !dividendInBaseCurrency.eq(0) &&
          (!includeInPerformance || averageInvestment.eq(0))
        );
      }
    );

    return {
      currentValueInBaseCurrency,
      hasErrors,
      positions,
      totalFeesWithCurrencyEffect,
      totalInvestment,
      totalInvestmentWithCurrencyEffect,
      activitiesCount: this.activities.filter(({ type }) => {
        return ['BUY', 'SELL'].includes(type);
      }).length,
      createdAt: new Date(),
      dividendYieldPercent: this.getDividendYieldPercent({
        daysInMarket,
        dividendInBaseCurrency: totalDividendInBaseCurrency,
        investedCapital: hasDividendWithoutInvestedCapital
          ? new Big(0)
          : investedCapital
      }),
      dividendYieldPercentWithCurrencyEffect: this.getDividendYieldPercent({
        daysInMarket,
        dividendInBaseCurrency: totalDividendInBaseCurrency,
        investedCapital: hasDividendWithoutInvestedCapital
          ? new Big(0)
          : investedCapitalWithCurrencyEffect
      }),
      errors: [],
      historicalData: [],
      totalCashInBaseCurrency: new Big(0),
      totalInterestWithCurrencyEffect: new Big(0),
      totalLiabilitiesWithCurrencyEffect: new Big(0)
    };
  }

  public async getPerformance({ end, start }: { end: Date; start: Date }) {
    await this.snapshotPromise;

    const { historicalData } = this.snapshot;

    const historicalDataItemsOfDateRange: HistoricalDataItem[] = [];

    let dividendInBaseCurrencyAtStartDate = 0;
    let netPerformanceAtStartDate = 0;
    let netPerformanceWithCurrencyEffectAtStartDate = 0;

    const endDate = resetHours(end);
    const startDate = resetHours(start);

    for (const historicalDataItem of historicalData) {
      const parsedDate = parseDate(historicalDataItem.date);

      if (!parsedDate) {
        continue;
      }

      const date = resetHours(parsedDate);

      if (!isBefore(date, startDate) && !isAfter(date, endDate)) {
        const dividendInBaseCurrency =
          historicalDataItem.dividendInBaseCurrency ?? 0;
        const netPerformance = historicalDataItem.netPerformance ?? 0;
        const netPerformanceWithCurrencyEffect =
          historicalDataItem.netPerformanceWithCurrencyEffect ?? 0;

        // Take the values at the start date from the first day of the date
        // range
        if (historicalDataItemsOfDateRange.length === 0) {
          dividendInBaseCurrencyAtStartDate = dividendInBaseCurrency;

          netPerformanceAtStartDate = netPerformance;

          netPerformanceWithCurrencyEffectAtStartDate =
            netPerformanceWithCurrencyEffect;
        }

        historicalDataItemsOfDateRange.push({
          ...historicalDataItem,
          dividendInBaseCurrency:
            dividendInBaseCurrency - dividendInBaseCurrencyAtStartDate,
          netPerformance: netPerformance - netPerformanceAtStartDate,
          netPerformanceWithCurrencyEffect:
            netPerformanceWithCurrencyEffect -
            netPerformanceWithCurrencyEffectAtStartDate
        });
      }
    }

    const performancePercentagesByDate =
      this.calculatePerformancePercentagesForDateRange({
        historicalDataItems: historicalDataItemsOfDateRange
      });

    const chart = historicalDataItemsOfDateRange.map((historicalDataItem) => {
      return {
        ...historicalDataItem,
        ...performancePercentagesByDate[historicalDataItem.date]
      };
    });

    return { chart };
  }

  protected abstract getPerformanceCalculationType(): PerformanceCalculationType;

  /**
   * Returns the performance percentages of a date of the snapshot chart with
   * the invested capital of the performance calculation type
   */
  protected getPerformancePercentagesOfAccumulatedValues({
    accumulatedValues: {
      totalDividendValueWithCurrencyEffect,
      totalNetPerformanceValue,
      totalNetPerformanceValueWithCurrencyEffect
    },
    investedCapital,
    investedCapitalWithCurrencyEffect
  }: {
    accumulatedValues: AccumulatedValues;
  } & InvestedCapital): PerformancePercentages {
    return {
      dividendInPercentageWithCurrencyEffect:
        investedCapitalWithCurrencyEffect.eq(0)
          ? 0
          : totalDividendValueWithCurrencyEffect
              .div(investedCapitalWithCurrencyEffect)
              .toNumber(),
      netPerformanceInPercentage: investedCapital.eq(0)
        ? 0
        : totalNetPerformanceValue.div(investedCapital).toNumber(),
      netPerformanceInPercentageWithCurrencyEffect:
        investedCapitalWithCurrencyEffect.eq(0)
          ? 0
          : totalNetPerformanceValueWithCurrencyEffect
              .div(investedCapitalWithCurrencyEffect)
              .toNumber()
    };
  }

  /**
   * Returns the performance percentages of an item of a date range with the
   * invested capital of the performance calculation type
   */
  protected getPerformancePercentagesOfHistoricalDataItem({
    historicalDataItem: {
      dividendInBaseCurrency = 0,
      netPerformance = 0,
      netPerformanceWithCurrencyEffect = 0
    },
    investedCapital,
    investedCapitalWithCurrencyEffect
  }: {
    historicalDataItem: HistoricalDataItem;
    investedCapital: number;
    investedCapitalWithCurrencyEffect: number;
  }): PerformancePercentages {
    return {
      dividendInPercentageWithCurrencyEffect:
        investedCapitalWithCurrencyEffect > 0
          ? dividendInBaseCurrency / investedCapitalWithCurrencyEffect
          : 0,
      netPerformanceInPercentage:
        investedCapital > 0 ? netPerformance / investedCapital : 0,
      netPerformanceInPercentageWithCurrencyEffect:
        investedCapitalWithCurrencyEffect > 0
          ? netPerformanceWithCurrencyEffect / investedCapitalWithCurrencyEffect
          : 0
    };
  }

  public async getSnapshot() {
    await this.snapshotPromise;

    return this.snapshot;
  }

  protected getCurrentSnapshot() {
    return this.snapshot;
  }

  public getStartDate() {
    let firstAccountBalanceDate: Date | undefined;
    let firstActivityDate: Date | undefined;

    if (this.accountBalanceItems?.length > 0) {
      try {
        const firstAccountBalanceDateString = this.accountBalanceItems[0].date;
        firstAccountBalanceDate = firstAccountBalanceDateString
          ? parseDate(firstAccountBalanceDateString)
          : new Date();
      } catch (error) {
        firstAccountBalanceDate = new Date();
      }
    }

    if (this.holdingBalancesByDate?.length > 0) {
      try {
        const firstActivityDateString = this.holdingBalancesByDate[0].date;
        firstActivityDate = firstActivityDateString
          ? parseDate(firstActivityDateString)
          : new Date();
      } catch (error) {
        firstActivityDate = new Date();
      }
    }

    const dates = [firstAccountBalanceDate, firstActivityDate].filter(
      (date): date is Date => {
        return !!date;
      }
    );

    if (dates.length === 0) {
      return undefined;
    }

    return min(dates);
  }

  protected getTotalsFromActivities({
    activities,
    exchangeRates
  }: {
    activities: PortfolioCalculatorActivity[];
    exchangeRates: { [dateString: string]: number };
  }) {
    let totalDividend = new Big(0);
    let totalDividendInBaseCurrency = new Big(0);
    let totalInterestInBaseCurrency = new Big(0);
    let totalLiabilitiesInBaseCurrency = new Big(0);

    for (const activity of activities) {
      const requiresExchangeRate =
        ['DIVIDEND', 'INTEREST', 'LIABILITY'].includes(activity.type) &&
        !activity.quantity.mul(activity.unitPrice).eq(0);

      const exchangeRateAtActivityDate = this.resolveRequiredExchangeRate({
        currency: activity.assetProfile.currency,
        date: activity.date,
        rate: exchangeRates[activity.date],
        required: requiresExchangeRate
      });

      if (activity.type === 'DIVIDEND') {
        const dividend = activity.quantity.mul(activity.unitPrice);

        totalDividend = totalDividend.plus(dividend);
        totalDividendInBaseCurrency = totalDividendInBaseCurrency.plus(
          dividend.mul(exchangeRateAtActivityDate)
        );
      } else if (activity.type === 'INTEREST') {
        const interest = activity.quantity.mul(activity.unitPrice);

        totalInterestInBaseCurrency = totalInterestInBaseCurrency.plus(
          interest.mul(exchangeRateAtActivityDate)
        );
      } else if (activity.type === 'LIABILITY') {
        const liabilities = activity.quantity.mul(activity.unitPrice);

        totalLiabilitiesInBaseCurrency = totalLiabilitiesInBaseCurrency.plus(
          liabilities.mul(exchangeRateAtActivityDate)
        );
      }
    }

    return {
      totalDividend,
      totalDividendInBaseCurrency,
      totalInterestInBaseCurrency,
      totalLiabilitiesInBaseCurrency
    };
  }

  protected getUnitPriceAtEndDate({
    activities,
    dataSource,
    isCash,
    marketPriceAtEndDate
  }: {
    activities: PortfolioCalculatorActivity[];
    dataSource: DataSource;
    isCash: boolean;
    marketPriceAtEndDate: Big;
  }): Big {
    const latestActivity = activities.at(-1);

    if (
      dataSource === 'MANUAL' &&
      latestActivity?.type &&
      ['BUY', 'SELL'].includes(latestActivity.type) &&
      latestActivity.unitPrice &&
      !marketPriceAtEndDate
    ) {
      // For BUY / SELL activities with a MANUAL data source where no historical market price is available,
      // the calculation should fall back to using the activity’s unit price.
      return latestActivity.unitPrice;
    } else if (isCash) {
      return new Big(1);
    }

    return marketPriceAtEndDate;
  }

  @LogPerformance
  private computeHoldingBalancesByDate() {
    this.holdingBalancesByDate = projectDailyHoldings(
      this.activities,
      this.currency
    );
  }

  private getChartDateMap({
    endDate,
    startDate,
    step
  }: {
    endDate: Date;
    startDate: Date;
    step: number;
  }): { [date: string]: true } {
    // Create a map of all relevant chart dates:
    // 1. Add the dates of the holding balances
    const chartDateMap = this.holdingBalancesByDate.reduce(
      (result, { date }) => {
        result[date] = true;
        return result;
      },
      {}
    );

    // 2. Add the dates in between, with the specified step size
    for (const date of eachDayOfInterval(
      { end: endDate, start: startDate },
      { step }
    )) {
      chartDateMap[format(date, DATE_FORMAT)] = true;
    }

    if (step > 1) {
      // Reduce the step size of last 90 days
      for (const date of eachDayOfInterval(
        { end: endDate, start: subDays(endDate, 90) },
        { step: 3 }
      )) {
        chartDateMap[format(date, DATE_FORMAT)] = true;
      }

      // Reduce the step size of last 30 days
      for (const date of eachDayOfInterval(
        { end: endDate, start: subDays(endDate, 30) },
        { step: 1 }
      )) {
        chartDateMap[format(date, DATE_FORMAT)] = true;
      }
    }

    // Make sure the end date is present
    chartDateMap[format(endDate, DATE_FORMAT)] = true;

    // Make sure some key dates are present
    for (const dateRange of ['1d', '1y', '5y', 'max', 'mtd', 'wtd', 'ytd']) {
      const { endDate: dateRangeEnd, startDate: dateRangeStart } =
        getIntervalFromDateRange({ dateRange });

      if (
        !isBefore(dateRangeStart, startDate) &&
        !isAfter(dateRangeStart, endDate)
      ) {
        chartDateMap[format(dateRangeStart, DATE_FORMAT)] = true;
      }

      if (
        !isBefore(dateRangeEnd, startDate) &&
        !isAfter(dateRangeEnd, endDate)
      ) {
        chartDateMap[format(dateRangeEnd, DATE_FORMAT)] = true;
      }
    }

    // Make sure the first and last date of each calendar year is present
    const interval = { start: startDate, end: endDate };

    for (const date of eachYearOfInterval(interval)) {
      const yearStart = startOfYear(date);
      const yearEnd = endOfYear(date);

      if (isWithinInterval(yearStart, interval)) {
        // Add start of year (YYYY-01-01)
        chartDateMap[format(yearStart, DATE_FORMAT)] = true;
      }

      if (isWithinInterval(yearEnd, interval)) {
        // Add end of year (YYYY-12-31)
        chartDateMap[format(yearEnd, DATE_FORMAT)] = true;
      }
    }

    return chartDateMap;
  }

  private getDividendYieldPercent({
    daysInMarket,
    dividendInBaseCurrency,
    investedCapital
  }: {
    daysInMarket: number;
    dividendInBaseCurrency: Big;
    investedCapital: Big;
  }) {
    return getAnnualizedPerformancePercent({
      daysInMarket,
      netPerformancePercentage: investedCapital.eq(0)
        ? new Big(0)
        : dividendInBaseCurrency.div(investedCapital)
    });
  }

  private isCalculationContextCompatible(
    context: unknown
  ): context is PortfolioSnapshotCalculationContext {
    const isRecord = (value: unknown): value is Record<string, unknown> => {
      return (
        typeof value === 'object' && value !== null && !Array.isArray(value)
      );
    };

    return (
      isRecord(context) &&
      context.version === 1 &&
      context.currency === this.currency &&
      isRecord(context.exchangeRatesByCurrency) &&
      Object.values(context.exchangeRatesByCurrency).every((rates) => {
        return (
          isRecord(rates) &&
          Object.values(rates).every((rate) => {
            return (
              typeof rate === 'number' && Number.isFinite(rate) && rate > 0
            );
          })
        );
      })
    );
  }

  @LogPerformance
  private async initialize(attempt = 1): Promise<void> {
    const startTimeTotal = performance.now();

    let cachedPortfolioSnapshot: PortfolioSnapshot | undefined;
    let cachedCalculationContext:
      PortfolioSnapshotCalculationContext | undefined;
    let isCachedPortfolioSnapshotExpired = false;

    const calculationType = this.getPerformanceCalculationType();
    const fxContext = this.responseFxCapture;

    const snapshotScope = {
      calculationType,
      filters: this.filters,
      ...(fxContext ? { fxContextId: fxContext.id } : {}),
      userCurrency: this.currency,
      userId: this.userId,
      withHiddenCash: this.withHiddenCash
    };
    const portfolioSnapshotKey =
      await this.redisCacheService.getCurrentPortfolioSnapshotKey(
        snapshotScope
      );

    const jobId = portfolioSnapshotKey;

    try {
      const cachedPortfolioSnapshotValue =
        await this.redisCacheService.get(portfolioSnapshotKey);

      if (cachedPortfolioSnapshotValue) {
        const {
          calculationContext,
          expiration,
          fxContextId,
          portfolioSnapshot
        }: PortfolioSnapshotValue = JSON.parse(cachedPortfolioSnapshotValue);

        if (
          fxContext &&
          (fxContextId !== fxContext.id || calculationContext === undefined)
        ) {
          throw new Error('Incompatible portfolio response FX capture');
        }

        if (calculationContext !== undefined) {
          if (!this.isCalculationContextCompatible(calculationContext)) {
            throw new Error(
              'Incompatible portfolio snapshot calculation context'
            );
          }
        } else if (
          calculationType === PerformanceCalculationType.TWR ||
          calculationType === PerformanceCalculationType.MWR
        ) {
          // Legacy snapshots cannot safely calculate these methods' date ranges
          // without the FX rates used to value the cached portfolio.
          throw new Error('Missing portfolio snapshot calculation context');
        }

        cachedPortfolioSnapshot = plainToClass(
          PortfolioSnapshot,
          portfolioSnapshot
        );
        cachedCalculationContext = calculationContext;

        if (isPast(new Date(expiration))) {
          isCachedPortfolioSnapshotExpired = true;
        }
      }
    } catch {}

    if (cachedPortfolioSnapshot) {
      // Do not accept a hit invalidated while the value was being fetched.
      if (
        (await this.redisCacheService.getCurrentPortfolioSnapshotKey(
          snapshotScope
        )) !== portfolioSnapshotKey
      ) {
        if (attempt > PortfolioCalculator.MAX_INITIALIZATION_ATTEMPTS) {
          throw new PortfolioSnapshotComputationError(
            `Portfolio snapshot of user '${this.userId}' changed during initialization`
          );
        }

        return this.initialize(attempt + 1);
      }

      this.snapshot = cachedPortfolioSnapshot;
      if (cachedCalculationContext) {
        this.exchangeRatesByCurrency =
          cachedCalculationContext.exchangeRatesByCurrency;
      }

      this.logger.debug(
        `Fetched portfolio snapshot from cache in ${(
          (performance.now() - startTimeTotal) /
          1000
        ).toFixed(3)} seconds`
      );

      if (isCachedPortfolioSnapshotExpired) {
        // Compute in the background
        this.portfolioSnapshotService
          .addJobToQueue({
            data: {
              calculationType,
              filters: this.filters,
              ...(fxContext ? { fxContext } : {}),
              userCurrency: this.currency,
              userId: this.userId,
              withHiddenCash: this.withHiddenCash
            },
            name: PORTFOLIO_SNAPSHOT_PROCESS_JOB_NAME,
            opts: {
              ...PORTFOLIO_SNAPSHOT_PROCESS_JOB_OPTIONS,
              jobId,
              priority: PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE_PRIORITY_LOW
            }
          })
          .catch((error: unknown) => {
            this.logger.error(
              'Failed to enqueue portfolio snapshot refresh',
              error
            );
          });
      }
    } else {
      if (attempt > PortfolioCalculator.MAX_INITIALIZATION_ATTEMPTS) {
        throw new PortfolioSnapshotComputationError(
          `Portfolio snapshot of user '${this.userId}' could not be computed after ${PortfolioCalculator.MAX_INITIALIZATION_ATTEMPTS} attempts`
        );
      }

      // Wait for computation
      await this.portfolioSnapshotService.addJobToQueue({
        data: {
          calculationType,
          filters: this.filters,
          ...(fxContext ? { fxContext } : {}),
          userCurrency: this.currency,
          userId: this.userId,
          withHiddenCash: this.withHiddenCash
        },
        name: PORTFOLIO_SNAPSHOT_PROCESS_JOB_NAME,
        opts: {
          ...PORTFOLIO_SNAPSHOT_PROCESS_JOB_OPTIONS,
          jobId,
          priority: PORTFOLIO_SNAPSHOT_COMPUTATION_QUEUE_PRIORITY_HIGH
        }
      });

      const job = await this.portfolioSnapshotService.getJob(jobId);

      if (job) {
        await job.finished();
      }

      await this.initialize(attempt + 1);
    }
  }
}
