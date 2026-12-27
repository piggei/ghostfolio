import { Big } from 'big.js';

import {
  DailySecuritiesHoldingsLookup,
  selectDailySecuritiesHoldings
} from './daily-securities-holdings';
import type { HoldingBalance } from './interfaces/holding-balance.interface';
import type { HoldingBalancesAtDate } from './interfaces/holding-balances-at-date.interface';

describe('Daily securities holdings selector', () => {
  const holding = (
    symbol: string,
    quantity: string,
    overrides: Partial<HoldingBalance> = {}
  ): HoldingBalance => ({
    activitiesCount: 1,
    assetSubClass: null,
    averagePrice: new Big(100),
    currency: 'EUR',
    dataSource: 'YAHOO',
    dateOfFirstActivity: '2026-10-01',
    fee: new Big(0),
    feeInBaseCurrency: new Big(0),
    hasMissingFeeInBaseCurrency: false,
    includeInHoldings: true,
    investment: new Big(100),
    quantity: new Big(quantity),
    skipErrors: false,
    symbol,
    tax: new Big(0),
    taxInBaseCurrency: new Big(0),
    ...overrides
  });

  const snapshot = (
    date: string,
    holdings: HoldingBalance[]
  ): HoldingBalancesAtDate => ({
    date,
    holdings
  });

  it('selects the snapshot matching the requested date', () => {
    const result = selectDailySecuritiesHoldings({
      date: '2026-10-02',
      history: [
        snapshot('2026-10-01', [holding('AAA', '2')]),
        snapshot('2026-10-02', [holding('AAA', '3')])
      ]
    });

    expect(result.status).toBe('available');

    if (result.status === 'available') {
      expect(result.sourceDate).toBe('2026-10-02');
      expect(result.holdings[0].quantity.toFixed()).toBe('3');
    }
  });

  it('uses the latest preceding snapshot on a day without trades', () => {
    const result = selectDailySecuritiesHoldings({
      date: '2026-10-04',
      history: [
        snapshot('2026-10-01', [holding('AAA', '2')]),
        snapshot('2026-10-02', [holding('AAA', '3')])
      ]
    });

    expect(result.status).toBe('available');

    if (result.status === 'available') {
      expect(result.sourceDate).toBe('2026-10-02');
      expect(result.holdings[0].quantity.toFixed()).toBe('3');
    }
  });

  it('does not use future positions to reconstruct the past', () => {
    expect(
      selectDailySecuritiesHoldings({
        date: '2026-10-01',
        history: [snapshot('2026-10-02', [holding('AAA', '3')])]
      })
    ).toEqual({
      date: '2026-10-01',
      status: 'unavailable',
      reason: 'missing_holdings_history',
      holdings: []
    });
  });

  it('excludes synthetic CASH positions', () => {
    const result = selectDailySecuritiesHoldings({
      date: '2026-10-02',
      history: [
        snapshot('2026-10-02', [
          holding('AAA', '2'),
          holding('EUR', '1000', { assetSubClass: 'CASH' })
        ])
      ]
    });

    expect(result.status).toBe('available');

    if (result.status === 'available') {
      expect(result.holdings.map(({ symbol }) => symbol)).toEqual(['AAA']);
    }
  });

  it('excludes zero quantities and holdings outside the portfolio', () => {
    const result = selectDailySecuritiesHoldings({
      date: '2026-10-02',
      history: [
        snapshot('2026-10-02', [
          holding('ZERO', '0'),
          holding('HIDDEN', '2', { includeInHoldings: false }),
          holding('ACTIVE', '4')
        ])
      ]
    });

    expect(result.status).toBe('available');

    if (result.status === 'available') {
      expect(result.holdings.map(({ symbol }) => symbol)).toEqual(['ACTIVE']);
    }
  });

  it('preserves negative quantities', () => {
    const result = selectDailySecuritiesHoldings({
      date: '2026-10-02',
      history: [snapshot('2026-10-02', [holding('SHORT', '-2.5')])]
    });

    expect(result.status).toBe('available');

    if (result.status === 'available') {
      expect(result.holdings[0].quantity.toFixed()).toBe('-2.5');
    }
  });

  it('rejects invalid calendar dates', () => {
    expect(() =>
      selectDailySecuritiesHoldings({
        date: '2026-02-30',
        history: []
      })
    ).toThrow(RangeError);
  });

  describe('Indexed holdings equivalence', () => {
    it('preserves the first snapshot on duplicate dates', () => {
      const history = [
        snapshot('2026-10-02', [holding('AAA', '2')]),
        snapshot('2026-10-01', [holding('AAA', '1')]),
        snapshot('2026-10-02', [holding('AAA', '99')])
      ];

      const input = {
        date: '2026-10-02',
        history
      };

      const indexed = selectDailySecuritiesHoldings({
        ...input,
        lookup: new DailySecuritiesHoldingsLookup()
      });

      expect(indexed).toEqual(selectDailySecuritiesHoldings(input));

      expect(indexed.holdings[0].quantity.toFixed()).toBe('2');
    });

    it('preserves empty and future-only histories', () => {
      const lookup = new DailySecuritiesHoldingsLookup();

      for (const history of [
        [],
        [snapshot('2026-10-02', [holding('AAA', '2')])]
      ]) {
        const input = {
          date: '2026-10-01',
          history
        };

        expect(selectDailySecuritiesHoldings({ ...input, lookup })).toEqual(
          selectDailySecuritiesHoldings(input)
        );
      }
    });

    it('preserves empty positions and filtering rules', () => {
      const lookup = new DailySecuritiesHoldingsLookup();

      const history = [
        snapshot('2026-10-01', [
          holding('CASH', '100', { assetSubClass: 'CASH' }),
          holding('ZERO', '0'),
          holding('SHORT', '-2.5'),
          holding('HIDDEN', '5', { includeInHoldings: false })
        ]),
        snapshot('2026-10-02', [])
      ];

      for (const date of ['2026-10-01', '2026-10-02']) {
        const input = { date, history };

        expect(selectDailySecuritiesHoldings({ ...input, lookup })).toEqual(
          selectDailySecuritiesHoldings(input)
        );
      }
    });

    it('rejects invalid snapshots even after the requested date', () => {
      const input = {
        date: '2026-01-01',
        history: [
          snapshot('2026-01-01', [holding('AAA', '2')]),
          snapshot('2026-02-30', [])
        ]
      };

      expect(() => selectDailySecuritiesHoldings(input)).toThrow(RangeError);

      expect(() =>
        selectDailySecuritiesHoldings({
          ...input,
          lookup: new DailySecuritiesHoldingsLookup()
        })
      ).toThrow(RangeError);
    });

    it('rejects invalid requested dates after preparing an index', () => {
      const lookup = new DailySecuritiesHoldingsLookup();

      const history = [snapshot('2026-01-01', [holding('AAA', '2')])];

      selectDailySecuritiesHoldings({
        date: '2026-01-01',
        history,
        lookup
      });

      expect(() =>
        selectDailySecuritiesHoldings({
          date: '2026-02-30',
          history,
          lookup
        })
      ).toThrow(RangeError);
    });

    it('matches a deterministic twenty-year holdings history', () => {
      const civilDate = (offset: number) => {
        const date = new Date('2000-01-01T00:00:00.000Z');

        date.setUTCDate(date.getUTCDate() + offset);

        return date.toISOString().slice(0, 10);
      };

      const history = Array.from({ length: 7305 }, (_, index) =>
        snapshot(civilDate(index), [holding('AAA', String((index % 97) - 20))])
      ).reverse();

      const lookup = new DailySecuritiesHoldingsLookup();
      const original = JSON.stringify(history);

      for (let offset = 0; offset < 7305; offset += 37) {
        const input = {
          date: civilDate(offset),
          history
        };

        expect(selectDailySecuritiesHoldings({ ...input, lookup })).toEqual(
          selectDailySecuritiesHoldings(input)
        );
      }

      expect(JSON.stringify(history)).toBe(original);
    });

    it('supports out-of-order queries and isolated histories', () => {
      const lookup = new DailySecuritiesHoldingsLookup();

      for (const quantity of ['1', '2', '3']) {
        const history = [
          snapshot('2026-10-01', [holding('AAA', quantity)]),
          snapshot('2026-10-02', [holding('AAA', '100')])
        ];

        for (const date of [
          '2026-10-03',
          '2026-09-30',
          '2026-10-01',
          '2026-10-02'
        ]) {
          const input = { date, history };

          expect(selectDailySecuritiesHoldings({ ...input, lookup })).toEqual(
            selectDailySecuritiesHoldings(input)
          );
        }
      }
    });
  });
});
