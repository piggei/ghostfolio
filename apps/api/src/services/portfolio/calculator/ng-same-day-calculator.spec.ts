import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import {
  activityDummyData,
  assetProfileDummyData,
  userDummyData
} from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator-test-utils';
import { PortfolioCalculatorFactory } from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator.factory';
import { CurrentRateService } from '@ghostfolio/api/services/portfolio/current-rate.service';
import { PortfolioSnapshotService } from '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service';
import { PortfolioSnapshotServiceMock } from '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service.mock';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { RedisCacheServiceMock } from '@ghostfolio/api/services/redis-cache/redis-cache.service.mock';
import { parseDate } from '@ghostfolio/common/helper';
import { Activity } from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

jest.mock(
  '@ghostfolio/api/services/queues/portfolio-snapshot/portfolio-snapshot.service',
  () => {
    return {
      PortfolioSnapshotService: jest.fn().mockImplementation(() => {
        return PortfolioSnapshotServiceMock;
      })
    };
  }
);

jest.mock('@ghostfolio/api/services/redis-cache/redis-cache.service', () => {
  return {
    RedisCacheService: jest.fn().mockImplementation(() => {
      return RedisCacheServiceMock;
    })
  };
});

interface Trade {
  date: string;
  type: 'BUY' | 'SELL';
  quantity: number;
  price: number;
  fee?: number;
}

interface Scenario {
  name: string;
  symbol: string;
  currency: string;
  trades: Trade[];
  marketPrice: number;
  expectedQuantity: number;
  expectedInvestment?: number;
  knownResidualInvestmentDefect?: boolean;
  expectedAveragePrice?: number;
  expectedGross: number;
  expectedNet: number;
  expectedValue: number;
  expectedAverageInvestment?: number;
}

const opening: Trade = {
  date: '2021-11-22',
  type: 'BUY',
  quantity: 10,
  price: 100
};

const sell: Trade = {
  date: '2021-11-30',
  type: 'SELL',
  quantity: 10,
  price: 120
};

const buy: Trade = {
  date: '2021-11-30',
  type: 'BUY',
  quantity: 10,
  price: 130
};

const scenarios: Scenario[] = [
  {
    name: 'long to short to flat',
    symbol: 'BALN.SW',
    currency: 'CHF',
    trades: [
      {
        date: '2021-11-22',
        type: 'BUY',
        quantity: 2,
        price: 142.9,
        fee: 1.55
      },
      {
        date: '2021-11-30',
        type: 'SELL',
        quantity: 4,
        price: 136.6,
        fee: 1.65
      },
      {
        date: '2021-11-30',
        type: 'BUY',
        quantity: 2,
        price: 136.6,
        fee: 1.55
      }
    ],
    marketPrice: 148.9,
    expectedQuantity: 0,
    expectedInvestment: 0,
    knownResidualInvestmentDefect: true,
    expectedGross: -12.6,
    expectedNet: -17.35,
    expectedValue: 0
  },
  {
    name: 'same-day short opening and closing',
    symbol: 'BALN.SW',
    currency: 'CHF',
    trades: [
      {
        date: '2021-11-22',
        type: 'SELL',
        quantity: 2,
        price: 146,
        fee: 1.65
      },
      {
        date: '2021-11-22',
        type: 'BUY',
        quantity: 2,
        price: 142.9,
        fee: 1.55
      }
    ],
    marketPrice: 148.9,
    expectedQuantity: 0,
    expectedInvestment: 0,
    knownResidualInvestmentDefect: true,
    expectedGross: 6.2,
    expectedNet: 3,
    expectedValue: 0
  },
  {
    name: 'partial BTC short coverage',
    symbol: 'BTCUSD',
    currency: 'USD',
    trades: [
      {
        date: '2021-12-12',
        type: 'SELL',
        quantity: 1,
        price: 44558.42,
        fee: 4.46
      },
      {
        date: '2021-12-13',
        type: 'SELL',
        quantity: 1,
        price: 46737.48,
        fee: 4.46
      },
      {
        date: '2021-12-13',
        type: 'BUY',
        quantity: 1,
        price: 46000,
        fee: 4.46
      }
    ],
    marketPrice: 43099.7,
    expectedQuantity: -1,
    expectedAveragePrice: 45647.95,
    expectedGross: 2196.2,
    expectedNet: 2182.82,
    expectedValue: -43099.7
  },
  {
    name: 'sell and reopen',
    symbol: 'NG-ORDERING-TEST',
    currency: 'EUR',
    trades: [opening, sell, buy],
    marketPrice: 140,
    expectedQuantity: 10,
    expectedInvestment: 1300,
    expectedAveragePrice: 130,
    expectedGross: 300,
    expectedNet: 300,
    expectedValue: 1400
  },
  {
    name: 'buy and partially sell',
    symbol: 'NG-ORDERING-TEST',
    currency: 'EUR',
    trades: [opening, buy, sell],
    marketPrice: 140,
    expectedQuantity: 10,
    expectedInvestment: 1150,
    expectedAveragePrice: 115,
    expectedGross: 300,
    expectedNet: 300,
    expectedValue: 1400
  },
  {
    name: 'same-day invested capital round trip',
    symbol: 'NG-ORDERING-TEST',
    currency: 'EUR',
    trades: [
      {
        date: '2021-11-30',
        type: 'BUY',
        quantity: 10,
        price: 100
      },
      {
        date: '2021-11-30',
        type: 'SELL',
        quantity: 10,
        price: 110
      }
    ],
    marketPrice: 140,
    expectedQuantity: 0,
    expectedInvestment: 0,
    expectedGross: 100,
    expectedNet: 100,
    expectedValue: 0,
    expectedAverageInvestment: 1000
  }
];

describe.each([
  PerformanceCalculationType.ROI,
  PerformanceCalculationType.ROAI
])('NG-DIV-001 PortfolioCalculator (%s)', (calculationType) => {
  beforeEach(() => {
    PortfolioSnapshotServiceMock.reset();
    RedisCacheServiceMock.reset();

    jest.useFakeTimers().setSystemTime(parseDate('2022-01-14').getTime());
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function computeScenario(scenario: Scenario) {
    const assetProfile = {
      ...assetProfileDummyData,
      currency: scenario.currency,
      dataSource: 'YAHOO' as const,
      name: scenario.symbol,
      symbol: scenario.symbol
    };

    const activities: Activity[] = scenario.trades.map((trade) => ({
      ...activityDummyData,
      assetProfile,
      date: new Date(`${trade.date}T00:00:00.000Z`),
      feeInAssetProfileCurrency: trade.fee ?? 0,
      feeInBaseCurrency: trade.fee ?? 0,
      taxInAssetProfileCurrency: 0,
      taxInBaseCurrency: 0,
      quantity: trade.quantity,
      type: trade.type,
      unitPriceInAssetProfileCurrency: trade.price
    }));

    const values = [];

    for (
      let date = new Date('2021-11-22T00:00:00.000Z');
      date <= new Date('2022-01-14T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + 1)
    ) {
      values.push({
        date: new Date(date),
        dataSource: 'YAHOO',
        symbol: scenario.symbol,
        marketPrice: scenario.marketPrice
      });
    }

    const currentRateService = {
      getValues: jest.fn().mockResolvedValue({
        dataProviderInfos: [],
        errors: [],
        values
      })
    } as unknown as CurrentRateService;

    const factory = new PortfolioCalculatorFactory(
      new ConfigurationService(),
      currentRateService,
      new ExchangeRateDataService(null, null, null, null),
      new PortfolioSnapshotService(null, null),
      new RedisCacheService(null, null)
    );

    const calculator = factory.createCalculator({
      activities,
      calculationType,
      currency: scenario.currency,
      usePortfolioSnapshotCache: false,
      userId: userDummyData.id
    });

    return calculator.computeSnapshot();
  }

  it.each(scenarios)('preserves $name', async (scenario) => {
    const snapshot = await computeScenario(scenario);

    expect(snapshot.hasErrors).toBe(false);
    expect(snapshot.errors).toHaveLength(0);
    expect(snapshot.positions).toHaveLength(1);

    const position = snapshot.positions[0];

    expect(position.quantity.toNumber()).toBe(scenario.expectedQuantity);

    expect(position.grossPerformance.toNumber()).toBeCloseTo(
      scenario.expectedGross,
      8
    );

    expect(position.grossPerformanceWithCurrencyEffect.toNumber()).toBeCloseTo(
      scenario.expectedGross,
      8
    );

    expect(position.netPerformance.toNumber()).toBeCloseTo(
      scenario.expectedNet,
      8
    );

    expect(position.valueInBaseCurrency.toNumber()).toBeCloseTo(
      scenario.expectedValue,
      8
    );

    if (
      scenario.expectedInvestment !== undefined &&
      !scenario.knownResidualInvestmentDefect
    ) {
      expect(position.investment.toNumber()).toBeCloseTo(
        scenario.expectedInvestment,
        8
      );
    }

    if (scenario.expectedAveragePrice !== undefined) {
      expect(position.averagePrice.toNumber()).toBeCloseTo(
        scenario.expectedAveragePrice,
        8
      );
    }

    if (
      calculationType === PerformanceCalculationType.ROI &&
      scenario.expectedAverageInvestment !== undefined
    ) {
      expect(position.averageInvestment.toNumber()).toBeCloseTo(
        scenario.expectedAverageInvestment,
        8
      );
    }

    console.log(
      'NG-DIV-001',
      JSON.stringify({
        calculationType,
        scenario: scenario.name,
        quantity: position.quantity.toString(),
        investment: position.investment.toString(),
        averagePrice: position.averagePrice.toString(),
        grossPerformance: position.grossPerformance.toString(),
        netPerformance: position.netPerformance.toString()
      })
    );
  });

  it.failing.each(
    scenarios.filter(({ knownResidualInvestmentDefect }) => {
      return knownResidualInvestmentDefect;
    })
  )('FIN-001: clears residual investment for $name', async (scenario) => {
    let residualInvestment: number;

    try {
      const snapshot = await computeScenario(scenario);

      if (
        snapshot.hasErrors ||
        snapshot.errors.length !== 0 ||
        snapshot.positions.length !== 1 ||
        !snapshot.positions[0].quantity.eq(0)
      ) {
        // Returning normally makes an expected-failure test fail.
        return;
      }

      residualInvestment = snapshot.positions[0].investment.toNumber();
    } catch {
      // A setup exception must not qualify the known financial defect.
      return;
    }

    if (!Number.isFinite(residualInvestment)) {
      return;
    }

    expect(residualInvestment).toBeCloseTo(0, 8);
  });
});
