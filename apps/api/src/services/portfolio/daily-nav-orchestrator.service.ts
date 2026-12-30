import {
  DailyCashClassification,
  CashClassificationInput,
  CashPendingSettlementValuation,
  classifyCashEventsForValuation
} from '@ghostfolio/api/app/account-balance/cash-event-classifier';
import { DailyCashClassificationReader } from '@ghostfolio/api/app/account-balance/daily-cash-classification-reader.service';
import {
  DailyCashPersistedReader,
  DailyCashPersistedResult
} from '@ghostfolio/api/app/account-balance/daily-cash-persisted-reader.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import { Injectable } from '@nestjs/common';
import { DataSource, MarketData, Prisma } from '@prisma/client';
import { Big } from 'big.js';

import type { MwrCurrencyAmount } from './calculator/mwr/portfolio-mwr-constant-fx';
import { calculateMwrFxAdjustment } from './calculator/mwr/portfolio-mwr-fx-adjustment';
import {
  buildCumulativeFxCertification,
  MwrFxCertificationDay
} from './calculator/mwr/portfolio-mwr-fx-certification';
import { verifyMwrFxSettlement } from './calculator/mwr/portfolio-mwr-fx-settlement';
import {
  certifyMwrPerimeter,
  MwrPerimeterResult
} from './calculator/mwr/portfolio-mwr-perimeter';
import { scopeMwrClassificationInput } from './calculator/mwr/portfolio-mwr-snapshot-scope';
import { adaptDailyHoldingsActivities } from './daily-holdings-activity-adapter';
import { projectDailyHoldings } from './daily-holdings-projector';
import { composeDailyNav, DailyNavResult } from './daily-nav-composer';
import { calculateDailyPnl, DailyPnlResult } from './daily-pnl-calculator';
import { convertDailySecuritiesValues } from './daily-securities-currency-converter';
import {
  DailySecuritiesHoldingsLookup,
  selectDailySecuritiesHoldings
} from './daily-securities-holdings';
import {
  calculateDailySecuritiesValuation,
  SecuritiesValuationItem
} from './daily-securities-valuation';
import {
  HistoricalCloseLookup,
  HistoricalCloseObservation
} from './historical-close-resolver';
import { resolveHistoricalFx } from './historical-fx-resolver';
import { getHistoricalFxMarketPairs } from './historical-fx-resolver';
import type { HoldingBalancesAtDate } from './interfaces/holding-balances-at-date.interface';
import type { PortfolioCalculatorActivity } from './interfaces/portfolio-calculator-activity.interface';

export interface DailyNavCurrencyDay {
  date: string;
  securities: MwrCurrencyAmount[] | null;
  cash: MwrCurrencyAmount[] | null;
  /** Native receivables/payables; explicit null is unavailable, omission is zero. */
  pendingSettlements?: MwrCurrencyAmount[] | null;
  externalFlows: MwrCurrencyAmount[] | null;

  fxAdjustment?: string | null;
}

export interface DailyNavCurrencyData {
  referenceDate: string;
  referenceRates: Record<string, string | null>;
  days: DailyNavCurrencyDay[];
  certification?: MwrFxCertificationDay[];
}

export interface DailyNavRequest {
  userId: string;
  startDate: string;
  endDate: string;
  baseCurrency: string;
  maxAgeDays?: number;
  accountIds?: string[];
  includeCurrencyData?: boolean;
}

export interface DailyNavFinancialSession {
  calculate(startDate: string, endDate: string): DailyNavFinancialResult;
}

export interface DailyNavAcquisitionSnapshot {
  userId: string;
  startDate: string;
  endDate: string;
  baselineDate: string;
  baseCurrency: string;
  maxAgeDays: number;
  activities: PortfolioCalculatorActivity[];
  activityMarketIdentifiers?: {
    dataSource: DataSource;
    symbol: string;
    currency: string | null;
  }[];
  perimeterActivities?: {
    id: string;
    accountId: string | null;
  }[];
  holdingsHistory: HoldingBalancesAtDate[];
  classificationInput: CashClassificationInput;
  classifications: DailyCashClassification[];
  pendingSettlementValuation: CashPendingSettlementValuation;
  mwrPerimeter: MwrPerimeterResult;
  cash: DailyCashPersistedResult;
  marketData: MarketData[];
  fxPairs: string[];
  exchangeRateDataSource: DataSource;
}

export interface DailyNavPerformanceDay {
  date: string;
  nav: DailyNavResult;
  pnl: DailyPnlResult;
}

export interface DailyNavPerformanceResult {
  /** Present only when this requested interval contains a proven zero opening
   * of the entire valuation scope. Absence does not certify pre-history. */
  certifiedOpeningDate?: string;
  userId: string;
  baseCurrency: string;
  startDate: string;
  endDate: string;
  maxAgeDays: number;
  days: DailyNavPerformanceDay[];
}

export interface DailyNavFinancialDay {
  date: string;
  externalNetFlows: string | null;
}

export interface DailyNavFinancialResult {
  currencyData?: DailyNavCurrencyData;
  performance: DailyNavPerformanceResult;
  mwrPerimeter: MwrPerimeterResult;
  baselineNav: DailyNavResult;
  /** A certified zero at the next day's opening boundary. Internal financial
   * baseline only; the historical day remains unavailable in performance.days. */
  openingBoundaryNav?: Extract<DailyNavResult, { status: 'available' }>;
  externalFlows: DailyNavFinancialDay[];
  accounts: Pick<
    DailyCashPersistedResult['accounts'][number],
    'accountId' | 'source' | 'included'
  >[];
}

const DEFAULT_MAX_AGE_DAYS = 7;

function addCivilDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function validateCivilDate(value: string, name: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TypeError(`${name} must use YYYY-MM-DD`);
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);

  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new RangeError(`${name} must be a valid calendar date`);
  }
}

@Injectable()
export class DailyNavOrchestratorService {
  public constructor(
    private readonly activitiesService: ActivitiesService,
    private readonly classificationReader: DailyCashClassificationReader,
    private readonly dataProviderService: DataProviderService,
    private readonly marketDataService: MarketDataService,
    private readonly persistedCashReader: DailyCashPersistedReader,
    private readonly prismaService: PrismaService
  ) {}

  /**
   * Acquires all historical inputs from one PostgreSQL RepeatableRead snapshot.
   *
   * Financial calculations are deliberately performed after the transaction
   * has completed. No external data provider is called by this method.
   */
  public async acquireSnapshot({
    userId,
    startDate,
    endDate,
    baseCurrency,
    maxAgeDays = DEFAULT_MAX_AGE_DAYS,
    accountIds
  }: DailyNavRequest): Promise<DailyNavAcquisitionSnapshot> {
    validateCivilDate(startDate, 'startDate');
    validateCivilDate(endDate, 'endDate');

    if (startDate > endDate) {
      throw new RangeError('startDate must not follow endDate');
    }

    if (!Number.isInteger(maxAgeDays) || maxAgeDays < 0) {
      throw new RangeError('maxAgeDays must be a non-negative integer');
    }

    if (!userId || !baseCurrency) {
      throw new TypeError('userId and baseCurrency are required');
    }

    if (
      accountIds !== undefined &&
      (accountIds.length === 0 ||
        accountIds.some((id) => !id.trim()) ||
        new Set(accountIds).size !== accountIds.length)
    ) {
      throw new TypeError('Invalid account scope');
    }

    const baselineDate = addCivilDays(startDate, -1);
    const marketStartDate = addCivilDays(baselineDate, -maxAgeDays);
    const marketEndDate = addCivilDays(endDate, 1);

    const snapshot = await this.prismaService.$transaction(
      async (transaction) => {
        const [activityResponse, classificationInput, cash] = await Promise.all(
          [
            this.activitiesService.getActivitiesForSecuritiesPortfolioCalculator(
              {
                userId,
                userCurrency: baseCurrency,
                ...(accountIds === undefined
                  ? {}
                  : {
                      filters: accountIds.map((id) => ({
                        type: 'ACCOUNT' as const,
                        id
                      }))
                    }),
                transaction
              }
            ),
            this.classificationReader.read({
              userId,
              startDate: baselineDate,
              endDate,
              ...(accountIds === undefined ? {} : { accountIds }),
              transaction
            }),
            this.persistedCashReader.read({
              userId,
              startDate: baselineDate,
              endDate,
              baseCurrency,
              ...(accountIds === undefined ? {} : { accountIds }),
              transaction
            })
          ]
        );

        if (
          accountIds?.some(
            (id) =>
              !classificationInput.accounts.some((account) => account.id === id)
          )
        ) {
          throw new TypeError('Unknown scoped account');
        }

        const rawActivities = activityResponse.activities;

        const securitiesIdentifiers = new Map<
          string,
          { dataSource: DataSource; symbol: string }
        >();

        const currencies = new Set<string>([baseCurrency]);

        for (const activity of rawActivities) {
          const { assetProfile } = activity;

          securitiesIdentifiers.set(
            `${assetProfile.dataSource}:${assetProfile.symbol}`,
            {
              dataSource: assetProfile.dataSource,
              symbol: assetProfile.symbol
            }
          );

          if (assetProfile.currency) currencies.add(assetProfile.currency);
        }

        for (const account of cash.accounts) {
          if (account.included) {
            currencies.add(account.currency);
          }
        }

        const addCurrency = (currency: string | null | undefined) => {
          if (currency) {
            currencies.add(currency);
          }
        };

        for (const account of classificationInput.accounts) {
          addCurrency(account.currency);
          addCurrency(account.cashState?.currency);
        }

        for (const order of classificationInput.orders) {
          addCurrency(order.currency);
          addCurrency(order.symbolCurrency);
        }

        for (const event of classificationInput.events) {
          addCurrency(event.transferCounterpartyCurrency);
        }

        const exchangeRateDataSource =
          this.dataProviderService.getDataSourceForExchangeRates();

        const fxPairs = getHistoricalFxMarketPairs({
          currencies: [...currencies],
          baseCurrency
        });

        const marketIdentifiers = new Map<
          string,
          { dataSource: DataSource; symbol: string }
        >();

        for (const identifier of securitiesIdentifiers.values()) {
          marketIdentifiers.set(
            `${identifier.dataSource}:${identifier.symbol}`,
            identifier
          );
        }

        for (const symbol of fxPairs) {
          marketIdentifiers.set(`${exchangeRateDataSource}:${symbol}`, {
            dataSource: exchangeRateDataSource,
            symbol
          });
        }

        const identifiers = [...marketIdentifiers.values()];

        const marketData =
          identifiers.length > 0
            ? await this.marketDataService.getRange({
                assetProfileIdentifiers: identifiers,
                dateQuery: {
                  gte: new Date(`${marketStartDate}T00:00:00.000Z`),
                  lt: new Date(`${marketEndDate}T00:00:00.000Z`)
                },
                transaction
              })
            : [];

        return {
          rawActivities,
          classificationInput,
          cash,
          marketData,
          fxPairs,
          exchangeRateDataSource
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 5000,
        timeout: 15000
      }
    );

    const { rawActivities: acquiredActivities, ...acquiredSnapshot } = snapshot;

    // CPU-only calculations run after the PostgreSQL snapshot is closed.
    const mwrPerimeter = certifyMwrPerimeter({
      accountIds,
      accounts: acquiredSnapshot.classificationInput.accounts,
      cashAccounts: acquiredSnapshot.cash.accounts,
      activities: acquiredActivities,
      orders: acquiredSnapshot.classificationInput.orders
    });

    const activities = adaptDailyHoldingsActivities(acquiredActivities);
    const holdingsHistory = projectDailyHoldings(activities);

    const { classifications, pendingSettlementValuation } =
      classifyCashEventsForValuation(
        acquiredSnapshot.classificationInput,
        mwrPerimeter.status === 'CERTIFIED'
      );

    return {
      userId,
      startDate,
      endDate,
      baselineDate,
      baseCurrency,
      maxAgeDays,
      ...acquiredSnapshot,
      activityMarketIdentifiers: acquiredActivities.map(({ assetProfile }) => ({
        dataSource: assetProfile.dataSource,
        symbol: assetProfile.symbol,
        currency: assetProfile.currency ?? null
      })),
      perimeterActivities: acquiredActivities.map(({ id, accountId }) => ({
        id,
        accountId
      })),
      activities,
      holdingsHistory,
      classifications: classifications.filter(({ date }) => date >= startDate),
      pendingSettlementValuation,
      mwrPerimeter
    };
  }

  /**
   * Calculates historical daily NAV and PnL from a coherent database snapshot.
   * The preceding civil day is used internally as the opening NAV baseline.
   */
  public async calculateDailyPerformance(
    request: DailyNavRequest
  ): Promise<DailyNavPerformanceResult> {
    const result = await this.calculateFinancialPerformance(request);

    // Expose the existing C06 proof only on the public daily response.
    // Keep internal financial/session results and historical NAV unchanged.
    if (result.openingBoundaryNav) {
      return {
        ...result.performance,
        certifiedOpeningDate: addCivilDays(result.openingBoundaryNav.date, 1)
      };
    }

    return result.performance;
  }

  public async calculateFinancialPerformance(
    request: DailyNavRequest
  ): Promise<DailyNavFinancialResult> {
    const snapshot = await this.acquireSnapshot(request);

    return this.calculateFinancialPerformanceFromSnapshot(snapshot, request);
  }

  public async createFinancialSession(
    request: DailyNavRequest
  ): Promise<DailyNavFinancialSession> {
    const sessionRequest: DailyNavRequest = {
      ...request,
      ...(request.accountIds === undefined
        ? {}
        : { accountIds: [...request.accountIds] })
    };

    const snapshot = await this.acquireSnapshot(sessionRequest);

    return {
      calculate: (startDate, endDate) => {
        validateCivilDate(startDate, 'startDate');
        validateCivilDate(endDate, 'endDate');

        if (
          startDate > endDate ||
          startDate < snapshot.startDate ||
          endDate > snapshot.endDate
        ) {
          throw new RangeError(
            'Financial session interval outside acquisition'
          );
        }

        if (startDate === snapshot.startDate && endDate === snapshot.endDate) {
          return this.calculateFinancialPerformanceFromSnapshot(
            snapshot,
            sessionRequest
          );
        }

        const baselineDate = addCivilDays(startDate, -1);

        const classificationInput = scopeMwrClassificationInput(
          snapshot.classificationInput,
          baselineDate,
          endDate
        );

        if (snapshot.perimeterActivities === undefined) {
          throw new TypeError('Missing financial perimeter activity inventory');
        }

        const mwrPerimeter = certifyMwrPerimeter({
          accountIds: sessionRequest.accountIds,
          accounts: classificationInput.accounts,
          cashAccounts: snapshot.cash.accounts,
          activities: snapshot.perimeterActivities,
          orders: classificationInput.orders
        });

        if (snapshot.activityMarketIdentifiers === undefined) {
          throw new TypeError('Missing financial market identifier inventory');
        }

        const currencies = new Set<string>([snapshot.baseCurrency]);

        const addCurrency = (currency: string | null | undefined) => {
          if (currency) {
            currencies.add(currency);
          }
        };

        const marketIdentifiers = new Set<string>();

        for (const identifier of snapshot.activityMarketIdentifiers) {
          addCurrency(identifier.currency);

          marketIdentifiers.add(
            `${identifier.dataSource}:${identifier.symbol}`
          );
        }

        for (const account of snapshot.cash.accounts) {
          if (account.included) {
            addCurrency(account.currency);
          }
        }

        for (const account of classificationInput.accounts) {
          addCurrency(account.currency);
          addCurrency(account.cashState?.currency);
        }

        for (const order of classificationInput.orders) {
          addCurrency(order.currency);
          addCurrency(order.symbolCurrency);
        }

        for (const event of classificationInput.events) {
          addCurrency(event.transferCounterpartyCurrency);
        }

        const fxPairs = getHistoricalFxMarketPairs({
          currencies: [...currencies],
          baseCurrency: snapshot.baseCurrency
        });

        const acquiredFxPairs = new Set(snapshot.fxPairs);

        if (fxPairs.some((pair) => !acquiredFxPairs.has(pair))) {
          throw new TypeError('Incomplete financial FX acquisition');
        }

        for (const symbol of fxPairs) {
          marketIdentifiers.add(`${snapshot.exchangeRateDataSource}:${symbol}`);
        }

        const marketStartDate = addCivilDays(
          baselineDate,
          -snapshot.maxAgeDays
        );

        const marketEndDate = addCivilDays(endDate, 1);

        const marketData = snapshot.marketData.filter(
          ({ date, dataSource, symbol }) => {
            const civilDate = date.toISOString().slice(0, 10);

            return (
              civilDate >= marketStartDate &&
              civilDate < marketEndDate &&
              marketIdentifiers.has(`${dataSource}:${symbol}`)
            );
          }
        );

        const { classifications, pendingSettlementValuation } =
          classifyCashEventsForValuation(
            classificationInput,
            mwrPerimeter.status === 'CERTIFIED'
          );

        const scopedSnapshot: DailyNavAcquisitionSnapshot = {
          ...snapshot,
          startDate,
          endDate,
          baselineDate,
          classificationInput,
          classifications: classifications.filter(
            ({ date }) => date >= startDate
          ),
          pendingSettlementValuation,
          mwrPerimeter,
          marketData,
          fxPairs,
          cash: {
            ...snapshot.cash,
            startDate: baselineDate,
            endDate,
            accounts: snapshot.cash.accounts.map((account) => ({
              ...account,
              balances: account.balances.filter(
                ({ date }) => date >= baselineDate && date <= endDate
              )
            }))
          }
        };

        return this.calculateFinancialPerformanceFromSnapshot(scopedSnapshot, {
          ...sessionRequest,
          startDate,
          endDate
        });
      }
    };
  }

  private calculateFinancialPerformanceFromSnapshot(
    snapshot: DailyNavAcquisitionSnapshot,
    request: DailyNavRequest
  ): DailyNavFinancialResult {
    const {
      startDate,
      endDate,
      baselineDate,
      baseCurrency,
      maxAgeDays,
      holdingsHistory,
      cash,
      classifications,
      pendingSettlementValuation,
      marketData,
      fxPairs,
      exchangeRateDataSource
    } = snapshot;

    const fxIdentifierKeys = new Set(
      fxPairs.map((symbol) => `${exchangeRateDataSource}:${symbol}`)
    );

    const lookup = new HistoricalCloseLookup();
    const holdingsLookup = new DailySecuritiesHoldingsLookup();

    const observationsByPair: Record<string, HistoricalCloseObservation[]> = {};

    const securitiesObservations = new Map<
      string,
      HistoricalCloseObservation[]
    >();

    for (const item of marketData) {
      const observation: HistoricalCloseObservation = {
        date: item.date.toISOString().slice(0, 10),
        marketPrice: item.marketPrice,
        state: item.state,
        isCarriedForward: item.isCarriedForward
      };

      const key = `${item.dataSource}:${item.symbol}`;

      if (fxIdentifierKeys.has(key)) {
        (observationsByPair[item.symbol] ??= []).push(observation);
      } else {
        const observations = securitiesObservations.get(key) ?? [];
        observations.push(observation);
        securitiesObservations.set(key, observations);
      }
    }

    const cashAccounts = cash.accounts
      .filter(({ included }) => included)
      .map((account) => ({
        accountId: account.accountId,
        currency: account.currency,
        included: true,
        balances: new Map(
          account.balances.map((balance) => [balance.date, balance])
        )
      }));

    const classificationByDate = new Map(
      classifications.map((classification) => [
        classification.date,
        classification
      ])
    );

    const zeroOpeningDate = cash.certifiedZeroOpeningDate;
    const openingClassification =
      zeroOpeningDate === undefined
        ? undefined
        : classificationByDate.get(zeroOpeningDate);
    const openingBoundaryDate =
      zeroOpeningDate !== undefined &&
      zeroOpeningDate >= startDate &&
      zeroOpeningDate <= endDate &&
      snapshot.mwrPerimeter.status === 'CERTIFIED' &&
      cash.accounts.length > 0 &&
      cash.accounts.every(
        ({ source, included }) => source === 'managed' && included
      ) &&
      openingClassification?.classification === 'complete' &&
      openingClassification.coverage === 'verified' &&
      openingClassification.reconciliation === 'none' &&
      openingClassification.externalFlows !== null
        ? addCivilDays(zeroOpeningDate, -1)
        : undefined;
    let openingBoundaryNav:
      Extract<DailyNavResult, { status: 'available' }> | undefined;

    const allDates: string[] = [];

    for (
      let date = baselineDate;
      date <= endDate;
      date = addCivilDays(date, 1)
    ) {
      allDates.push(date);
    }

    const currencyDays: DailyNavCurrencyDay[] = [];

    const calculateNav = (date: string): DailyNavResult => {
      const selected = selectDailySecuritiesHoldings({
        date,
        history: holdingsHistory,
        lookup: holdingsLookup
      });

      // No activity before the first snapshot means no historical
      // securities position. This is different from a missing close.
      const holdings =
        selected.status === 'available'
          ? selected.holdings
          : holdingsHistory.some((item) => item.date <= date)
            ? null
            : [];

      const valuationItems: SecuritiesValuationItem[] =
        holdings?.map((holding) => ({
          holding,
          observations:
            securitiesObservations.get(
              `${holding.dataSource}:${holding.symbol}`
            ) ?? []
        })) ?? [];

      const valuation =
        holdings === null
          ? {
              date,
              status: 'unavailable' as const,
              reason: 'missing_price' as const,
              dataSource: 'MANUAL' as DataSource,
              symbol: '',
              currency: baseCurrency,
              valuesByCurrency: null
            }
          : calculateDailySecuritiesValuation({
              date,
              items: valuationItems,
              maxAgeDays,
              lookup
            });

      const conversion = convertDailySecuritiesValues({
        date,
        valuation,
        baseCurrency,
        observationsByPair,
        lookup,
        maxAgeDays
      });

      const cashBalances = cashAccounts.map((account) => {
        const balance = account.balances.get(date);

        return {
          accountId: account.accountId,
          currency: account.currency,
          included: true,
          balance: balance?.status === 'available' ? balance.balance : null
        };
      });

      const pendingSettlements =
        pendingSettlementValuation.byDate.get(date) ?? null;

      // The persisted reader proved an explicit zero opening across the
      // entire managed scope, without prior orders or balance records. Still
      // require independent securities and pending-settlement coverage. This
      // certifies start-of-day NAV, never a historical closing observation.
      const isOpeningBoundary =
        date === openingBoundaryDate &&
        holdings?.length === 0 &&
        conversion.status === 'available' &&
        new Big(conversion.securitiesValue).eq(0) &&
        pendingSettlements?.length === 0 &&
        cashAccounts.every(({ balances }) => {
          const balance = balances.get(date);
          return (
            balance?.status === 'unavailable' &&
            balance.reason === 'no_opening_balance'
          );
        });

      if (isOpeningBoundary) {
        openingBoundaryNav = { date, status: 'available', nav: '0' };
      }

      if (request.includeCurrencyData) {
        currencyDays.push({
          date,
          securities:
            valuation.status === 'available'
              ? Object.entries(valuation.valuesByCurrency).map(
                  ([currency, amount]) => ({
                    currency,
                    amount: String(amount)
                  })
                )
              : null,
          cash: isOpeningBoundary
            ? cashBalances.map(({ currency }) => ({ currency, amount: '0' }))
            : cashBalances.some(({ balance }) => balance === null)
              ? null
              : cashBalances.flatMap(({ currency, balance }) =>
                  balance === null
                    ? []
                    : [{ currency, amount: String(balance) }]
                ),
          ...(pendingSettlements === null || pendingSettlements.length > 0
            ? { pendingSettlements }
            : {}),
          externalFlows: null
        });
      }

      const exchangeRates: Record<string, string | null> = {};

      for (const account of cashAccounts) {
        if (account.currency === baseCurrency) {
          exchangeRates[account.currency] = '1';
          continue;
        }

        if (exchangeRates[account.currency] !== undefined) {
          continue;
        }

        const resolved = resolveHistoricalFx({
          date,
          fromCurrency: account.currency,
          toCurrency: baseCurrency,
          maxAgeDays,
          observationsByPair,
          lookup
        });

        exchangeRates[account.currency] =
          resolved.status === 'available' ? resolved.factor : null;
      }

      const nav = composeDailyNav({
        date,
        securitiesValue:
          conversion.status === 'available' ? conversion.securitiesValue : null,
        cashAccounts: cashBalances,
        pendingSettlements,
        baseCurrency,
        exchangeRates
      });

      return nav;
    };

    const historicalBaselineNav = calculateNav(baselineDate);
    const baselineNav = openingBoundaryNav ?? historicalBaselineNav;
    let previousNav = baselineNav;

    const days: DailyNavPerformanceDay[] = [];
    const externalFlows: DailyNavFinancialDay[] = [];

    const unclassifiedOpeningDates = new Set(
      snapshot.classificationInput.accounts.flatMap(
        ({ id: accountId, excluded, cashState }) => {
          if (
            excluded ||
            (request.accountIds !== undefined &&
              !request.accountIds.includes(accountId)) ||
            !cashState ||
            !cashState.includeCashInPortfolio ||
            cashState.openingDate < startDate ||
            cashState.openingDate > endDate ||
            new Big(cashState.openingBalance).eq(0)
          ) {
            return [];
          }

          return [cashState.openingDate];
        }
      )
    );

    for (const date of allDates.slice(1)) {
      const nav = calculateNav(date);
      const classification = classificationByDate.get(date);

      let externalNetFlows: string | null = null;

      if (classification?.externalFlows !== null && classification) {
        try {
          const totalsByCurrency = new Map<string, Big>();

          for (const flow of classification.externalFlows) {
            const amount = new Big(flow.amount);

            totalsByCurrency.set(
              flow.currency,
              (totalsByCurrency.get(flow.currency) ?? new Big(0)).plus(amount)
            );
          }

          let total = new Big(0);

          for (const [currency, amount] of totalsByCurrency) {
            if (amount.eq(0)) {
              continue;
            }

            if (currency === baseCurrency) {
              total = total.plus(amount);
              continue;
            }

            const resolved = resolveHistoricalFx({
              date,
              fromCurrency: currency,
              toCurrency: baseCurrency,
              maxAgeDays,
              observationsByPair,
              lookup
            });

            if (resolved.status === 'unavailable') {
              throw new Error('Missing historical FX for external flow');
            }

            total = total.plus(amount.times(new Big(resolved.factor)));
          }

          externalNetFlows = total.toFixed();
        } catch {
          externalNetFlows = null;
        }
      }

      const pnl = calculateDailyPnl({
        openingNav: previousNav.status === 'available' ? previousNav.nav : null,
        closingNav: nav.status === 'available' ? nav.nav : null,
        externalNetFlows,
        movementClassification:
          classification?.classification === 'complete' &&
          classification.coverage === 'verified'
            ? 'complete'
            : 'unclassified',
        reconciliation: classification?.reconciliation ?? 'unresolved'
      });

      if (request.includeCurrencyData) {
        const currencyDay = currencyDays.at(-1);

        if (
          currencyDay?.date === date &&
          classification?.classification === 'complete' &&
          classification.coverage === 'verified' &&
          classification.reconciliation === 'none' &&
          classification.externalFlows !== null &&
          !unclassifiedOpeningDates.has(date)
        ) {
          currencyDay.externalFlows = classification.externalFlows.map(
            ({ currency, amount }) => ({
              currency,
              amount: String(amount)
            })
          );
        }
      }

      externalFlows.push({
        date,
        externalNetFlows:
          classification?.classification === 'complete' &&
          classification.coverage === 'verified' &&
          classification.reconciliation === 'none' &&
          !unclassifiedOpeningDates.has(date)
            ? externalNetFlows
            : null
      });

      days.push({ date, nav, pnl });
      previousNav =
        openingBoundaryNav?.date === date ? openingBoundaryNav : nav;
    }

    let currencyData: DailyNavCurrencyData | undefined;

    if (request.includeCurrencyData) {
      const currencies = new Set<string>([baseCurrency]);

      for (const day of currencyDays) {
        for (const amounts of [
          day.securities,
          day.cash,
          day.pendingSettlements,
          day.externalFlows
        ]) {
          for (const { currency } of amounts ?? []) {
            currencies.add(currency);
          }
        }
      }

      const referenceRates: Record<string, string | null> = {};

      for (const currency of currencies) {
        if (currency === baseCurrency) {
          referenceRates[currency] = '1';
          continue;
        }

        const resolved = resolveHistoricalFx({
          date: baselineDate,
          fromCurrency: currency,
          toCurrency: baseCurrency,
          maxAgeDays,
          observationsByPair,
          lookup
        });

        referenceRates[currency] =
          resolved.status === 'available' ? resolved.factor : null;
      }

      const referenceRateMap = new Map(Object.entries(referenceRates));

      for (const day of currencyDays) {
        if (day.date === baselineDate) {
          continue;
        }

        const classification = classificationByDate.get(day.date);

        if (day.externalFlows === null || !classification) {
          day.fxAdjustment = null;
          continue;
        }

        let adjustment = new Big(0);
        let available = true;

        for (const item of classification.items) {
          if (item.kind !== 'transfer') {
            continue;
          }

          if (
            item.classification !== 'complete' ||
            item.coverage !== 'verified' ||
            item.reconciliation !== 'none' ||
            item.externalFlows === null
          ) {
            available = false;
            break;
          }

          // A transfer crossing the selected perimeter
          // remains an external flow, not an FX correction.
          if (item.externalFlows.some(({ amount }) => !new Big(amount).eq(0))) {
            continue;
          }

          // Never use net ledger movements as conversion principal: doing
          // so would neutralize explicit fees or reject a balanced transfer.
          const legs = item.transferPrincipal;
          if (!legs) {
            available = false;
            break;
          }

          const marketRates = new Map<string, string | null>();

          for (const { currency } of legs) {
            if (currency === baseCurrency || marketRates.has(currency)) {
              continue;
            }

            const resolved = resolveHistoricalFx({
              date: day.date,
              fromCurrency: currency,
              toCurrency: baseCurrency,
              maxAgeDays,
              observationsByPair,
              lookup
            });

            marketRates.set(
              currency,
              resolved.status === 'available' ? resolved.factor : null
            );
          }

          const result = calculateMwrFxAdjustment({
            legs,
            baseCurrency,
            referenceRates: referenceRateMap,
            marketRates
          });

          if (result.status !== 'AVAILABLE') {
            available = false;
            break;
          }

          adjustment = adjustment.plus(result.adjustment);
        }

        day.fxAdjustment = available ? adjustment.toFixed() : null;
      }

      const ordersById = new Map(
        snapshot.classificationInput.orders.map((order) => [order.id, order])
      );

      const seenOrderIds = new Set<string>();
      const duplicateOrderIds = new Set<string>();

      for (const { id } of snapshot.classificationInput.orders) {
        if (seenOrderIds.has(id)) {
          duplicateOrderIds.add(id);
        }

        seenOrderIds.add(id);
      }

      const includedAccountIds = new Set(
        snapshot.classificationInput.accounts
          .filter(
            (account) =>
              !account.excluded &&
              (request.accountIds === undefined ||
                request.accountIds.includes(account.id))
          )
          .map(({ id }) => id)
      );

      const ordersByDate = new Map<
        string,
        (typeof snapshot.classificationInput.orders)[number][]
      >();

      for (const order of snapshot.classificationInput.orders) {
        if (
          order.date < startDate ||
          order.date > endDate ||
          (order.accountId !== null && !includedAccountIds.has(order.accountId))
        ) {
          continue;
        }

        const orders = ordersByDate.get(order.date) ?? [];

        orders.push(order);
        ordersByDate.set(order.date, orders);
      }

      const certification = buildCumulativeFxCertification(
        currencyDays.slice(1).map((day, index) => {
          const previous = currencyDays[index];
          const classification = classificationByDate.get(day.date);

          const items = classification?.items ?? [];

          const dailyOrders = ordersByDate.get(day.date) ?? [];

          const settlementStatuses = new Map<
            string,
            ReturnType<typeof verifyMwrFxSettlement>
          >();

          for (const item of items) {
            if (item.sources.orderIds.length === 0) {
              continue;
            }

            const status = verifyMwrFxSettlement({
              item,
              orders: ordersById,
              deferredSettlement:
                pendingSettlementValuation.verifiedByOrderId.get(
                  item.sources.orderIds[0]
                )
            });

            for (const orderId of item.sources.orderIds) {
              settlementStatuses.set(
                orderId,
                settlementStatuses.has(orderId) ? 'UNVERIFIED' : status
              );
            }
          }

          const amounts = [
            ...(previous.securities ?? []),
            ...(previous.cash ?? []),
            ...(previous.pendingSettlements ?? []),
            ...(day.securities ?? []),
            ...(day.cash ?? []),
            ...(day.pendingSettlements ?? []),
            ...(day.externalFlows ?? []),
            ...items.flatMap((item) => item.cashChanges)
          ];

          const hasForeignCurrency =
            amounts.some(({ currency }) => currency !== baseCurrency) ||
            dailyOrders.some(
              (order) =>
                order.currency !== baseCurrency ||
                order.symbolCurrency !== baseCurrency
            );

          const hasInternalCurrencyConversion = items.some(
            (item) =>
              item.kind === 'transfer' &&
              item.externalFlows !== null &&
              item.externalFlows.every(({ amount }) => new Big(amount).eq(0)) &&
              new Set(item.cashChanges.map(({ currency }) => currency)).size > 1
          );

          const hasCrossCurrencySettlement = [
            ...settlementStatuses.values()
          ].some((status) => status === 'CROSS_CURRENCY');

          const hasUnverifiedSettlement =
            dailyOrders.some(
              (order) =>
                duplicateOrderIds.has(order.id) ||
                settlementStatuses.get(order.id) !== 'VERIFIED'
            ) ||
            [...settlementStatuses.values()].some(
              (status) => status === 'UNVERIFIED'
            );

          return {
            date: day.date,
            classificationVerified:
              day.externalFlows !== null &&
              day.fxAdjustment !== null &&
              day.fxAdjustment !== undefined &&
              previous.securities !== null &&
              previous.cash !== null &&
              previous.pendingSettlements !== null &&
              day.securities !== null &&
              day.cash !== null &&
              day.pendingSettlements !== null &&
              classification !== undefined,
            hasForeignCurrency,
            hasInternalCurrencyConversion:
              hasInternalCurrencyConversion || hasCrossCurrencySettlement,
            hasUnverifiedSettlement
          };
        })
      );

      currencyData = {
        certification,
        referenceDate: baselineDate,
        referenceRates,
        days: currencyDays
      };
    }

    return {
      ...(currencyData === undefined ? {} : { currencyData }),
      performance: {
        userId: snapshot.userId,
        baseCurrency,
        startDate,
        endDate,
        maxAgeDays,
        days
      },
      baselineNav,
      ...(openingBoundaryNav === undefined ? {} : { openingBoundaryNav }),
      externalFlows,
      mwrPerimeter: snapshot.mwrPerimeter,
      accounts: cash.accounts.map(({ accountId, source, included }) => ({
        accountId,
        source,
        included
      }))
    };
  }
}
