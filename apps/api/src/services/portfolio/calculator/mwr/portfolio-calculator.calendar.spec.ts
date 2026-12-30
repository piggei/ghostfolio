import { Big } from 'big.js';

import { MwrPortfolioCalculator } from './portfolio-calculator';

describe('MWR calendar period return', () => {
  const baselineDate = '2026-01-01';
  const endDate = '2026-01-02';

  const setup = ({
    opening = 100,
    closing = 101,
    closingDate = endDate,
    hasErrors = false,
    cashFlows = []
  }: {
    opening?: number;
    closing?: number;
    closingDate?: string;
    hasErrors?: boolean;
    cashFlows?: { date: string; value: Big }[];
  } = {}) => {
    return Object.assign(Object.create(MwrPortfolioCalculator.prototype), {
      getSnapshot: jest.fn(async () => ({
        hasErrors,
        historicalData: [
          {
            date: baselineDate,
            valueWithCurrencyEffect: opening
          },
          {
            date: closingDate,
            valueWithCurrencyEffect: closing
          }
        ]
      })),
      getActivityCashFlows: jest.fn(() => cashFlows)
    }) as MwrPortfolioCalculator;
  };

  it.each([
    [100, 100.1, 0.001],
    [100, 100.5, 0.005],
    [100, 101, 0.01],
    [100, 99, -0.01],
    [100, 100, 0]
  ])(
    'calculates the daily return from %s to %s',
    async (opening, closing, expected) => {
      const calculator = setup({ opening, closing });

      expect(
        await calculator.getCalendarPeriodReturn({
          baselineDate,
          endDate
        })
      ).toBeCloseTo(expected, 9);
    }
  );

  it('calculates the effective monthly return', async () => {
    const closingDate = '2026-02-01';

    const calculator = setup({
      opening: 100,
      closing: 105,
      closingDate
    });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate: closingDate
      })
    ).toBeCloseTo(0.05, 9);
  });

  it('accounts for a purchase on the closing date', async () => {
    const calculator = setup({
      opening: 100,
      closing: 151,
      cashFlows: [
        {
          date: endDate,
          value: new Big(-50)
        }
      ]
    });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate
      })
    ).toBeCloseTo(0.01, 9);
  });

  it('accounts for a sale on the closing date', async () => {
    const calculator = setup({
      opening: 100,
      closing: 61,
      cashFlows: [
        {
          date: endDate,
          value: new Big(40)
        }
      ]
    });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate
      })
    ).toBeCloseTo(0.01, 9);
  });

  it('does not expose insufficient cash flows as zero', async () => {
    const calculator = setup({
      opening: 0,
      closing: 0
    });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate
      })
    ).toBeUndefined();
  });

  it('does not expose an undefined XIRR as zero', async () => {
    const calculator = setup({
      opening: 100,
      closing: -50
    });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate
      })
    ).toBeUndefined();
  });

  it('rejects a missing closing valuation', async () => {
    const calculator = setup({
      closingDate: '2026-01-03'
    });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate
      })
    ).toBeUndefined();
  });

  it('rejects snapshots with errors', async () => {
    const calculator = setup({ hasErrors: true });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate
      })
    ).toBeUndefined();
  });

  it('rejects non-finite valuations', async () => {
    const calculator = setup({ closing: Infinity });

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate
      })
    ).toBeUndefined();
  });

  it('rejects zero-length intervals', async () => {
    const calculator = setup();

    expect(
      await calculator.getCalendarPeriodReturn({
        baselineDate,
        endDate: baselineDate
      })
    ).toBeUndefined();
  });
});
