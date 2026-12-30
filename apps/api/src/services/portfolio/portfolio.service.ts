import { getFactor } from '@ghostfolio/api/helper/portfolio.helper';
import { AccountClusterRiskCurrentInvestment } from '@ghostfolio/api/models/rules/account-cluster-risk/current-investment';
import { AccountClusterRiskSingleAccount } from '@ghostfolio/api/models/rules/account-cluster-risk/single-account';
import { AssetClassClusterRiskEquity } from '@ghostfolio/api/models/rules/asset-class-cluster-risk/equity';
import { AssetClassClusterRiskFixedIncome } from '@ghostfolio/api/models/rules/asset-class-cluster-risk/fixed-income';
import { CurrencyClusterRiskBaseCurrencyCurrentInvestment } from '@ghostfolio/api/models/rules/currency-cluster-risk/base-currency-current-investment';
import { CurrencyClusterRiskCurrentInvestment } from '@ghostfolio/api/models/rules/currency-cluster-risk/current-investment';
import { EconomicMarketClusterRiskDevelopedMarkets } from '@ghostfolio/api/models/rules/economic-market-cluster-risk/developed-markets';
import { EconomicMarketClusterRiskEmergingMarkets } from '@ghostfolio/api/models/rules/economic-market-cluster-risk/emerging-markets';
import { EmergencyFundCoverage } from '@ghostfolio/api/models/rules/emergency-fund/emergency-fund-coverage';
import { EmergencyFundSetup } from '@ghostfolio/api/models/rules/emergency-fund/emergency-fund-setup';
import { FeeRatioTotalInvestmentVolume } from '@ghostfolio/api/models/rules/fees/fee-ratio-total-investment-volume';
import { BuyingPower } from '@ghostfolio/api/models/rules/liquidity/buying-power';
import { RegionalMarketClusterRiskAsiaPacific } from '@ghostfolio/api/models/rules/regional-market-cluster-risk/asia-pacific';
import { RegionalMarketClusterRiskEmergingMarkets } from '@ghostfolio/api/models/rules/regional-market-cluster-risk/emerging-markets';
import { RegionalMarketClusterRiskEurope } from '@ghostfolio/api/models/rules/regional-market-cluster-risk/europe';
import { RegionalMarketClusterRiskJapan } from '@ghostfolio/api/models/rules/regional-market-cluster-risk/japan';
import { RegionalMarketClusterRiskNorthAmerica } from '@ghostfolio/api/models/rules/regional-market-cluster-risk/north-america';
import { AccountBalanceService } from '@ghostfolio/api/services/account-balance/account-balance.service';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { CashDetails } from '@ghostfolio/api/services/account/interfaces/cash-details.interface';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { I18nService } from '@ghostfolio/api/services/i18n/i18n.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import {
  getAnnualizedPerformancePercent,
  getIntervalFromDateRange
} from '@ghostfolio/common/calculation-helper';
import {
  DEFAULT_CURRENCY,
  DEFAULT_DATE_RANGE,
  DEFAULT_LANGUAGE_CODE,
  TAG_ID_DRAFT,
  TAG_ID_EMERGENCY_FUND,
  TAG_ID_EXCLUDE_FROM_ANALYSIS,
  UNKNOWN_KEY
} from '@ghostfolio/common/config';
import { SubscriptionType } from '@ghostfolio/common/enums';
import {
  DATE_FORMAT,
  getAssetProfileIdentifier,
  getSum,
  isAccountExcluded,
  isCashPosition,
  isDraftActivity,
  parseDate,
  resetHours,
  resolveUserSettings
} from '@ghostfolio/common/helper';
import {
  AccountsResponse,
  Activity,
  AssetProfileIdentifier,
  EnhancedAssetProfile,
  Filter,
  HistoricalDataItem,
  InvestmentItem,
  PortfolioDetails,
  PortfolioHoldingResponse,
  PortfolioInvestmentsResponse,
  PortfolioPerformanceResponse,
  PortfolioPosition,
  PortfolioReportResponse,
  PortfolioReportRule,
  PortfolioSummary,
  UserSettings
} from '@ghostfolio/common/interfaces';
import { PortfolioSnapshotHolding } from '@ghostfolio/common/models';
import {
  AccountWithBalance,
  AccountWithValue,
  DateRange,
  GroupBy,
  Market,
  MarketAdvanced,
  RequestWithUser,
  UserWithSettings
} from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { utc } from '@date-fns/utc';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger
} from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import {
  Type as ActivityType,
  AssetClass,
  AssetSubClass,
  DataSource,
  Order,
  Platform,
  Prisma,
  Tag
} from '@prisma/client';
import { Big } from 'big.js';
import {
  differenceInDays,
  format,
  isAfter,
  isBefore,
  isSameMonth,
  isSameYear,
  min,
  parseISO,
  set
} from 'date-fns';
import { groupBy, uniq } from 'lodash-es';

import { normalizeActivityAccountingDate } from './activity-accounting-date';
import { MwrPortfolioCalculator } from './calculator/mwr/portfolio-calculator';
import { calculatePortfolioMwrCalendar } from './calculator/mwr/portfolio-mwr-calendar';
import { calculatePortfolioMwrDualChart } from './calculator/mwr/portfolio-mwr-dual-chart';
import { resolvePortfolioMwrRequest } from './calculator/mwr/portfolio-mwr-request';
import { PortfolioCalculator } from './calculator/portfolio-calculator';
import { PortfolioCalculatorFactory } from './calculator/portfolio-calculator.factory';
import { CurrentRateService } from './current-rate.service';
import {
  DailyNavFinancialSession,
  DailyNavOrchestratorService
} from './daily-nav-orchestrator.service';
import { RulesService } from './rules.service';

const Fuse = require('fuse.js');

const asiaPacificMarkets = require('../../assets/countries/asia-pacific-markets.json');
const developedMarkets = require('../../assets/countries/developed-markets.json');
const emergingMarkets = require('../../assets/countries/emerging-markets.json');
const europeMarkets = require('../../assets/countries/europe-markets.json');

interface PortfolioPerformanceRequest {
  dateRange?: DateRange;
  filters?: Filter[];
  groupBy?: Extract<GroupBy, 'year'>;
  userId: string;
  withExcludedAccounts?: boolean;
}

interface PortfolioPerformanceCalculation {
  response: PortfolioPerformanceResponse;
  // MWR roots are already annualized. Non-MWR methods retain the existing
  // summary annualization path. This metadata never enters the REST response.
  mwrAnnualized?: {
    withoutCurrencyEffect: number | null;
    withCurrencyEffect: number | null;
  };
}

@Injectable()
export class PortfolioService {
  private readonly logger = new Logger(PortfolioService.name);

  public constructor(
    private readonly accountBalanceService: AccountBalanceService,
    private readonly accountService: AccountService,
    private readonly activitiesService: ActivitiesService,
    private readonly benchmarkService: BenchmarkService,
    private readonly calculatorFactory: PortfolioCalculatorFactory,
    private readonly currentRateService: CurrentRateService,
    private readonly dataProviderService: DataProviderService,
    private readonly exchangeRateDataService: ExchangeRateDataService,
    private readonly i18nService: I18nService,
    @Inject(REQUEST) private readonly request: RequestWithUser,
    private readonly rulesService: RulesService,
    private readonly symbolProfileService: SymbolProfileService,
    private readonly userService: UserService,
    private readonly dailyNavOrchestratorService: DailyNavOrchestratorService
  ) {}

  public async getAccounts({
    filters,
    userId,
    withExcludedAccounts = false
  }: {
    filters?: Filter[];
    userId: string;
    withExcludedAccounts?: boolean;
  }): Promise<AccountWithValue[]> {
    const where: Prisma.AccountWhereInput = { userId };

    const {
      ACCOUNT: filtersByAccount = [],
      ASSET_CLASS: filtersByAssetClass = [],
      DATA_SOURCE: [filterByDataSource] = [],
      SYMBOL: [filterBySymbol] = [],
      TAG: filtersByTag = []
    } = groupBy(filters, ({ type }) => {
      return type;
    });

    if (filtersByAccount.length > 0) {
      where.id = {
        in: filtersByAccount.map(({ id }) => {
          return id;
        })
      };
    }

    const whereAccountConditions: Prisma.AccountWhereInput[] = [];
    const whereActivityConditions: Prisma.OrderWhereInput[] = [];

    if (filtersByAssetClass.length > 0) {
      const whereAssetClassConditions = filtersByAssetClass.map(({ id }) => {
        return { assetClass: AssetClass[id] };
      });

      const whereActivityOfAssetClass: Prisma.OrderWhereInput = {
        SymbolProfile: {
          OR: [
            {
              AND: [
                { OR: whereAssetClassConditions },
                {
                  OR: [
                    { assetProfileOverrides: { assetClass: null } },
                    { assetProfileOverrides: { is: null } }
                  ]
                }
              ]
            },
            {
              assetProfileOverrides: { OR: whereAssetClassConditions }
            }
          ]
        }
      };

      whereAccountConditions.push({
        activities: { some: whereActivityOfAssetClass }
      });

      whereActivityConditions.push(whereActivityOfAssetClass);
    }

    if (filterByDataSource && filterBySymbol) {
      const whereActivityOfHolding: Prisma.OrderWhereInput = {
        SymbolProfile: {
          AND: [
            { dataSource: filterByDataSource.id as DataSource },
            { symbol: filterBySymbol.id }
          ]
        }
      };

      whereAccountConditions.push({
        activities: { some: whereActivityOfHolding }
      });

      whereActivityConditions.push(whereActivityOfHolding);
    }

    if (filtersByTag.length > 0) {
      const whereTagsOfAccount: Prisma.TagsOnAccountsListRelationFilter = {
        some: {
          OR: filtersByTag.map(({ id }) => {
            return { tagId: id };
          })
        }
      };

      const whereTagsOfActivity: Prisma.TagListRelationFilter = {
        some: {
          OR: filtersByTag.map(({ id }) => {
            return { id };
          })
        }
      };

      const whereActivityOfTag: Prisma.OrderWhereInput = {
        OR: [
          { account: { tags: whereTagsOfAccount } },
          { tags: whereTagsOfActivity }
        ]
      };

      whereAccountConditions.push({
        OR: [
          { activities: { some: { tags: whereTagsOfActivity } } },
          { tags: whereTagsOfAccount }
        ]
      });

      whereActivityConditions.push(whereActivityOfTag);
    }

    if (whereAccountConditions.length > 0) {
      where.AND = whereAccountConditions;
    }

    const whereActivity: Prisma.OrderWhereInput | undefined =
      whereActivityConditions.length > 0
        ? { AND: whereActivityConditions }
        : undefined;

    const filtersWithoutSearchQueryFilter = filters?.filter(({ type }) => {
      return type !== 'SEARCH_QUERY';
    });

    const [accounts, details, user] = await Promise.all([
      this.accountService.accounts({
        where,
        include: {
          activities: {
            include: {
              SymbolProfile: true,
              tags: {
                select: {
                  id: true
                },
                where: {
                  id: TAG_ID_DRAFT
                }
              }
            },
            where: whereActivity
          },
          platform: true,
          tags: true
        },
        orderBy: { name: 'asc' }
      }),
      this.getDetails({
        userId,
        withExcludedAccounts,
        filters: filtersWithoutSearchQueryFilter
      }),
      this.userService.user({ id: userId })
    ]);

    const userCurrency = this.getUserCurrency(user);

    return Promise.all(
      accounts.map(async (account) => {
        let activitiesCount = 0;
        let dividendInBaseCurrency = 0;
        let interestInBaseCurrency = 0;

        for (const {
          currency,
          date,
          quantity,
          SymbolProfile,
          tags,
          type,
          unitPrice
        } of account.activities ?? []) {
          activitiesCount += 1;

          if (isDraftActivity({ tags })) {
            continue;
          }

          switch (type) {
            case ActivityType.DIVIDEND:
              dividendInBaseCurrency +=
                (await this.exchangeRateDataService.toFinancialCurrencyAtDate(
                  new Big(quantity).mul(unitPrice).toNumber(),
                  currency ?? SymbolProfile?.currency ?? userCurrency,
                  userCurrency,
                  date
                )) ?? 0;
              break;
            case ActivityType.INTEREST:
              interestInBaseCurrency +=
                (await this.exchangeRateDataService.toFinancialCurrencyAtDate(
                  new Big(quantity).mul(unitPrice).toNumber(),
                  currency ?? SymbolProfile?.currency ?? userCurrency,
                  userCurrency,
                  date
                )) ?? 0;
              break;
          }
        }

        const quantityOfHolding = filterBySymbol
          ? (details.accounts[account.id]?.quantity ?? 0)
          : undefined;

        const balanceInBaseCurrency =
          this.exchangeRateDataService.toFinancialCurrency(
            account.balance,
            account.currency ?? userCurrency,
            userCurrency,
            { allowMissingRate: true }
          );

        const detailsAccount = details.accounts[account.id];
        const valueInBaseCurrency = detailsAccount
          ? detailsAccount.valueInBaseCurrency
          : balanceInBaseCurrency === undefined
            ? undefined
            : 0;
        const hasMissingExchangeRate =
          balanceInBaseCurrency === undefined ||
          Boolean(detailsAccount?.hasMissingExchangeRate);

        const result = {
          ...account,
          activitiesCount,
          balanceInBaseCurrency,
          dividendInBaseCurrency,
          ...(hasMissingExchangeRate ? { hasMissingExchangeRate } : {}),
          interestInBaseCurrency,
          valueInBaseCurrency,
          allocationInPercentage: 0,
          quantity: quantityOfHolding,
          value:
            valueInBaseCurrency === undefined
              ? undefined
              : this.exchangeRateDataService.toFinancialCurrency(
                  valueInBaseCurrency,
                  userCurrency,
                  account.currency ?? userCurrency,
                  { allowMissingRate: true }
                )
        };

        delete result.activities;

        return result;
      })
    );
  }

  public async getAccountsWithAggregations({
    filters,
    userId,
    withExcludedAccounts = false
  }: {
    filters?: Filter[];
    userId: string;
    withExcludedAccounts?: boolean;
  }): Promise<AccountsResponse> {
    let accounts = await this.getAccounts({
      filters,
      userId,
      withExcludedAccounts
    });

    let activitiesCount = 0;

    const { SEARCH_QUERY: [filterBySearchQuery] = [] } = groupBy(
      filters,
      ({ type }) => {
        return type;
      }
    );

    if (filterBySearchQuery) {
      const fuse = new Fuse(accounts, {
        keys: ['name', 'platform.name'],
        threshold: 0.3
      });

      accounts = fuse.search(filterBySearchQuery.id).map(({ item }) => {
        return item;
      });
    }

    let totalBalanceInBaseCurrency = new Big(0);
    let totalDividendInBaseCurrency = new Big(0);
    let totalInterestInBaseCurrency = new Big(0);
    let totalValueInBaseCurrency = new Big(0);

    for (const account of accounts) {
      activitiesCount += account.activitiesCount;

      totalBalanceInBaseCurrency = totalBalanceInBaseCurrency.plus(
        account.balanceInBaseCurrency ?? 0
      );
      totalDividendInBaseCurrency = totalDividendInBaseCurrency.plus(
        account.dividendInBaseCurrency
      );
      totalInterestInBaseCurrency = totalInterestInBaseCurrency.plus(
        account.interestInBaseCurrency
      );
      totalValueInBaseCurrency = totalValueInBaseCurrency.plus(
        account.valueInBaseCurrency ?? 0
      );
    }

    const hasMissingExchangeRate = accounts.some(
      (account) => account.hasMissingExchangeRate
    );

    for (const account of accounts) {
      account.allocationInPercentage = hasMissingExchangeRate
        ? undefined
        : totalValueInBaseCurrency.gt(Number.EPSILON)
          ? Big(account.valueInBaseCurrency ?? 0)
              .div(totalValueInBaseCurrency)
              .toNumber()
          : 0;
    }

    return {
      accounts,
      activitiesCount,
      ...(hasMissingExchangeRate ? { hasMissingExchangeRate } : {}),
      totalBalanceInBaseCurrency:
        !hasMissingExchangeRate ||
        accounts.some(
          ({ balanceInBaseCurrency }) => balanceInBaseCurrency !== undefined
        )
          ? totalBalanceInBaseCurrency.toNumber()
          : undefined,
      totalDividendInBaseCurrency: totalDividendInBaseCurrency.toNumber(),
      totalInterestInBaseCurrency: totalInterestInBaseCurrency.toNumber(),
      totalValueInBaseCurrency:
        !hasMissingExchangeRate ||
        accounts.some(
          ({ valueInBaseCurrency }) => valueInBaseCurrency !== undefined
        )
          ? totalValueInBaseCurrency.toNumber()
          : undefined
    };
  }

  public getDividends({
    activities,
    groupBy
  }: {
    activities: Activity[];
    groupBy?: GroupBy;
  }): InvestmentItem[] {
    let dividends = activities.map(({ date, valueInBaseCurrency }) => {
      return {
        date: format(date, DATE_FORMAT),
        investment: valueInBaseCurrency ?? 0
      };
    });

    if (groupBy) {
      dividends = this.getDividendsByGroup({ dividends, groupBy });
    }

    return dividends;
  }

  public async getHoldings({
    dateRange,
    filters,
    userId
  }: {
    dateRange: DateRange;
    filters?: Filter[];
    userId: string;
  }) {
    const {
      HOLDING_TYPE: [filterByHoldingType] = [],
      SEARCH_QUERY: [filterBySearchQuery] = []
    } = groupBy(filters, ({ type }) => {
      return type;
    });

    const filtersWithoutSearchQueryFilter = filters?.filter(({ type }) => {
      return type !== 'SEARCH_QUERY';
    });

    let { holdings } = await this.getDetails({
      dateRange,
      userId,
      filters: filtersWithoutSearchQueryFilter,
      withHiddenCash: true,
      includeAllHoldings: !filterByHoldingType
    });

    if (filterBySearchQuery) {
      const fuse = new Fuse(holdings, {
        keys: ['assetProfile.isin', 'assetProfile.name', 'assetProfile.symbol'],
        threshold: 0.3
      });

      holdings = fuse.search(filterBySearchQuery.id).map(({ item }) => {
        return item;
      });
    }

    return holdings;
  }

  public async getInvestments({
    dateRange,
    filters,
    groupBy,
    userId
  }: {
    dateRange: DateRange;
    filters?: Filter[];
    groupBy?: GroupBy;
    userId: string;
  }): Promise<PortfolioInvestmentsResponse> {
    const user = await this.userService.user({ id: userId });
    const userCurrency = this.getUserCurrency(user);
    const savingsRate = (user?.settings?.settings as UserSettings)?.savingsRate;

    const { endDate, startDate } = getIntervalFromDateRange({ dateRange });

    const { activities } =
      await this.activitiesService.getActivitiesForPortfolioCalculator({
        filters,
        userCurrency,
        userId
      });

    if (activities.length === 0) {
      return {
        savingsRate,
        investments: [],
        streaks: { currentStreak: 0, longestStreak: 0 }
      };
    }

    const portfolioCalculator = this.calculatorFactory.createCalculator({
      activities,
      filters,
      userId,
      calculationType: this.getUserPerformanceCalculationType(user),
      currency: userCurrency,
      subscriptionType: user?.subscription?.type
    });

    const { historicalData } = await portfolioCalculator.getSnapshot();

    const items = historicalData.filter((historicalDataItem) => {
      const parsedDate = parseDate(historicalDataItem.date);

      if (!parsedDate) {
        return false;
      }

      const date = resetHours(parsedDate);

      return (
        isAfter(date, resetHours(startDate)) &&
        !isAfter(date, resetHours(endDate))
      );
    });

    let investments: InvestmentItem[];

    if (groupBy) {
      investments = portfolioCalculator.getInvestmentsByGroup({
        groupBy,
        data: items
      });
    } else {
      investments = items.map(({ date, investmentValueWithCurrencyEffect }) => {
        return {
          date,
          investment: investmentValueWithCurrencyEffect ?? 0
        };
      });
    }

    let streaks: PortfolioInvestmentsResponse['streaks'] = {
      currentStreak: 0,
      longestStreak: 0
    };

    if (savingsRate) {
      streaks = this.getStreaks({
        investments,
        savingsRate: groupBy === 'year' ? 12 * savingsRate : savingsRate
      });
    }

    return {
      investments,
      savingsRate,
      streaks
    };
  }

  public async getDetails({
    dateRange = DEFAULT_DATE_RANGE,
    filters,
    includeAllHoldings = false,
    withHiddenCash = false,
    user: userFromCaller,
    userId,
    withExcludedAccounts = false,
    withMarkets = false,
    withSummary = false
  }: {
    dateRange?: DateRange;
    filters?: Filter[];
    includeAllHoldings?: boolean;
    withHiddenCash?: boolean;
    user?: UserWithSettings | null;
    userId: string;
    withExcludedAccounts?: boolean;
    withMarkets?: boolean;
    withSummary?: boolean;
  }): Promise<PortfolioDetails & { hasErrors: boolean }> {
    const user =
      userFromCaller ?? (await this.userService.user({ id: userId }));
    const userCurrency = this.getUserCurrency(user);

    const emergencyFund = new Big(
      (user?.settings?.settings as UserSettings)?.emergencyFund ?? 0
    );

    const portfolioSnapshotFilters = filters?.filter(({ type }) => {
      return type !== 'HOLDING_TYPE';
    });

    const { activities } =
      await this.activitiesService.getActivitiesForPortfolioCalculator({
        userCurrency,
        userId,
        filters: portfolioSnapshotFilters,
        withCash: true,
        withHiddenCash
      });

    const portfolioCalculator = this.calculatorFactory.createCalculator({
      withHiddenCash,
      activities,
      userId,
      calculationType: this.getUserPerformanceCalculationType(user),
      currency: userCurrency,
      filters: portfolioSnapshotFilters,
      subscriptionType: user?.subscription?.type
    });

    const { createdAt, currentValueInBaseCurrency, hasErrors, positions } =
      await portfolioCalculator.getSnapshot();

    const cashDetails = await this.accountService.getCashDetails({
      allowMissingRate: true,
      filters,
      userId,
      withHiddenCash,
      currency: userCurrency
    });

    const holdings: PortfolioDetails['holdings'] = [];

    const {
      HOLDING_TYPE: [filterByHoldingType] = [],
      TAG: [filterByTag] = []
    } = groupBy(filters, ({ type }) => {
      return type;
    });

    const isFilteredByClosedHoldings = filterByHoldingType?.id === 'CLOSED';

    let filteredValueInBaseCurrency = currentValueInBaseCurrency;

    const assetProfileIdentifiers = positions.map(({ dataSource, symbol }) => {
      return {
        dataSource,
        symbol
      };
    });

    const symbolProfiles = await this.symbolProfileService.getSymbolProfiles(
      assetProfileIdentifiers
    );

    const cashSymbolProfiles = this.getCashSymbolProfiles(cashDetails);
    symbolProfiles.push(...cashSymbolProfiles);

    const symbolProfileMap: {
      [assetProfileIdentifier: string]: EnhancedAssetProfile;
    } = {};

    for (const symbolProfile of symbolProfiles) {
      symbolProfileMap[
        getAssetProfileIdentifier({
          dataSource: symbolProfile.dataSource,
          symbol: symbolProfile.symbol
        })
      ] = symbolProfile;
    }

    const portfolioItemsNow: {
      [assetProfileIdentifier: string]: PortfolioSnapshotHolding;
    } = {};

    for (const position of positions) {
      portfolioItemsNow[getAssetProfileIdentifier(position)] = position;
    }

    for (const {
      activitiesCount,
      dataSource,
      dateOfFirstActivity,
      dividend,
      grossPerformance,
      grossPerformanceWithCurrencyEffect,
      grossPerformancePercentage,
      grossPerformancePercentageWithCurrencyEffect,
      hasMissingExchangeRate,
      investment,
      marketPrice,
      netPerformance,
      netPerformancePercentage,
      netPerformancePercentageWithCurrencyEffectMap,
      netPerformanceWithCurrencyEffectMap,
      quantity,
      symbol,
      tags,
      valueInBaseCurrency
    } of positions) {
      if (!includeAllHoldings) {
        if (isFilteredByClosedHoldings && !quantity.eq(0)) {
          // Ignore positions with a quantity
          continue;
        }

        if (!isFilteredByClosedHoldings && quantity.eq(0)) {
          // Ignore positions without any quantity
          continue;
        }
      }

      const assetProfile =
        symbolProfileMap[getAssetProfileIdentifier({ dataSource, symbol })];

      if (!assetProfile) {
        this.logger.warn(
          `Asset profile not found for ${symbol} (${dataSource})`
        );

        continue;
      }

      let markets: PortfolioPosition['markets'];
      let marketsAdvanced: PortfolioPosition['marketsAdvanced'];

      if (withMarkets) {
        ({ markets, marketsAdvanced } = this.getMarkets({
          assetProfile
        }));
      }

      holdings.push({
        returnTimeBasis:
          this.getUserPerformanceCalculationType(user) ===
          PerformanceCalculationType.MWR
            ? 'ANNUALIZED'
            : 'PERIOD',
        activitiesCount,
        markets,
        marketsAdvanced,
        marketPrice,
        tags,
        allocationInPercentage: filteredValueInBaseCurrency.eq(0)
          ? 0
          : valueInBaseCurrency.div(filteredValueInBaseCurrency).toNumber(),
        assetProfile: {
          assetClass: assetProfile.assetClass,
          assetSubClass: assetProfile.assetSubClass,
          countries: assetProfile.countries,
          currency: assetProfile.currency,
          dataSource: assetProfile.dataSource,
          holdings: assetProfile.holdings.map(
            ({ allocationInPercentage, name }) => {
              return {
                allocationInPercentage,
                name,
                valueInBaseCurrency: valueInBaseCurrency
                  .mul(allocationInPercentage)
                  .toNumber()
              };
            }
          ),
          isin: assetProfile.isin,
          name: assetProfile.name,
          sectors: assetProfile.sectors,
          symbol: assetProfile.symbol,
          url: assetProfile.url
        },
        dateOfFirstActivity: parseDate(dateOfFirstActivity),
        dividend: dividend?.toNumber() ?? 0,
        grossPerformance: grossPerformance?.toNumber() ?? 0,
        grossPerformancePercent: grossPerformancePercentage?.toNumber() ?? 0,
        grossPerformancePercentWithCurrencyEffect:
          grossPerformancePercentageWithCurrencyEffect?.toNumber() ?? 0,
        grossPerformanceWithCurrencyEffect:
          grossPerformanceWithCurrencyEffect?.toNumber() ?? 0,
        investment: investment.toNumber(),
        netPerformance: netPerformance?.toNumber() ?? 0,
        netPerformancePercent: netPerformancePercentage?.toNumber() ?? 0,
        netPerformancePercentWithCurrencyEffect:
          netPerformancePercentageWithCurrencyEffectMap?.[
            dateRange
          ]?.toNumber() ?? 0,
        netPerformanceWithCurrencyEffect:
          netPerformanceWithCurrencyEffectMap?.[dateRange]?.toNumber() ?? 0,
        quantity: quantity.toNumber(),
        valueInBaseCurrency: hasMissingExchangeRate
          ? undefined
          : valueInBaseCurrency.toNumber()
      });
    }

    const { accounts, platforms } = await this.getValueOfAccountsAndPlatforms({
      activities,
      filters,
      portfolioItemsNow,
      userCurrency,
      userId,
      withExcludedAccounts
    });

    if (filters?.length === 1 && filterByTag?.id === TAG_ID_EMERGENCY_FUND) {
      const emergencyFundCashPositions = this.getCashPositions({
        cashDetails,
        userCurrency,
        value: filteredValueInBaseCurrency
      });

      const emergencyFundInCash = emergencyFund
        .minus(
          this.getEmergencyFundHoldingsValueInBaseCurrency({
            holdings
          })
        )
        .toNumber();

      filteredValueInBaseCurrency = emergencyFund;

      accounts[UNKNOWN_KEY] = {
        balance: 0,
        currency: userCurrency,
        name: UNKNOWN_KEY,
        valueInBaseCurrency: emergencyFundInCash
      };

      const emergencyFundCashHolding = {
        ...emergencyFundCashPositions[userCurrency],
        investment: emergencyFundInCash,
        valueInBaseCurrency: emergencyFundInCash
      };

      const emergencyFundCashHoldingAssetProfileIdentifier =
        getAssetProfileIdentifier(emergencyFundCashHolding.assetProfile);

      const indexOfEmergencyFundCashHolding = holdings.findIndex(
        ({ assetProfile }) => {
          return (
            getAssetProfileIdentifier(assetProfile) ===
            emergencyFundCashHoldingAssetProfileIdentifier
          );
        }
      );

      if (indexOfEmergencyFundCashHolding >= 0) {
        holdings[indexOfEmergencyFundCashHolding] = emergencyFundCashHolding;
      } else {
        holdings.push(emergencyFundCashHolding);
      }
    }

    let markets: PortfolioDetails['markets'];
    let marketsAdvanced: PortfolioDetails['marketsAdvanced'];

    if (withMarkets) {
      ({ markets, marketsAdvanced } = this.getAggregatedMarkets(holdings));
    }

    let summary: PortfolioSummary | undefined;

    if (withSummary) {
      summary = await this.getSummary({
        filteredValueInBaseCurrency,
        portfolioCalculator,
        userCurrency,
        userId,
        balanceInBaseCurrency: cashDetails.balanceInBaseCurrency,
        emergencyFundHoldingsValueInBaseCurrency:
          this.getEmergencyFundHoldingsValueInBaseCurrency({
            holdings
          }),
        hasCashErrors: Boolean(cashDetails.hasErrors)
      });
    }

    return {
      accounts,
      createdAt,
      hasErrors:
        hasErrors ||
        Boolean(cashDetails.hasErrors) ||
        Object.values(accounts).some(
          (account) => account.hasMissingExchangeRate
        ) ||
        (summary !== undefined && summary.cash === undefined),
      holdings,
      markets,
      marketsAdvanced,
      platforms,
      summary
    };
  }

  public async getHolding({
    dataSource,
    symbol,
    userId,
    withExcludedActivities = false
  }: {
    userId: string;
    withExcludedActivities?: boolean;
  } & AssetProfileIdentifier): Promise<PortfolioHoldingResponse | undefined> {
    const user = await this.userService.user({ id: userId });
    const userCurrency = this.getUserCurrency(user);

    const holdingFilters: Filter[] = [
      { id: dataSource, type: 'DATA_SOURCE' },
      { id: symbol, type: 'SYMBOL' }
    ];

    let { activities } =
      await this.activitiesService.getActivitiesForPortfolioCalculator({
        userCurrency,
        userId
      });

    let hasActivitiesOfHolding = activities.some(({ assetProfile }) => {
      return (
        assetProfile.dataSource === dataSource && assetProfile.symbol === symbol
      );
    });

    const isExcludedHolding = withExcludedActivities && !hasActivitiesOfHolding;

    if (isExcludedHolding) {
      ({ activities } =
        await this.activitiesService.getActivitiesForPortfolioCalculator({
          userCurrency,
          userId,
          filters: holdingFilters,
          withExcludedAccountsAndActivities: true
        }));

      hasActivitiesOfHolding = activities.length > 0;
    }

    if (!hasActivitiesOfHolding) {
      return undefined;
    }

    const [symbolProfile] = await this.symbolProfileService.getSymbolProfiles([
      { dataSource, symbol }
    ]);

    const assetProfile: PortfolioHoldingResponse['assetProfile'] =
      symbolProfile ?? {
        dataSource,
        symbol,
        assetClass: AssetClass.LIQUIDITY,
        assetSubClass: AssetSubClass.CASH,
        countries: [],
        currency: symbol,
        name: symbol,
        sectors: []
      };

    const portfolioCalculator = this.calculatorFactory.createCalculator({
      activities,
      userId,
      calculationType: this.getUserPerformanceCalculationType(user),
      currency: userCurrency,
      filters: isExcludedHolding ? holdingFilters : undefined,
      usePortfolioSnapshotCache: !isExcludedHolding,
      subscriptionType: user?.subscription?.type
    });

    const holdingBalancesByDate =
      portfolioCalculator.getHoldingBalancesByDate();

    const { positions } = await portfolioCalculator.getSnapshot();

    const holding = positions.find((position) => {
      return position.dataSource === dataSource && position.symbol === symbol;
    });

    if (!holding) {
      return undefined;
    }

    const {
      activitiesCount,
      averagePrice,
      dateOfFirstActivity,
      dividendInBaseCurrency,
      dividendYieldPercent,
      dividendYieldPercentWithCurrencyEffect,
      feeInBaseCurrency,
      grossPerformance,
      taxInBaseCurrency,
      grossPerformancePercentage,
      grossPerformancePercentageWithCurrencyEffect,
      grossPerformanceWithCurrencyEffect,
      hasMissingExchangeRate,
      investmentWithCurrencyEffect,
      marketPrice,
      netPerformance,
      netPerformancePercentage,
      netPerformancePercentageWithCurrencyEffectMap,
      netPerformanceWithCurrencyEffectMap,
      quantity,
      tags,
      valueInBaseCurrency
    } = holding;

    const activitiesOfHolding = activities.filter((activity) => {
      return (
        activity.assetProfile.dataSource === dataSource &&
        activity.assetProfile.symbol === symbol
      );
    });

    const historicalData = await this.dataProviderService.getHistorical({
      assetProfileIdentifiers: [{ dataSource, symbol }],
      from: parseISO(dateOfFirstActivity, { in: utc }),
      to: new Date()
    });

    const [firstActivity] = activitiesOfHolding;
    const referenceUnitPrice =
      firstActivity?.unitPriceInAssetProfileCurrency ?? marketPrice;

    const historicalDataArray: HistoricalDataItem[] = [];
    let marketPriceMax = Math.max(referenceUnitPrice, marketPrice);
    let marketPriceMaxDate =
      marketPrice > referenceUnitPrice
        ? new Date()
        : (firstActivity?.date ?? new Date());
    let marketPriceMin = Math.min(referenceUnitPrice, marketPrice);

    const historicalDataItems =
      historicalData[getAssetProfileIdentifier({ dataSource, symbol })];

    if (historicalDataItems) {
      let j = -1;
      for (const [date, { marketPrice }] of Object.entries(
        historicalDataItems
      )) {
        const parsedDate = parseDate(date);

        while (j + 1 < holdingBalancesByDate.length) {
          const nextBalanceDate = parseDate(holdingBalancesByDate[j + 1].date);

          if (
            !nextBalanceDate ||
            !parsedDate ||
            isAfter(nextBalanceDate, parsedDate)
          ) {
            break;
          }

          j++;
        }

        let currentAveragePrice = 0;
        let currentQuantity = 0;

        const holdingBalance = holdingBalancesByDate[j]?.holdings.find(
          ({ symbol: holdingBalanceSymbol }) => {
            return holdingBalanceSymbol === symbol;
          }
        );

        if (holdingBalance) {
          currentAveragePrice = holdingBalance.averagePrice.toNumber();
          currentQuantity = holdingBalance.quantity.toNumber();
        }

        historicalDataArray.push({
          date,
          averagePrice: currentAveragePrice,
          marketPrice:
            historicalDataArray.length > 0 ? marketPrice : currentAveragePrice,
          quantity: currentQuantity
        });

        if (marketPrice > marketPriceMax) {
          marketPriceMax = marketPrice;
          marketPriceMaxDate = parseISO(date);
        }
        marketPriceMin = Math.min(
          marketPrice ?? Number.MAX_SAFE_INTEGER,
          marketPriceMin
        );
      }
    } else {
      // Add historical entry for buy date, if no historical data available
      historicalDataArray.push({
        averagePrice: referenceUnitPrice,
        date: dateOfFirstActivity,
        marketPrice: referenceUnitPrice,
        quantity: firstActivity?.quantity ?? quantity.toNumber()
      });
    }

    const performancePercent =
      this.benchmarkService.calculateChangeInPercentage(
        marketPriceMax,
        marketPrice
      );

    return {
      returnTimeBasis:
        this.getUserPerformanceCalculationType(user) ===
        PerformanceCalculationType.MWR
          ? 'ANNUALIZED'
          : 'PERIOD',
      activitiesCount,
      dateOfFirstActivity,
      marketPrice,
      marketPriceMax,
      marketPriceMin,
      assetProfile: {
        assetClass: assetProfile.assetClass,
        assetSubClass: assetProfile.assetSubClass,
        countries: assetProfile.countries,
        currency: assetProfile.currency,
        dataSource: assetProfile.dataSource,
        isin: assetProfile.isin,
        name: assetProfile.name,
        sectors: assetProfile.sectors,
        symbol: assetProfile.symbol,
        userId: assetProfile.userId
      },
      averagePrice: averagePrice.toNumber(),
      dataProviderInfo: this.dataProviderService
        .getDataProvider(dataSource)
        .getDataProviderInfo(),
      dividendInBaseCurrency: hasMissingExchangeRate
        ? undefined
        : dividendInBaseCurrency.toNumber(),
      dividendYieldPercent: hasMissingExchangeRate
        ? undefined
        : dividendYieldPercent.toNumber(),
      dividendYieldPercentWithCurrencyEffect: hasMissingExchangeRate
        ? undefined
        : dividendYieldPercentWithCurrencyEffect.toNumber(),
      feeInBaseCurrency: hasMissingExchangeRate
        ? undefined
        : feeInBaseCurrency.toNumber(),
      taxInBaseCurrency: hasMissingExchangeRate
        ? undefined
        : taxInBaseCurrency.toNumber(),
      ...(hasMissingExchangeRate ? { hasMissingExchangeRate: true } : {}),
      grossPerformance: hasMissingExchangeRate
        ? undefined
        : grossPerformance?.toNumber(),
      grossPerformancePercent: hasMissingExchangeRate
        ? undefined
        : grossPerformancePercentage?.toNumber(),
      grossPerformancePercentWithCurrencyEffect: hasMissingExchangeRate
        ? undefined
        : grossPerformancePercentageWithCurrencyEffect?.toNumber(),
      grossPerformanceWithCurrencyEffect: hasMissingExchangeRate
        ? undefined
        : grossPerformanceWithCurrencyEffect?.toNumber(),
      historicalData: historicalDataArray,
      investmentInBaseCurrencyWithCurrencyEffect: hasMissingExchangeRate
        ? undefined
        : investmentWithCurrencyEffect?.toNumber(),
      netPerformance: hasMissingExchangeRate
        ? undefined
        : netPerformance?.toNumber(),
      netPerformancePercent: hasMissingExchangeRate
        ? undefined
        : netPerformancePercentage?.toNumber(),
      netPerformancePercentWithCurrencyEffect: hasMissingExchangeRate
        ? undefined
        : netPerformancePercentageWithCurrencyEffectMap?.['max']?.toNumber(),
      netPerformanceWithCurrencyEffect: hasMissingExchangeRate
        ? undefined
        : netPerformanceWithCurrencyEffectMap?.['max']?.toNumber(),
      performances: {
        allTimeHigh: {
          performancePercent,
          date: marketPriceMaxDate
        }
      },
      quantity: quantity.toNumber(),
      tags: tags ?? [],
      value: hasMissingExchangeRate ? undefined : valueInBaseCurrency.toNumber()
    };
  }

  /** Calculate period returns using the same calculator as portfolio/performance.
   * Each interval includes the previous calendar day as its baseline.
   * Unsupported methodologies and incomplete history yield no percentage.
   */
  public async getCalendarPerformancePercentages({
    periods,
    userId
  }: {
    periods: { startDate: string; endDate: string }[];
    userId: string;
  }): Promise<{ startDate: string; endDate: string; percentage?: number }[]> {
    if (
      !Array.isArray(periods) ||
      periods.length === 0 ||
      periods.length > 55
    ) {
      throw new BadRequestException('Invalid calendar periods');
    }
    // Browser-local "today" may be one calendar day ahead of UTC near
    // midnight. Allow that single-day rollover; the calculator still
    // returns no result when the requested closing snapshot is absent.
    const latestAllowedDate = new Date(Date.now() + 86400000)
      .toISOString()
      .slice(0, 10);
    const parseKey = (key: string) => {
      const date = new Date(`${key}T00:00:00.000Z`);
      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== key
      ) {
        throw new BadRequestException('Invalid calendar date');
      }
      return date;
    };

    for (const { startDate, endDate } of periods) {
      const start = parseKey(startDate);
      const end = parseKey(endDate);
      if (
        start > end ||
        (end.getTime() - start.getTime()) / 86400000 > 366 ||
        endDate > latestAllowedDate
      ) {
        throw new BadRequestException('Invalid calendar period');
      }
    }

    const earliest = periods.reduce(
      (date, period) => (period.startDate < date ? period.startDate : date),
      periods[0].startDate
    );
    const latest = periods.reduce(
      (date, period) => (period.endDate > date ? period.endDate : date),
      periods[0].endDate
    );
    if (
      (parseKey(latest).getTime() - parseKey(earliest).getTime()) / 86400000 >
      366
    ) {
      throw new BadRequestException('Calendar request exceeds one year');
    }

    const unavailable = () =>
      periods.map(({ startDate, endDate }) => ({ startDate, endDate }));
    const user = await this.userService.user({ id: userId });
    const calculationType = this.getUserPerformanceCalculationType(user);

    if (
      ![
        PerformanceCalculationType.ROI,
        PerformanceCalculationType.ROAI,
        PerformanceCalculationType.TWR,
        PerformanceCalculationType.MWR
      ].includes(calculationType)
    ) {
      return unavailable();
    }

    const userCurrency = this.getUserCurrency(user);

    if (calculationType === PerformanceCalculationType.MWR) {
      const financial =
        await this.dailyNavOrchestratorService.calculateFinancialPerformance({
          userId,
          baseCurrency: userCurrency,
          startDate: earliest,
          endDate: latest
        });

      const calendar = calculatePortfolioMwrCalendar(financial, periods);

      if (calendar.status === 'HANDLED') {
        return calendar.periods;
      }
    }

    const [accountBalanceItems, { activities }] = await Promise.all([
      this.accountBalanceService.getAccountBalanceItems({
        userId,
        userCurrency
      }),
      this.activitiesService.getActivitiesForPortfolioCalculator({
        userId,
        userCurrency
      })
    ]);
    if (accountBalanceItems.length === 0 && activities.length === 0) {
      return unavailable();
    }

    const calculator = this.calculatorFactory.createCalculator({
      accountBalanceItems,
      activities,
      userId,
      calculationType,
      currency: userCurrency,
      subscriptionType: user?.subscription?.type
    });
    const snapshot = await calculator.getSnapshot();
    if (snapshot.hasErrors) {
      return unavailable();
    }
    const availableDates = new Set(
      snapshot.historicalData.map(({ date }) => date)
    );
    const results: {
      startDate: string;
      endDate: string;
      percentage?: number;
    }[] = [];

    const toCalculatorDate = (key: string): Date => {
      const date = parseKey(key);
      const localDate = new Date(0);

      localDate.setFullYear(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate()
      );
      localDate.setHours(0, 0, 0, 0);

      return localDate;
    };

    for (const { startDate, endDate } of periods) {
      const baselineDate = new Date(`${startDate}T00:00:00.000Z`);
      baselineDate.setUTCDate(baselineDate.getUTCDate() - 1);
      const baselineKey = baselineDate.toISOString().slice(0, 10);
      if (!availableDates.has(baselineKey) || !availableDates.has(endDate)) {
        results.push({ startDate, endDate });
        continue;
      }

      if (calculationType === PerformanceCalculationType.MWR) {
        const value =
          calculator instanceof MwrPortfolioCalculator
            ? await calculator.getCalendarPeriodReturn({
                baselineDate: baselineKey,
                endDate
              })
            : undefined;

        results.push(
          typeof value === 'number' && Number.isFinite(value)
            ? { startDate, endDate, percentage: value * 100 }
            : { startDate, endDate }
        );

        continue;
      }

      const { chart } = await calculator.getPerformance({
        start: toCalculatorDate(baselineKey),
        end: toCalculatorDate(endDate)
      });
      const last = chart.at(-1);
      const value = last?.netPerformanceInPercentageWithCurrencyEffect;
      if (
        chart.length >= 2 &&
        last?.date === endDate &&
        typeof value === 'number' &&
        Number.isFinite(value)
      ) {
        results.push({ startDate, endDate, percentage: value * 100 });
      } else {
        results.push({ startDate, endDate });
      }
    }
    return results;
  }

  public async getPerformance(
    request: PortfolioPerformanceRequest
  ): Promise<PortfolioPerformanceResponse> {
    return (await this.calculatePerformance(request)).response;
  }

  private async calculatePerformance({
    dateRange = DEFAULT_DATE_RANGE,
    filters,
    groupBy,
    userId
  }: PortfolioPerformanceRequest): Promise<PortfolioPerformanceCalculation> {
    const user = await this.userService.user({ id: userId });
    const userCurrency = this.getUserCurrency(user);
    const isMwrPerformance =
      this.getUserPerformanceCalculationType(user) ===
      PerformanceCalculationType.MWR;
    let calculationMode: 'PATRIMONIAL' | 'LEGACY' | 'UNAVAILABLE' =
      isMwrPerformance ? 'UNAVAILABLE' : 'LEGACY';
    let returnTimeBasis: 'PERIOD' | 'ANNUALIZED' | 'UNAVAILABLE' =
      isMwrPerformance ? 'UNAVAILABLE' : 'PERIOD';
    let mwrAnnualized: PortfolioPerformanceCalculation['mwrAnnualized'] =
      isMwrPerformance
        ? { withoutCurrencyEffect: null, withCurrencyEffect: null }
        : undefined;

    const [accountBalanceItems, { activities }] = await Promise.all([
      this.accountBalanceService.getAccountBalanceItems({
        filters,
        userId,
        withHiddenCash: true,
        userCurrency
      }),
      this.activitiesService.getActivitiesForPortfolioCalculator({
        filters,
        userCurrency,
        userId,
        withCash: true,
        withHiddenCash: true
      })
    ]);

    if (accountBalanceItems.length === 0 && activities.length === 0) {
      return {
        mwrAnnualized,
        response: {
          chart: [],
          dateOfFirstActivity: undefined,
          hasErrors: false,
          performance: {
            calculationMode,
            returnTimeBasis,
            currentNetWorth: 0,
            totalCashInBaseCurrency: 0,
            currentValueInBaseCurrency: 0,
            dividendInBaseCurrency: 0,
            dividendPercentageWithCurrencyEffect: 0,
            netPerformance: 0,
            netPerformancePercentage: isMwrPerformance ? null : 0,
            netPerformancePercentageWithCurrencyEffect: isMwrPerformance
              ? null
              : 0,
            netPerformanceWithCurrencyEffect: 0,
            totalInvestment: 0,
            totalInvestmentValueWithCurrencyEffect: 0
          }
        }
      };
    }

    const portfolioCalculator = this.calculatorFactory.createCalculator({
      withHiddenCash: true,
      accountBalanceItems,
      activities,
      filters,
      userId,
      calculationType: this.getUserPerformanceCalculationType(user),
      currency: userCurrency,
      subscriptionType: user?.subscription?.type
    });

    const { errors, hasErrors, historicalData } =
      await portfolioCalculator.getSnapshot();

    const { endDate, startDate } = getIntervalFromDateRange({ dateRange });

    let { chart: chartOfDateRange } = await portfolioCalculator.getPerformance({
      end: endDate,
      start: startDate
    });

    const toCivilKey = (date: Date): string => {
      const year = String(date.getFullYear()).padStart(4, '0');
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');

      return `${year}-${month}-${day}`;
    };

    let requestedMwrBaseline =
      dateRange === 'max' ? chartOfDateRange[0]?.date : toCivilKey(startDate);

    if (isMwrPerformance && dateRange === 'max' && requestedMwrBaseline) {
      const inceptionCandidates: string[] = [];

      for (const { date } of accountBalanceItems) {
        if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
          inceptionCandidates.push(date);
        }
      }

      for (const { date } of activities) {
        if (date instanceof Date && Number.isFinite(date.getTime())) {
          inceptionCandidates.push(
            toCivilKey(normalizeActivityAccountingDate(date))
          );
        }
      }

      const inceptionDate = inceptionCandidates.sort()[0];

      if (inceptionDate) {
        const opening = new Date(`${inceptionDate}T00:00:00.000Z`);

        opening.setUTCDate(opening.getUTCDate() - 1);

        const inceptionBaseline = opening.toISOString().slice(0, 10);

        if (inceptionBaseline < requestedMwrBaseline) {
          requestedMwrBaseline = inceptionBaseline;
        }
      }
    }

    let patrimonialMwrHandled = false;
    let financialSession: DailyNavFinancialSession | undefined;

    if (
      this.getUserPerformanceCalculationType(user) ===
        PerformanceCalculationType.MWR &&
      chartOfDateRange.length > 0
    ) {
      const perimeter = resolvePortfolioMwrRequest(filters);

      const unavailable = () => {
        chartOfDateRange = chartOfDateRange.map((item) => ({
          ...item,
          netPerformanceInPercentage: null,
          netPerformanceInPercentageWithCurrencyEffect: null
        }));

        patrimonialMwrHandled = true;
      };

      if (perimeter.status !== 'SUPPORTED') {
        unavailable();
      } else {
        const firstDate = requestedMwrBaseline!;
        const lastDate = chartOfDateRange.at(-1)!.date;

        // Preserve the existing chart's accounting interval.
        // Its first observation is the opening valuation.
        const first = new Date(`${firstDate}T00:00:00.000Z`);

        first.setUTCDate(first.getUTCDate() + 1);

        const financialStartDate = first.toISOString().slice(0, 10);

        if (financialStartDate > lastDate) {
          unavailable();
        } else {
          const financialRequest = {
            userId,
            baseCurrency: userCurrency,
            startDate: financialStartDate,
            endDate: lastDate,
            accountIds: perimeter.accountIds,
            includeCurrencyData: true
          };

          if (groupBy === 'year') {
            financialSession =
              await this.dailyNavOrchestratorService.createFinancialSession(
                financialRequest
              );
          }

          const financial = financialSession
            ? financialSession.calculate(financialStartDate, lastDate)
            : await this.dailyNavOrchestratorService.calculateFinancialPerformance(
                financialRequest
              );

          calculationMode =
            financial.mwrPerimeter.status === 'CERTIFIED'
              ? 'PATRIMONIAL'
              : financial.mwrPerimeter.status === 'LEGACY'
                ? 'LEGACY'
                : 'UNAVAILABLE';
          returnTimeBasis =
            calculationMode === 'PATRIMONIAL'
              ? 'PERIOD'
              : calculationMode === 'LEGACY'
                ? 'ANNUALIZED'
                : 'UNAVAILABLE';
          const result = calculatePortfolioMwrDualChart(
            financial,
            chartOfDateRange
              .filter(({ date }) => date >= financialStartDate)
              .map(({ date }) => date)
          );

          if (result.status === 'HANDLED') {
            patrimonialMwrHandled = true;

            const points = new Map(
              result.points.map((point) => [point.date, point])
            );
            const terminalPoint = points.get(lastDate);
            mwrAnnualized = {
              withoutCurrencyEffect:
                terminalPoint?.annualizedWithoutCurrencyEffect ?? null,
              withCurrencyEffect:
                terminalPoint?.annualizedWithCurrencyEffect ?? null
            };

            chartOfDateRange = chartOfDateRange.map((item) => {
              const point = points.get(item.date);

              return {
                ...item,
                netPerformanceInPercentage:
                  item.date < financialStartDate
                    ? null
                    : (point?.withoutCurrencyEffect ?? null),
                netPerformanceInPercentageWithCurrencyEffect:
                  item.date < financialStartDate
                    ? null
                    : (point?.withCurrencyEffect ?? null)
              };
            });
          }
        }
      }
    }

    // An expired portfolio snapshot can end before the date range until its
    // computation in the background is complete. In this case, the performance
    // in the date range is not known, but the latest values are available.
    const latestHistoricalDataItem = historicalData.at(-1);
    const latestHistoricalDataItemDate = latestHistoricalDataItem
      ? parseDate(latestHistoricalDataItem.date)
      : undefined;

    const latestValues =
      latestHistoricalDataItem &&
      latestHistoricalDataItemDate &&
      isBefore(latestHistoricalDataItemDate, startDate)
        ? latestHistoricalDataItem
        : undefined;

    const {
      dividendInBaseCurrency = 0,
      dividendInPercentageWithCurrencyEffect = 0,
      netPerformance = 0,
      netPerformanceInPercentage = isMwrPerformance ? null : 0,
      netPerformanceInPercentageWithCurrencyEffect = isMwrPerformance
        ? null
        : 0,
      netPerformanceWithCurrencyEffect = 0,
      netWorth,
      totalCashInBaseCurrency,
      totalInvestment = 0,
      totalInvestmentValueWithCurrencyEffect = 0,
      valueWithCurrencyEffect = 0
    } = chartOfDateRange?.at(-1) ?? {
      dividendInBaseCurrency: 0,
      dividendInPercentageWithCurrencyEffect: 0,
      netPerformance: 0,
      netPerformanceInPercentage: isMwrPerformance ? null : 0,
      netPerformanceInPercentageWithCurrencyEffect: isMwrPerformance ? null : 0,
      netPerformanceWithCurrencyEffect: 0,
      netWorth: latestValues?.netWorth ?? 0,
      totalInvestment: latestValues?.totalInvestment ?? 0,
      totalInvestmentValueWithCurrencyEffect:
        latestValues?.totalInvestmentValueWithCurrencyEffect ?? 0,
      valueWithCurrencyEffect: latestValues?.valueWithCurrencyEffect ?? 0
    };

    // The legacy MWR calculator returns XIRR, not a period return.
    if (isMwrPerformance && !patrimonialMwrHandled) {
      mwrAnnualized = {
        withoutCurrencyEffect: netPerformanceInPercentage,
        withCurrencyEffect: netPerformanceInPercentageWithCurrencyEffect
      };
    }

    const annualGroupingInput =
      patrimonialMwrHandled &&
      requestedMwrBaseline &&
      chartOfDateRange.length > 0 &&
      chartOfDateRange[0].date > requestedMwrBaseline
        ? [{ date: requestedMwrBaseline }, ...chartOfDateRange]
        : chartOfDateRange;

    let chart =
      groupBy === 'year'
        ? await this.getPerformanceByYear({
            chartOfDateRange: annualGroupingInput,
            endDate,
            portfolioCalculator,
            startDate
          })
        : chartOfDateRange;

    if (groupBy === 'year' && patrimonialMwrHandled) {
      const perimeter = resolvePortfolioMwrRequest(filters);
      const annualMwrChart: HistoricalDataItem[] = [];

      const openingDate = requestedMwrBaseline;
      const closingDate = chartOfDateRange.at(-1)?.date;

      for (const item of chart) {
        const annualItem = {
          ...item,
          netPerformanceInPercentage: null as number | null,
          netPerformanceInPercentageWithCurrencyEffect: null as number | null
        };

        if (perimeter.status !== 'SUPPORTED' || !openingDate || !closingDate) {
          annualMwrChart.push(annualItem);
          continue;
        }

        const year = item.date.substring(0, 4);
        const firstDayOfYear = `${year}-01-01`;
        const lastDayOfYear = `${year}-12-31`;

        const first = new Date(`${openingDate}T00:00:00.000Z`);

        first.setUTCDate(first.getUTCDate() + 1);

        const firstMeasuredDate = first.toISOString().slice(0, 10);

        const annualStartDate =
          firstMeasuredDate > firstDayOfYear
            ? firstMeasuredDate
            : firstDayOfYear;

        const annualEndDate =
          closingDate < lastDayOfYear ? closingDate : lastDayOfYear;

        if (annualStartDate <= annualEndDate) {
          if (!financialSession) {
            throw new Error('Missing annual MWR financial session');
          }

          const financial = financialSession.calculate(
            annualStartDate,
            annualEndDate
          );

          const result = calculatePortfolioMwrDualChart(financial, [
            annualEndDate
          ]);

          if (result.status === 'HANDLED') {
            const point = result.points[0];

            annualItem.netPerformanceInPercentage =
              point?.withoutCurrencyEffect ?? null;

            annualItem.netPerformanceInPercentageWithCurrencyEffect =
              point?.withCurrencyEffect ?? null;
          }
        }

        annualMwrChart.push(annualItem);
      }

      chart = annualMwrChart;
    }

    return {
      mwrAnnualized,
      response: {
        chart,
        errors,
        hasErrors,
        dateOfFirstActivity: parseDate(historicalData[0]?.date),
        performance: {
          calculationMode,
          returnTimeBasis,
          dividendInBaseCurrency,
          netPerformance,
          netPerformanceWithCurrencyEffect,
          totalInvestment,
          totalInvestmentValueWithCurrencyEffect,
          currentNetWorth: netWorth,
          totalCashInBaseCurrency: totalCashInBaseCurrency ?? 0,
          currentValueInBaseCurrency: valueWithCurrencyEffect,
          dividendPercentageWithCurrencyEffect:
            dividendInPercentageWithCurrencyEffect,
          netPerformancePercentage: netPerformanceInPercentage,
          netPerformancePercentageWithCurrencyEffect:
            netPerformanceInPercentageWithCurrencyEffect
        }
      }
    };
  }

  public async getReport({
    userId
  }: {
    userId: string;
  }): Promise<PortfolioReportResponse> {
    const user = await this.userService.user({ id: userId });

    // The rules are evaluated against the portfolio of the (potentially
    // impersonated) user, while the translations follow the language of the
    // authenticated user
    const userSettings = resolveUserSettings({
      impersonationUserSettings: user?.settings?.settings as UserSettings,
      userSettings: this.request.user.settings.settings as UserSettings
    });

    const languageCode = userSettings.language ?? DEFAULT_LANGUAGE_CODE;

    const { accounts, holdings, markets, marketsAdvanced, summary } =
      await this.getDetails({
        user,
        userId,
        withMarkets: true,
        withSummary: true
      });

    const cashBalanceInBaseCurrency =
      summary?.cash === undefined
        ? undefined
        : new Big(summary.cash).plus(summary.emergencyFund.cash).toNumber();
    const hasUnvaluedEmergencyFundHoldings = holdings.some(
      ({ quantity, tags, valueInBaseCurrency }) =>
        quantity !== 0 &&
        valueInBaseCurrency === undefined &&
        tags?.some(({ id }) => id === TAG_ID_EMERGENCY_FUND)
    );

    const emergencyFundInBaseCurrency = userSettings.emergencyFund ?? 0;

    const emergencyFundHoldingsValueInBaseCurrency =
      this.getEmergencyFundHoldingsValueInBaseCurrency({ holdings });

    const totalEmergencyFundInBaseCurrency = this.getTotalEmergencyFund({
      emergencyFundHoldingsValueInBaseCurrency,
      userSettings
    }).toNumber();

    const hasOpenHoldings = holdings.length > 0;

    const marketsAdvancedTotalInBaseCurrency = getSum(
      Object.values(marketsAdvanced ?? {}).map(({ valueInBaseCurrency }) => {
        return new Big(valueInBaseCurrency ?? 0);
      })
    ).toNumber();

    const marketsTotalInBaseCurrency = getSum(
      Object.values(markets ?? {}).map(({ valueInBaseCurrency }) => {
        return new Big(valueInBaseCurrency ?? 0);
      })
    ).toNumber();

    const categories: PortfolioReportResponse['xRay']['categories'] = [
      {
        key: 'liquidity',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.liquidity.category'
        }),
        rules:
          summary?.cash === undefined
            ? undefined
            : await this.rulesService.evaluate(
                [
                  new BuyingPower({
                    languageCode,
                    buyingPower: summary.cash,
                    exchangeRateDataService: this.exchangeRateDataService,
                    i18nService: this.i18nService
                  })
                ],
                userSettings
              )
      },
      {
        key: 'emergencyFund',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.emergencyFund.category'
        }),
        rules: await this.rulesService.evaluate(
          [
            new EmergencyFundSetup({
              languageCode,
              emergencyFundInBaseCurrency: totalEmergencyFundInBaseCurrency,
              exchangeRateDataService: this.exchangeRateDataService,
              i18nService: this.i18nService
            }),
            // The coverage is only meaningful once an emergency fund has been
            // set up, either by an amount or by the tagged holdings
            ...(totalEmergencyFundInBaseCurrency > 0 &&
            cashBalanceInBaseCurrency !== undefined &&
            !hasUnvaluedEmergencyFundHoldings
              ? [
                  new EmergencyFundCoverage({
                    cashBalanceInBaseCurrency,
                    emergencyFundHoldingsValueInBaseCurrency,
                    emergencyFundInBaseCurrency,
                    languageCode,
                    exchangeRateDataService: this.exchangeRateDataService,
                    i18nService: this.i18nService
                  })
                ]
              : [])
          ],
          userSettings
        )
      },
      {
        key: 'currencyClusterRisk',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.currencyClusterRisk.category'
        }),
        rules: hasOpenHoldings
          ? await this.rulesService.evaluate(
              [
                new CurrencyClusterRiskBaseCurrencyCurrentInvestment({
                  holdings,
                  languageCode,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                }),
                new CurrencyClusterRiskCurrentInvestment({
                  holdings,
                  languageCode,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                })
              ],
              userSettings
            )
          : undefined
      },
      {
        key: 'assetClassClusterRisk',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.assetClassClusterRisk.category'
        }),
        rules: hasOpenHoldings
          ? await this.rulesService.evaluate(
              [
                new AssetClassClusterRiskEquity({
                  holdings,
                  languageCode,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                }),
                new AssetClassClusterRiskFixedIncome({
                  holdings,
                  languageCode,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                })
              ],
              userSettings
            )
          : undefined
      },
      {
        key: 'accountClusterRisk',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.accountClusterRisk.category'
        }),
        rules:
          (summary?.activityCount ?? 0) > 0
            ? await this.rulesService.evaluate(
                [
                  ...(Object.values(accounts).some(
                    (account) => account.hasMissingExchangeRate
                  )
                    ? []
                    : [
                        new AccountClusterRiskCurrentInvestment({
                          accounts,
                          languageCode,
                          exchangeRateDataService: this.exchangeRateDataService,
                          i18nService: this.i18nService
                        })
                      ]),
                  new AccountClusterRiskSingleAccount({
                    accounts,
                    languageCode,
                    exchangeRateDataService: this.exchangeRateDataService,
                    i18nService: this.i18nService
                  })
                ],
                userSettings
              )
            : undefined
      },
      {
        key: 'economicMarketClusterRisk',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.economicMarketClusterRisk.category'
        }),
        rules: hasOpenHoldings
          ? await this.rulesService.evaluate(
              [
                new EconomicMarketClusterRiskDevelopedMarkets({
                  languageCode,
                  currentValueInBaseCurrency: marketsTotalInBaseCurrency,
                  developedMarketsValueInBaseCurrency:
                    markets?.developedMarkets.valueInBaseCurrency ?? 0,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                }),
                new EconomicMarketClusterRiskEmergingMarkets({
                  languageCode,
                  currentValueInBaseCurrency: marketsTotalInBaseCurrency,
                  emergingMarketsValueInBaseCurrency:
                    markets?.emergingMarkets.valueInBaseCurrency ?? 0,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                })
              ],
              userSettings
            )
          : undefined
      },
      {
        key: 'regionalMarketClusterRisk',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.regionalMarketClusterRisk.category'
        }),
        rules: hasOpenHoldings
          ? await this.rulesService.evaluate(
              [
                new RegionalMarketClusterRiskAsiaPacific({
                  languageCode,
                  asiaPacificValueInBaseCurrency:
                    marketsAdvanced?.asiaPacific.valueInBaseCurrency ?? 0,
                  currentValueInBaseCurrency:
                    marketsAdvancedTotalInBaseCurrency,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                }),
                new RegionalMarketClusterRiskEmergingMarkets({
                  languageCode,
                  currentValueInBaseCurrency:
                    marketsAdvancedTotalInBaseCurrency,
                  emergingMarketsValueInBaseCurrency:
                    marketsAdvanced?.emergingMarkets.valueInBaseCurrency ?? 0,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                }),
                new RegionalMarketClusterRiskEurope({
                  languageCode,
                  currentValueInBaseCurrency:
                    marketsAdvancedTotalInBaseCurrency,
                  europeValueInBaseCurrency:
                    marketsAdvanced?.europe.valueInBaseCurrency ?? 0,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                }),
                new RegionalMarketClusterRiskJapan({
                  languageCode,
                  currentValueInBaseCurrency:
                    marketsAdvancedTotalInBaseCurrency,
                  japanValueInBaseCurrency:
                    marketsAdvanced?.japan.valueInBaseCurrency ?? 0,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                }),
                new RegionalMarketClusterRiskNorthAmerica({
                  languageCode,
                  currentValueInBaseCurrency:
                    marketsAdvancedTotalInBaseCurrency,
                  northAmericaValueInBaseCurrency:
                    marketsAdvanced?.northAmerica.valueInBaseCurrency ?? 0,
                  exchangeRateDataService: this.exchangeRateDataService,
                  i18nService: this.i18nService
                })
              ],
              userSettings
            )
          : undefined
      },
      {
        key: 'fees',
        name: this.i18nService.getTranslation({
          languageCode,
          id: 'rule.fees.category'
        }),
        rules: await this.rulesService.evaluate(
          [
            new FeeRatioTotalInvestmentVolume({
              languageCode,
              exchangeRateDataService: this.exchangeRateDataService,
              fees: summary?.fees ?? 0,
              i18nService: this.i18nService,
              totalInvestmentVolumeInBaseCurrency:
                (summary?.totalBuy ?? 0) + (summary?.totalSell ?? 0)
            })
          ],
          userSettings
        )
      }
    ];

    return {
      xRay: {
        categories,
        statistics: this.getReportStatistics(
          categories.flatMap(({ rules }) => {
            return rules ?? [];
          })
        )
      }
    };
  }

  public async updateTags({
    dataSource,
    symbol,
    tags,
    userId
  }: {
    tags: Tag[];
    userId: string;
  } & AssetProfileIdentifier) {
    await this.activitiesService.assignTags({
      dataSource,
      symbol,
      tags,
      userId
    });
  }

  private getAggregatedMarkets(holdings: PortfolioPosition[]): {
    markets: PortfolioDetails['markets'];
    marketsAdvanced: PortfolioDetails['marketsAdvanced'];
  } {
    const markets: Record<
      Market,
      {
        id: Market;
        valueInBaseCurrency: number;
        valueInPercentage: number;
      }
    > = {
      [UNKNOWN_KEY]: {
        id: UNKNOWN_KEY,
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      developedMarkets: {
        id: 'developedMarkets',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      emergingMarkets: {
        id: 'emergingMarkets',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      otherMarkets: {
        id: 'otherMarkets',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      }
    };

    const marketsAdvanced: Record<
      MarketAdvanced,
      {
        id: MarketAdvanced;
        valueInBaseCurrency: number;
        valueInPercentage: number;
      }
    > = {
      [UNKNOWN_KEY]: {
        id: UNKNOWN_KEY,
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      asiaPacific: {
        id: 'asiaPacific',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      emergingMarkets: {
        id: 'emergingMarkets',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      europe: {
        id: 'europe',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      japan: {
        id: 'japan',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      northAmerica: {
        id: 'northAmerica',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      },
      otherMarkets: {
        id: 'otherMarkets',
        valueInBaseCurrency: 0,
        valueInPercentage: 0
      }
    };

    for (const position of holdings) {
      if (isCashPosition(position.assetProfile)) continue;
      const value = position.valueInBaseCurrency ?? 0;

      if (
        position.assetProfile.countries.length > 0 &&
        position.markets &&
        position.marketsAdvanced
      ) {
        markets.developedMarkets.valueInBaseCurrency +=
          position.markets.developedMarkets * value;
        markets.emergingMarkets.valueInBaseCurrency +=
          position.markets.emergingMarkets * value;
        markets.otherMarkets.valueInBaseCurrency +=
          position.markets.otherMarkets * value;

        marketsAdvanced.asiaPacific.valueInBaseCurrency +=
          position.marketsAdvanced.asiaPacific * value;
        marketsAdvanced.emergingMarkets.valueInBaseCurrency +=
          position.marketsAdvanced.emergingMarkets * value;
        marketsAdvanced.europe.valueInBaseCurrency +=
          position.marketsAdvanced.europe * value;
        marketsAdvanced.japan.valueInBaseCurrency +=
          position.marketsAdvanced.japan * value;
        marketsAdvanced.northAmerica.valueInBaseCurrency +=
          position.marketsAdvanced.northAmerica * value;
        marketsAdvanced.otherMarkets.valueInBaseCurrency +=
          position.marketsAdvanced.otherMarkets * value;
      } else {
        markets[UNKNOWN_KEY].valueInBaseCurrency += value;
        marketsAdvanced[UNKNOWN_KEY].valueInBaseCurrency += value;
      }
    }

    const marketsTotalInBaseCurrency =
      getSum(
        Object.values(markets).map(({ valueInBaseCurrency }) => {
          return new Big(valueInBaseCurrency);
        })
      ).toNumber() || 1;

    for (const market of Object.values(markets)) {
      market.valueInPercentage =
        marketsTotalInBaseCurrency === 0
          ? 0
          : market.valueInBaseCurrency / marketsTotalInBaseCurrency;
    }

    const marketsAdvancedTotal =
      marketsAdvanced.asiaPacific.valueInBaseCurrency +
        marketsAdvanced.emergingMarkets.valueInBaseCurrency +
        marketsAdvanced.europe.valueInBaseCurrency +
        marketsAdvanced.japan.valueInBaseCurrency +
        marketsAdvanced.northAmerica.valueInBaseCurrency +
        marketsAdvanced.otherMarkets.valueInBaseCurrency +
        marketsAdvanced[UNKNOWN_KEY].valueInBaseCurrency || 1;

    for (const market of Object.values(marketsAdvanced)) {
      market.valueInPercentage =
        marketsAdvancedTotal === 0
          ? 0
          : market.valueInBaseCurrency / marketsAdvancedTotal;
    }

    return { markets, marketsAdvanced };
  }

  private getCashPositions({
    cashDetails,
    userCurrency,
    value
  }: {
    cashDetails: CashDetails;
    userCurrency: string;
    value: Big;
  }) {
    const cashPositions: { [currency: string]: PortfolioPosition } = {
      [userCurrency]: this.getInitialCashPosition({
        balance: 0,
        currency: userCurrency
      })
    };

    for (const account of cashDetails.accounts) {
      const accountCurrency = account.currency ?? userCurrency;
      const convertedBalance = this.exchangeRateDataService.toFinancialCurrency(
        account.balance,
        accountCurrency,
        userCurrency
      );

      if (!convertedBalance) {
        continue;
      }

      if (cashPositions[accountCurrency]) {
        cashPositions[accountCurrency].investment += convertedBalance;
        cashPositions[accountCurrency].valueInBaseCurrency =
          (cashPositions[accountCurrency].valueInBaseCurrency ?? 0) +
          convertedBalance;
      } else {
        cashPositions[accountCurrency] = this.getInitialCashPosition({
          balance: convertedBalance,
          currency: accountCurrency
        });
      }
    }

    for (const cashPosition of Object.values(cashPositions)) {
      // Calculate allocations for each currency
      cashPosition.allocationInPercentage = value.gt(0)
        ? new Big(cashPosition.valueInBaseCurrency ?? 0).div(value).toNumber()
        : 0;
    }

    return cashPositions;
  }

  private getCashSymbolProfiles(cashDetails: CashDetails) {
    const cashSymbols = [
      ...new Set(
        cashDetails.accounts
          .map(({ currency }) => {
            return currency;
          })
          .filter((currency): currency is string => {
            return Boolean(currency);
          })
      )
    ];

    return cashSymbols.map<EnhancedAssetProfile>((currency) => {
      const account = cashDetails.accounts.find(
        ({ currency: accountCurrency }) => {
          return accountCurrency === currency;
        }
      );

      return {
        currency,
        activitiesCount: 0,
        assetClass: AssetClass.LIQUIDITY,
        assetSubClass: AssetSubClass.CASH,
        countries: [],
        createdAt: account?.createdAt ?? new Date(),
        dataSource: this.dataProviderService.getDataSourceForExchangeRates(),
        holdings: [],
        id: currency,
        isActive: true,
        name: currency,
        sectors: [],
        symbol: currency,
        updatedAt: account?.updatedAt ?? new Date()
      };
    });
  }

  private getDividendsByGroup({
    dividends,
    groupBy
  }: {
    dividends: InvestmentItem[];
    groupBy: GroupBy;
  }): InvestmentItem[] {
    if (dividends.length === 0) {
      return [];
    }

    const dividendsByGroup: InvestmentItem[] = [];
    let currentDate: Date | undefined;
    let investmentByGroup = new Big(0);

    for (const [index, dividend] of dividends.entries()) {
      const dividendDate = parseDate(dividend.date);

      if (!dividendDate) {
        continue;
      }

      if (
        currentDate &&
        isSameYear(dividendDate, currentDate) &&
        (groupBy === 'year' || isSameMonth(dividendDate, currentDate))
      ) {
        // Same group: Add up dividends

        investmentByGroup = investmentByGroup.plus(dividend.investment);
      } else {
        // New group: Store previous group and reset

        if (currentDate) {
          dividendsByGroup.push({
            date: format(
              set(currentDate, {
                date: 1,
                month: groupBy === 'year' ? 0 : currentDate.getMonth()
              }),
              DATE_FORMAT
            ),
            investment: investmentByGroup.toNumber()
          });
        }

        currentDate = dividendDate;
        investmentByGroup = new Big(dividend.investment);
      }

      if (index === dividends.length - 1 && currentDate) {
        // Store current month (latest order)
        dividendsByGroup.push({
          date: format(
            set(currentDate, {
              date: 1,
              month: groupBy === 'year' ? 0 : currentDate.getMonth()
            }),
            DATE_FORMAT
          ),
          investment: investmentByGroup.toNumber()
        });
      }
    }

    return dividendsByGroup;
  }

  private getEmergencyFundHoldingsValueInBaseCurrency({
    holdings
  }: {
    holdings: PortfolioDetails['holdings'];
  }) {
    // TODO: Use current value of activities instead of holdings
    // tagged with EMERGENCY_FUND_TAG_ID
    const emergencyFundHoldings = holdings.filter(({ tags }) => {
      return (
        tags?.some(({ id }) => {
          return id === TAG_ID_EMERGENCY_FUND;
        }) ?? false
      );
    });

    let valueInBaseCurrencyOfEmergencyFundHoldings = new Big(0);

    for (const { valueInBaseCurrency } of emergencyFundHoldings) {
      valueInBaseCurrencyOfEmergencyFundHoldings =
        valueInBaseCurrencyOfEmergencyFundHoldings.plus(
          valueInBaseCurrency ?? 0
        );
    }

    return valueInBaseCurrencyOfEmergencyFundHoldings.toNumber();
  }

  private getInitialCashPosition({
    balance,
    currency
  }: {
    balance: number;
    currency: string;
  }): PortfolioPosition {
    return {
      activitiesCount: 0,
      allocationInPercentage: 0,
      assetProfile: {
        currency,
        assetClass: AssetClass.LIQUIDITY,
        assetSubClass: AssetSubClass.CASH,
        countries: [],
        dataSource: this.dataProviderService.getDataSourceForExchangeRates(),
        holdings: [],
        name: currency,
        sectors: [],
        symbol: currency
      },
      dateOfFirstActivity: undefined,
      dividend: 0,
      grossPerformance: 0,
      grossPerformancePercent: 0,
      grossPerformancePercentWithCurrencyEffect: 0,
      grossPerformanceWithCurrencyEffect: 0,
      investment: balance,
      marketPrice: 0,
      netPerformance: 0,
      netPerformancePercent: 0,
      netPerformancePercentWithCurrencyEffect: 0,
      netPerformanceWithCurrencyEffect: 0,
      quantity: 0,
      tags: [],
      valueInBaseCurrency: balance
    };
  }

  private getMarkets({ assetProfile }: { assetProfile: EnhancedAssetProfile }) {
    const markets = {
      [UNKNOWN_KEY]: 0,
      developedMarkets: 0,
      emergingMarkets: 0,
      otherMarkets: 0
    };
    const marketsAdvanced = {
      [UNKNOWN_KEY]: 0,
      asiaPacific: 0,
      emergingMarkets: 0,
      europe: 0,
      japan: 0,
      northAmerica: 0,
      otherMarkets: 0
    };

    if (assetProfile.countries.length > 0) {
      for (const country of assetProfile.countries) {
        if (developedMarkets.includes(country.code)) {
          markets.developedMarkets = new Big(markets.developedMarkets)
            .plus(country.weight)
            .toNumber();
        } else if (emergingMarkets.includes(country.code)) {
          markets.emergingMarkets = new Big(markets.emergingMarkets)
            .plus(country.weight)
            .toNumber();
        } else {
          markets.otherMarkets = new Big(markets.otherMarkets)
            .plus(country.weight)
            .toNumber();
        }

        if (country.code === 'JP') {
          marketsAdvanced.japan = new Big(marketsAdvanced.japan)
            .plus(country.weight)
            .toNumber();
        } else if (country.code === 'CA' || country.code === 'US') {
          marketsAdvanced.northAmerica = new Big(marketsAdvanced.northAmerica)
            .plus(country.weight)
            .toNumber();
        } else if (asiaPacificMarkets.includes(country.code)) {
          marketsAdvanced.asiaPacific = new Big(marketsAdvanced.asiaPacific)
            .plus(country.weight)
            .toNumber();
        } else if (emergingMarkets.includes(country.code)) {
          marketsAdvanced.emergingMarkets = new Big(
            marketsAdvanced.emergingMarkets
          )
            .plus(country.weight)
            .toNumber();
        } else if (europeMarkets.includes(country.code)) {
          marketsAdvanced.europe = new Big(marketsAdvanced.europe)
            .plus(country.weight)
            .toNumber();
        } else {
          marketsAdvanced.otherMarkets = new Big(marketsAdvanced.otherMarkets)
            .plus(country.weight)
            .toNumber();
        }
      }
    }

    markets[UNKNOWN_KEY] = new Big(1)
      .minus(markets.developedMarkets)
      .minus(markets.emergingMarkets)
      .minus(markets.otherMarkets)
      .toNumber();

    marketsAdvanced[UNKNOWN_KEY] = new Big(1)
      .minus(marketsAdvanced.asiaPacific)
      .minus(marketsAdvanced.emergingMarkets)
      .minus(marketsAdvanced.europe)
      .minus(marketsAdvanced.japan)
      .minus(marketsAdvanced.northAmerica)
      .minus(marketsAdvanced.otherMarkets)
      .toNumber();

    return { markets, marketsAdvanced };
  }

  /**
   * Returns one chart item per calendar year of the date range, dated on
   * 1 January. Each year stands alone and is not accumulated, so its values
   * are the same as for the date range of the year (e.g. '2024'), clipped to
   * the requested date range. The investment is the sum of the year, the other
   * values are the ones at the end of the year. The first chart item of the
   * date range carries the values at its start date and belongs to the
   * previous period, like 31 December for a calendar year, so the years before
   * the first activity have no chart item.
   */
  private async getPerformanceByYear({
    chartOfDateRange,
    endDate,
    portfolioCalculator,
    startDate
  }: {
    chartOfDateRange: HistoricalDataItem[];
    endDate: Date;
    portfolioCalculator: PortfolioCalculator;
    startDate: Date;
  }): Promise<HistoricalDataItem[]> {
    const chart: HistoricalDataItem[] = [];

    const years = uniq(
      chartOfDateRange.slice(1).map(({ date }) => {
        return date.substring(0, 4);
      })
    );

    for (const [index, year] of years.entries()) {
      const { endDate: endDateOfYear, startDate: startDateOfYear } =
        getIntervalFromDateRange({ dateRange: year });

      const { chart: chartOfYear } = await portfolioCalculator.getPerformance({
        end: min([endDate, endDateOfYear]),
        start: index === 0 ? startDate : startDateOfYear
      });

      let investmentValueWithCurrencyEffect = new Big(0);

      for (const historicalDataItem of chartOfYear.slice(1)) {
        investmentValueWithCurrencyEffect =
          investmentValueWithCurrencyEffect.plus(
            historicalDataItem.investmentValueWithCurrencyEffect ?? 0
          );
      }

      chart.push({
        ...chartOfYear.at(-1),
        date: `${year}-01-01`,
        investmentValueWithCurrencyEffect:
          investmentValueWithCurrencyEffect.toNumber()
      });
    }

    return chart;
  }

  private getReportStatistics(
    evaluatedRules: PortfolioReportRule[]
  ): PortfolioReportResponse['xRay']['statistics'] {
    const rulesActiveCount = Object.values(evaluatedRules)
      .flat()
      .filter((rule) => {
        return rule?.isActive === true;
      }).length;

    const rulesFulfilledCount = Object.values(evaluatedRules)
      .flat()
      .filter((rule) => {
        return rule?.value === true;
      }).length;

    return { rulesActiveCount, rulesFulfilledCount };
  }

  private getStreaks({
    investments,
    savingsRate
  }: {
    investments: InvestmentItem[];
    savingsRate: number;
  }) {
    let currentStreak = 0;
    let longestStreak = 0;

    for (const { investment } of investments) {
      if (investment >= savingsRate) {
        currentStreak++;
        longestStreak = Math.max(longestStreak, currentStreak);
      } else {
        currentStreak = 0;
      }
    }

    return { currentStreak, longestStreak };
  }

  private async getSummary({
    balanceInBaseCurrency,
    emergencyFundHoldingsValueInBaseCurrency,
    filteredValueInBaseCurrency,
    hasCashErrors = false,
    portfolioCalculator,
    userCurrency,
    userId
  }: {
    balanceInBaseCurrency: number;
    emergencyFundHoldingsValueInBaseCurrency: number;
    filteredValueInBaseCurrency: Big;
    hasCashErrors?: boolean;
    portfolioCalculator: PortfolioCalculator;
    userCurrency: string;
    userId: string;
  }): Promise<PortfolioSummary> {
    const user = await this.userService.user({ id: userId });

    const { activities } =
      await this.activitiesService.getActivitiesForPortfolioCalculator({
        userCurrency,
        userId,
        withExcludedAccountsAndActivities: true
      });

    const excludedActivities: Activity[] = [];
    const nonExcludedActivities: Activity[] = [];

    for (const activity of activities) {
      if (this.isExcludedFromAnalysis(activity)) {
        excludedActivities.push(activity);
      } else {
        nonExcludedActivities.push(activity);
      }
    }

    const {
      dividendYieldPercent,
      dividendYieldPercentWithCurrencyEffect,
      errors,
      totalCashInBaseCurrency,
      totalInvestment,
      totalInvestmentWithCurrencyEffect,
      currentValueInBaseCurrency: totalAssetsInBaseCurrency
    } = await portfolioCalculator.getSnapshot();

    const {
      response: { performance },
      mwrAnnualized
    } = await this.calculatePerformance({
      userId
    });

    const {
      currentValueInBaseCurrency,
      dividendInBaseCurrency,
      dividendPercentageWithCurrencyEffect,
      netPerformance,
      netPerformancePercentage,
      netPerformancePercentageWithCurrencyEffect,
      netPerformanceWithCurrencyEffect
    } = performance;

    const totalEmergencyFund = this.getTotalEmergencyFund({
      emergencyFundHoldingsValueInBaseCurrency,
      userSettings: user?.settings?.settings as UserSettings
    });

    const dateOfFirstActivity = portfolioCalculator.getStartDate();

    const fees = await portfolioCalculator.getFeesInBaseCurrency();
    const interest = await portfolioCalculator.getInterestInBaseCurrency();

    const liabilities =
      await portfolioCalculator.getLiabilitiesInBaseCurrency();

    const totalBuy = this.getSumOfActivityType({
      userCurrency,
      activities: nonExcludedActivities,
      activityType: 'BUY'
    }).toNumber();

    const totalSell = this.getSumOfActivityType({
      userCurrency,
      activities: nonExcludedActivities,
      activityType: 'SELL'
    }).toNumber();

    const recordedCash = await this.accountService.getCashDetails({
      allowMissingRate: true,
      userId,
      currency: userCurrency,
      withHiddenCash: true
    });
    const hiddenCash = new Big(recordedCash.balanceInBaseCurrency).minus(
      balanceInBaseCurrency
    );
    const cash =
      hasCashErrors || recordedCash.hasErrors
        ? undefined
        : new Big(recordedCash.balanceInBaseCurrency)
            .minus(totalEmergencyFund)
            .plus(emergencyFundHoldingsValueInBaseCurrency)
            .toNumber();

    const [
      cashDetailsWithExcludedAccounts,
      {
        hasErrors: hasExcludedActivitiesErrors,
        value: valueOfExcludedActivitiesInBaseCurrency
      }
    ] = await Promise.all([
      this.accountService.getCashDetails({
        allowMissingRate: true,
        userId,
        currency: userCurrency,
        withExcludedAccounts: true
      }),
      this.getValueOfExcludedActivitiesInBaseCurrency({
        userCurrency,
        activities: excludedActivities,
        subscriptionType: user?.subscription?.type
      })
    ]);

    const hasMissingExchangeRates =
      hasCashErrors ||
      Boolean(recordedCash.hasErrors) ||
      Boolean(cashDetailsWithExcludedAccounts.hasErrors) ||
      hasExcludedActivitiesErrors ||
      Boolean(
        errors?.some(({ reason }) => {
          return reason === 'MISSING_EXCHANGE_RATE';
        })
      );

    const excludedBalanceInBaseCurrency = new Big(
      cashDetailsWithExcludedAccounts.balanceInBaseCurrency
    ).minus(balanceInBaseCurrency);

    const excludedAccountsAndActivities = excludedBalanceInBaseCurrency
      .plus(valueOfExcludedActivitiesInBaseCurrency)
      .toNumber();

    // Exclude emergency fund from the financial independence calculation
    const fireWealthInBaseCurrency = new Big(totalAssetsInBaseCurrency).minus(
      totalEmergencyFund
    );

    const netWorth = new Big(totalAssetsInBaseCurrency)
      .plus(excludedAccountsAndActivities)
      .minus(liabilities)
      .toNumber();

    const daysInMarket = dateOfFirstActivity
      ? differenceInDays(new Date(), dateOfFirstActivity)
      : 0;

    const annualizedPerformancePercent = mwrAnnualized
      ? mwrAnnualized.withoutCurrencyEffect
      : ((netPerformancePercentage === null
          ? null
          : getAnnualizedPerformancePercent({
              daysInMarket,
              netPerformancePercentage: new Big(netPerformancePercentage)
            })?.toNumber()) ?? null);

    const annualizedPerformancePercentWithCurrencyEffect = mwrAnnualized
      ? mwrAnnualized.withCurrencyEffect
      : ((netPerformancePercentageWithCurrencyEffect === null
          ? null
          : getAnnualizedPerformancePercent({
              daysInMarket,
              netPerformancePercentage: new Big(
                netPerformancePercentageWithCurrencyEffect
              )
            })?.toNumber()) ?? null);

    return {
      accountCashInBaseCurrency: hasCashErrors
        ? undefined
        : balanceInBaseCurrency,
      annualizedPerformancePercent,
      annualizedPerformancePercentWithCurrencyEffect,
      cash,
      currentValueInBaseCurrency,
      dateOfFirstActivity,
      dividendInBaseCurrency,
      dividendPercentageWithCurrencyEffect,
      excludedAccountsAndActivities,
      netPerformance,
      netPerformancePercentage,
      netPerformancePercentageWithCurrencyEffect,
      netPerformanceWithCurrencyEffect,
      totalBuy,
      totalSell,
      activityCount: activities.filter(({ type }) => {
        return ['BUY', 'SELL'].includes(type);
      }).length,
      dividendYieldPercent: dividendYieldPercent.toNumber(),
      dividendYieldPercentWithCurrencyEffect:
        dividendYieldPercentWithCurrencyEffect.toNumber(),
      emergencyFund: {
        assets: emergencyFundHoldingsValueInBaseCurrency,
        cash: totalEmergencyFund
          .minus(emergencyFundHoldingsValueInBaseCurrency)
          .toNumber(),
        total: totalEmergencyFund.toNumber()
      },
      fees: fees.toNumber(),
      filteredValueInBaseCurrency: filteredValueInBaseCurrency.toNumber(),
      filteredValueInPercentage: netWorth
        ? filteredValueInBaseCurrency.div(netWorth).toNumber()
        : 1,
      fireWealth: {
        today: {
          valueInBaseCurrency: fireWealthInBaseCurrency.gt(0)
            ? fireWealthInBaseCurrency.toNumber()
            : 0
        }
      },
      grossPerformance: new Big(netPerformance).plus(fees).toNumber(),
      grossPerformanceWithCurrencyEffect: new Big(
        netPerformanceWithCurrencyEffect
      )
        .plus(fees)
        .toNumber(),
      ...(hasMissingExchangeRates ? { hasMissingExchangeRates: true } : {}),
      interestInBaseCurrency: interest.toNumber(),
      liabilitiesInBaseCurrency: liabilities.toNumber(),
      totalAssetsInBaseCurrency: totalAssetsInBaseCurrency
        .plus(hiddenCash)
        .toNumber(),
      totalCashInBaseCurrency: totalCashInBaseCurrency
        .plus(hiddenCash)
        .toNumber(),
      totalInvestment: totalInvestment.toNumber(),
      totalInvestmentValueWithCurrencyEffect:
        totalInvestmentWithCurrencyEffect.toNumber(),
      totalValueInBaseCurrency: new Big(netWorth).plus(hiddenCash).toNumber()
    };
  }

  private getSumOfActivityType({
    activities,
    activityType,
    userCurrency
  }: {
    activities: Activity[];
    activityType: ActivityType;
    userCurrency: string;
  }) {
    return getSum(
      activities
        .filter((activity) => {
          return !isDraftActivity(activity) && activity.type === activityType;
        })
        .map(({ assetProfile, currency, quantity, unitPrice }) => {
          return new Big(
            this.exchangeRateDataService.toFinancialCurrency(
              new Big(quantity).mul(unitPrice).toNumber(),
              currency ?? assetProfile.currency ?? userCurrency,
              userCurrency
            ) ?? 0
          );
        })
    );
  }

  private getTotalEmergencyFund({
    emergencyFundHoldingsValueInBaseCurrency,
    userSettings
  }: {
    emergencyFundHoldingsValueInBaseCurrency: number;
    userSettings: UserSettings;
  }) {
    return new Big(
      Math.max(
        emergencyFundHoldingsValueInBaseCurrency,
        userSettings?.emergencyFund ?? 0
      )
    );
  }

  private getUserCurrency(aUser?: UserWithSettings | null) {
    return aUser?.settings?.settings.baseCurrency ?? DEFAULT_CURRENCY;
  }

  private getUserPerformanceCalculationType(
    aUser?: UserWithSettings | null
  ): PerformanceCalculationType {
    return (
      aUser?.settings?.settings.performanceCalculationType ??
      PerformanceCalculationType.ROAI
    );
  }

  private async getValueOfAccountsAndPlatforms({
    activities,
    filters = [],
    portfolioItemsNow,
    userCurrency,
    userId,
    withExcludedAccounts = false
  }: {
    activities: Activity[];
    filters?: Filter[];
    portfolioItemsNow: Record<string, PortfolioSnapshotHolding>;
    userCurrency: string;
    userId: string;
    withExcludedAccounts?: boolean;
  }) {
    const accounts: PortfolioDetails['accounts'] = {};
    const platforms: PortfolioDetails['platforms'] = {};

    const { SYMBOL: [filterBySymbol] = [] } = groupBy(filters, ({ type }) => {
      return type;
    });

    const isFilteredByAssetClassOtherThanLiquidity =
      this.activitiesService.isFilteredByAssetClassOtherThanLiquidity(filters);

    let currentAccounts: (AccountWithBalance & {
      Order?: Order[];
      platform?: Platform | null;
      tags?: Tag[];
    })[] = [];

    if (filters.length === 0) {
      currentAccounts = await this.accountService.getAccounts(userId);
    } else if (filters.length === 1 && filters[0].type === 'ACCOUNT') {
      currentAccounts = await this.accountService.accounts({
        include: { platform: true, tags: true },
        where: { userId, id: filters[0].id }
      });
    } else {
      const accountIds = Array.from(
        new Set(
          activities
            .map(({ accountId }) => {
              return accountId;
            })
            .filter((accountId): accountId is string => {
              return Boolean(accountId);
            })
        )
      );

      currentAccounts = await this.accountService.accounts({
        include: { platform: true, tags: true },
        where: { id: { in: accountIds } }
      });
    }

    currentAccounts = currentAccounts.filter((account) => {
      return withExcludedAccounts || !isAccountExcluded(account);
    });

    // Iterate over the accounts plus a null entry to group activities without
    // an account into the unknown bucket
    for (const account of [...currentAccounts, null]) {
      const currentAccountId = account?.id ?? UNKNOWN_KEY;
      const currentPlatformId = account?.platformId ?? UNKNOWN_KEY;

      const ordersByAccount = activities.filter(
        ({ accountId, isCashBalanceProjection }) => {
          return (
            !isCashBalanceProjection &&
            (account ? accountId === account.id : !accountId)
          );
        }
      );

      if (!account && ordersByAccount.length === 0) {
        continue;
      }

      // Cash outside the selection is not a component of this valuation.
      const includesCash =
        account &&
        account.cashManagement?.includeCashInPortfolio !== false &&
        !filterBySymbol &&
        !isFilteredByAssetClassOtherThanLiquidity;
      const cashValueInBaseCurrency = includesCash
        ? this.exchangeRateDataService.toFinancialCurrency(
            account.balance,
            account.currency ?? userCurrency,
            userCurrency,
            { allowMissingRate: true }
          )
        : account
          ? 0
          : undefined;

      const quantityByAssetProfileIdentifier: Record<string, Big> = {};
      let quantityOfAccount = new Big(0);
      let knownValue =
        includesCash &&
        account.balance !== 0 &&
        cashValueInBaseCurrency !== undefined
          ? new Big(cashValueInBaseCurrency)
          : undefined;
      let hasMissingExchangeRate = Boolean(
        includesCash && cashValueInBaseCurrency === undefined
      );

      for (const { assetProfile, quantity, type } of ordersByAccount) {
        const identifier = getAssetProfileIdentifier(assetProfile);
        const signedQuantity = new Big(quantity).mul(getFactor(type));

        quantityOfAccount = quantityOfAccount.plus(signedQuantity);
        quantityByAssetProfileIdentifier[identifier] = (
          quantityByAssetProfileIdentifier[identifier] ?? new Big(0)
        ).plus(signedQuantity);
      }

      for (const [identifier, quantity] of Object.entries(
        quantityByAssetProfileIdentifier
      )) {
        if (quantity.eq(0)) {
          continue;
        }

        const position = portfolioItemsNow[identifier];
        if (position?.hasMissingExchangeRate) {
          hasMissingExchangeRate = true;
        } else {
          knownValue = (knownValue ?? new Big(0)).plus(
            quantity.mul(position?.marketPriceInBaseCurrency ?? 0)
          );
        }
      }

      const valueInBaseCurrency =
        knownValue?.toNumber() ?? (hasMissingExchangeRate ? undefined : 0);
      const balance = account?.balance ?? 0;
      const currency = account?.currency;

      accounts[currentAccountId] = {
        balance,
        cashValueInBaseCurrency: includesCash
          ? (cashValueInBaseCurrency ?? null)
          : cashValueInBaseCurrency,
        currency,
        ...(hasMissingExchangeRate ? { hasMissingExchangeRate } : {}),
        name: account?.name,
        quantity:
          filterBySymbol && ordersByAccount.length > 0
            ? quantityOfAccount.toNumber()
            : undefined,
        valueInBaseCurrency
      };

      const platform = (platforms[currentPlatformId] ??= {
        balance,
        currency,
        name: account?.platform?.name
      });

      if (cashValueInBaseCurrency !== undefined) {
        platform.cashValueInBaseCurrency = new Big(
          platform.cashValueInBaseCurrency ?? 0
        )
          .plus(cashValueInBaseCurrency)
          .toNumber();
      }

      if (valueInBaseCurrency !== undefined) {
        platform.valueInBaseCurrency = new Big(
          platform.valueInBaseCurrency ?? 0
        )
          .plus(valueInBaseCurrency)
          .toNumber();
      }

      if (hasMissingExchangeRate) {
        platform.hasMissingExchangeRate = true;
      }
    }

    return { accounts, platforms };
  }

  private async getValueOfExcludedActivitiesInBaseCurrency({
    activities,
    subscriptionType,
    userCurrency
  }: {
    activities: Activity[];
    subscriptionType?: SubscriptionType;
    userCurrency: string;
  }) {
    const holdings: {
      [assetProfileIdentifier: string]: {
        latestActivity: Activity;
        quantity: Big;
      };
    } = {};

    // The activities are sorted by date in ascending order
    for (const activity of activities) {
      const factor = getFactor(activity.type);

      if (factor === 0 || isDraftActivity(activity)) {
        continue;
      }

      const assetProfileIdentifier = getAssetProfileIdentifier(
        activity.assetProfile
      );

      const quantity = holdings[assetProfileIdentifier]?.quantity ?? new Big(0);

      holdings[assetProfileIdentifier] = {
        latestActivity: activity,
        quantity: quantity.plus(new Big(activity.quantity).mul(factor))
      };
    }

    const openHoldings = Object.values(holdings).filter(({ quantity }) => {
      return !quantity.eq(0);
    });

    const assetProfileIdentifiers: AssetProfileIdentifier[] = openHoldings.map(
      ({
        latestActivity: {
          assetProfile: { dataSource, symbol }
        }
      }) => {
        return { dataSource, symbol };
      }
    );

    const marketStartDate = resetHours(new Date());
    const marketEndDate = new Date(marketStartDate);

    marketEndDate.setUTCDate(marketEndDate.getUTCDate() + 1);

    // Get the market prices of today with the same fallback as the portfolio
    // calculator
    const { values } =
      openHoldings.length > 0
        ? await this.currentRateService.getValues({
            subscriptionType,
            assetProfileIdentifiersWithQuotes: assetProfileIdentifiers,
            dataGatheringItems: assetProfileIdentifiers,
            dateQuery: {
              gte: marketStartDate,
              lt: marketEndDate
            }
          })
        : { values: [] };

    let hasErrors = false;

    const value = getSum(
      openHoldings.map(({ latestActivity, quantity }) => {
        const { assetProfile, currency, unitPrice } = latestActivity;

        const marketPrice = values.find((value) => {
          return (
            getAssetProfileIdentifier(value) ===
            getAssetProfileIdentifier(assetProfile)
          );
        })?.marketPrice;

        // A missing quote falls back to the last activity's unit price.
        // Excluded positions can contribute a partial subtotal after FX startup.
        let positionPrice = unitPrice;
        let positionCurrency = currency ?? assetProfile.currency;

        if (marketPrice) {
          positionPrice = marketPrice;
          positionCurrency = assetProfile.currency;
        }

        const convertedValue = this.exchangeRateDataService.toFinancialCurrency(
          quantity.mul(positionPrice).toNumber(),
          positionCurrency ?? userCurrency,
          userCurrency,
          { allowMissingRate: true }
        );

        if (convertedValue === undefined) {
          hasErrors = true;

          return new Big(0);
        }

        return new Big(convertedValue);
      })
    );

    return { hasErrors, value };
  }

  private isExcludedFromAnalysis(activity: Activity) {
    return (
      isAccountExcluded(activity.account) ||
      activity.tags?.some(({ id }) => {
        return id === TAG_ID_EXCLUDE_FROM_ANALYSIS;
      }) === true
    );
  }
}
