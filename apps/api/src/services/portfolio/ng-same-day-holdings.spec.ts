import { assetProfileDummyData } from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator-test-utils';
import type { PortfolioCalculatorActivity } from '@ghostfolio/api/services/portfolio/interfaces/portfolio-calculator-activity.interface';

import { Big } from 'big.js';

import { projectDailyHoldings } from './daily-holdings-projector';

interface Trade {
  date: string;
  type: 'BUY' | 'SELL';
  quantity: number;
  price: string;
  fee?: string;
}

function activity(
  trade: Trade,
  assetProfile: PortfolioCalculatorActivity['assetProfile']
): PortfolioCalculatorActivity {
  return {
    assetProfile,
    date: trade.date,
    type: trade.type,
    quantity: new Big(trade.quantity),
    unitPrice: new Big(trade.price),
    fee: new Big(trade.fee ?? '0'),
    feeInBaseCurrency: new Big(trade.fee ?? '0'),
    tax: new Big(0),
    taxInBaseCurrency: new Big(0),
    tags: []
  };
}

const baln = {
  ...assetProfileDummyData,
  currency: 'CHF',
  dataSource: 'YAHOO' as const,
  symbol: 'BALN.SW'
};

const btc = {
  ...assetProfileDummyData,
  currency: 'USD',
  dataSource: 'YAHOO' as const,
  symbol: 'BTCUSD'
};

const equity = {
  ...assetProfileDummyData,
  currency: 'EUR',
  dataSource: 'YAHOO' as const,
  symbol: 'NG-ORDERING-TEST'
};

function lastHolding(
  trades: Trade[],
  profile: PortfolioCalculatorActivity['assetProfile']
) {
  const snapshots = projectDailyHoldings(
    trades.map((trade) => activity(trade, profile))
  );

  const snapshot = snapshots.at(-1);

  if (snapshot?.holdings.length !== 1) {
    throw new Error('Expected exactly one holding');
  }

  return snapshot.holdings[0];
}

describe('NG-DIV-001 chronological holdings accounting', () => {
  it('preserves long to short to flat transitions', () => {
    const trades: Trade[] = [
      {
        date: '2021-11-22',
        type: 'BUY',
        quantity: 2,
        price: '142.9',
        fee: '1.55'
      },
      {
        date: '2021-11-30',
        type: 'SELL',
        quantity: 4,
        price: '136.6',
        fee: '1.65'
      },
      {
        date: '2021-11-30',
        type: 'BUY',
        quantity: 2,
        price: '136.6',
        fee: '1.55'
      }
    ];

    const intermediate = lastHolding(trades.slice(0, 2), baln);

    expect(intermediate.quantity.toString()).toBe('-2');
    expect(intermediate.investment.toString()).toBe('-273.2');
    expect(intermediate.averagePrice.toString()).toBe('136.6');

    const final = lastHolding(trades, baln);

    expect(final.quantity.toString()).toBe('0');
    expect(final.investment.toString()).toBe('0');
    expect(final.averagePrice.toString()).toBe('0');
    expect(final.fee.toString()).toBe('4.75');
    expect(final.activitiesCount).toBe(3);
  });

  it('preserves a same-day short opening and closing', () => {
    const trades: Trade[] = [
      {
        date: '2021-11-22',
        type: 'SELL',
        quantity: 2,
        price: '146',
        fee: '1.65'
      },
      {
        date: '2021-11-22',
        type: 'BUY',
        quantity: 2,
        price: '142.9',
        fee: '1.55'
      }
    ];

    const intermediate = lastHolding(trades.slice(0, 1), baln);

    expect(intermediate.quantity.toString()).toBe('-2');
    expect(intermediate.investment.toString()).toBe('-292');
    expect(intermediate.averagePrice.toString()).toBe('146');

    const final = lastHolding(trades, baln);

    expect(final.quantity.toString()).toBe('0');
    expect(final.investment.toString()).toBe('0');
    expect(final.averagePrice.toString()).toBe('0');
    expect(final.fee.toString()).toBe('3.2');
  });

  it('preserves average short cost after partial BTC coverage', () => {
    const trades: Trade[] = [
      {
        date: '2021-12-12',
        type: 'SELL',
        quantity: 1,
        price: '44558.42',
        fee: '4.46'
      },
      {
        date: '2021-12-13',
        type: 'SELL',
        quantity: 1,
        price: '46737.48',
        fee: '4.46'
      },
      {
        date: '2021-12-13',
        type: 'BUY',
        quantity: 1,
        price: '46000',
        fee: '4.46'
      }
    ];

    const intermediate = lastHolding(trades.slice(0, 2), btc);

    expect(intermediate.quantity.toString()).toBe('-2');
    expect(intermediate.investment.toString()).toBe('-91295.9');
    expect(intermediate.averagePrice.toString()).toBe('45647.95');

    const final = lastHolding(trades, btc);

    expect(final.quantity.toString()).toBe('-1');
    expect(final.investment.toString()).toBe('-45647.95');
    expect(final.averagePrice.toString()).toBe('45647.95');
    expect(final.fee.toString()).toBe('13.38');
  });

  const opening: Trade = {
    date: '2024-01-15',
    type: 'BUY',
    quantity: 10,
    price: '100'
  };

  const sell: Trade = {
    date: '2024-01-16',
    type: 'SELL',
    quantity: 10,
    price: '120'
  };

  const buy: Trade = {
    date: '2024-01-16',
    type: 'BUY',
    quantity: 10,
    price: '130'
  };

  it('preserves acquisition cost after selling and reopening', () => {
    const final = lastHolding([opening, sell, buy], equity);

    expect(final.quantity.toString()).toBe('10');
    expect(final.investment.toString()).toBe('1300');
    expect(final.averagePrice.toString()).toBe('130');
  });

  it('preserves weighted cost after buying and partially selling', () => {
    const final = lastHolding([opening, buy, sell], equity);

    expect(final.quantity.toString()).toBe('10');
    expect(final.investment.toString()).toBe('1150');
    expect(final.averagePrice.toString()).toBe('115');
  });

  it('keeps positions from different data sources independent', () => {
    const otherProfile = {
      ...baln,
      dataSource: 'EOD_HISTORICAL_DATA' as const
    };

    const snapshots = projectDailyHoldings([
      activity(
        {
          date: '2021-11-22',
          type: 'BUY',
          quantity: 2,
          price: '142.9'
        },
        baln
      ),
      activity(
        {
          date: '2021-11-30',
          type: 'SELL',
          quantity: 2,
          price: '136.6'
        },
        baln
      ),
      activity(
        {
          date: '2021-11-30',
          type: 'BUY',
          quantity: 1,
          price: '136.6'
        },
        otherProfile
      )
    ]);

    const holdings = snapshots.at(-1)?.holdings ?? [];

    expect(holdings).toHaveLength(2);

    const yahoo = holdings.find(({ dataSource }) => dataSource === 'YAHOO');

    const eod = holdings.find(
      ({ dataSource }) => dataSource === 'EOD_HISTORICAL_DATA'
    );

    expect(yahoo?.quantity.toString()).toBe('0');
    expect(yahoo?.investment.toString()).toBe('0');

    expect(eod?.quantity.toString()).toBe('1');
    expect(eod?.investment.toString()).toBe('136.6');
  });

  it('preserves the input sequence and does not reorder trades', () => {
    const activities = [opening, sell, buy].map((trade) =>
      activity(trade, equity)
    );

    const original = activities.map(({ type, unitPrice }) => ({
      type,
      price: unitPrice.toString()
    }));

    const snapshots = projectDailyHoldings(activities);

    expect(
      activities.map(({ type, unitPrice }) => ({
        type,
        price: unitPrice.toString()
      }))
    ).toEqual(original);

    expect(snapshots.at(-1)?.holdings[0].investment.toString()).toBe('1300');

    expect(snapshots.map(({ date }) => date)).toEqual([
      '2024-01-15',
      '2024-01-16'
    ]);
  });
});
