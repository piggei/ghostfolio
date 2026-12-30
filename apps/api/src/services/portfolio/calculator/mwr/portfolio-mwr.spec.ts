import { Big } from 'big.js';

import { calculatePortfolioMwr, PortfolioMwrInput } from './portfolio-mwr';

const baselineDate = '2025-01-01';
const endDate = '2026-01-01';

function input(overrides: Partial<PortfolioMwrInput> = {}): PortfolioMwrInput {
  return {
    baselineDate,
    endDate,
    openingValue: new Big(1000),
    closingValue: new Big(1000),
    externalFlows: [],
    ...overrides
  };
}

describe('Portfolio MWR with external capital flows', () => {
  const cases = [
    {
      name: 'internal purchase',
      closing: 1000,
      external: 0,
      expected: 0
    },
    {
      name: 'internal sale',
      closing: 1000,
      external: 0,
      expected: 0
    },
    {
      name: 'internal account transfer',
      closing: 1000,
      external: 0,
      expected: 0
    },
    {
      name: 'external contribution',
      closing: 1500,
      external: 500,
      expected: 0
    },
    {
      name: 'external withdrawal',
      closing: 700,
      external: -300,
      expected: 0
    },
    {
      name: 'retained dividend',
      closing: 1050,
      external: 0,
      expected: 0.05
    },
    {
      name: 'retained interest',
      closing: 1020,
      external: 0,
      expected: 0.02
    },
    {
      name: 'internal commission',
      closing: 990,
      external: 0,
      expected: -0.01
    },
    {
      name: 'internal tax',
      closing: 980,
      external: 0,
      expected: -0.02
    },
    {
      name: 'asset appreciation',
      closing: 1100,
      external: 0,
      expected: 0.1
    },
    {
      name: 'appreciation and closing contribution',
      closing: 1600,
      external: 500,
      expected: 0.1
    },
    {
      name: 'appreciation and closing withdrawal',
      closing: 800,
      external: -300,
      expected: 0.1
    }
  ];

  it.each(cases)('$name', ({ closing, external, expected }) => {
    const result = calculatePortfolioMwr(
      input({
        closingValue: new Big(closing),
        externalFlows: [{ date: endDate, amount: new Big(external) }]
      })
    );

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(expected, 10);
      expect(result.annualizedReturn).toBeCloseTo(expected, 10);
    }
  });

  it('accounts for the timing of an intermediate contribution', () => {
    const result = calculatePortfolioMwr(
      input({
        endDate: '2027-01-01',
        closingValue: new Big(1760),
        externalFlows: [{ date: '2026-01-01', amount: new Big(500) }]
      })
    );

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.annualizedReturn).toBeCloseTo(0.1, 10);
      expect(result.periodReturn).toBeCloseTo(0.21, 10);
    }
  });

  it('separates annualized and effective daily returns', () => {
    const result = calculatePortfolioMwr(
      input({
        endDate: '2025-01-02',
        closingValue: new Big(1010)
      })
    );

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(0.01, 10);
      expect(result.annualizedReturn).toBeCloseTo(Math.pow(1.01, 365) - 1, 7);
    }
  });

  it('aggregates multiple external flows on the same day', () => {
    const result = calculatePortfolioMwr(
      input({
        closingValue: new Big(1300),
        externalFlows: [
          { date: endDate, amount: new Big(500) },
          { date: endDate, amount: new Big(-200) }
        ]
      })
    );

    expect(result).toEqual({
      status: 'CALCULATED',
      annualizedReturn: 0,
      periodReturn: 0
    });
  });

  it('supports an initially empty portfolio funded during the interval', () => {
    const result = calculatePortfolioMwr(
      input({
        openingValue: new Big(0),
        closingValue: new Big(1000),
        externalFlows: [{ date: '2025-06-01', amount: new Big(1000) }]
      })
    );

    expect(result).toEqual({
      status: 'CALCULATED',
      annualizedReturn: 0,
      periodReturn: 0
    });
  });

  it('rejects unavailable external flow classification', () => {
    expect(calculatePortfolioMwr(input({ externalFlows: null }))).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    });
  });

  it.each([{ openingValue: null }, { closingValue: null }])(
    'rejects missing valuations',
    (overrides) => {
      expect(calculatePortfolioMwr(input(overrides))).toEqual({
        status: 'UNAVAILABLE',
        reason: 'MISSING_VALUATION'
      });
    }
  );

  it.each([
    baselineDate,
    '2024-12-31',
    '2026-01-02',
    '2025-02-30',
    'invalid-date'
  ])('rejects an invalid or out-of-period flow: %s', (date) => {
    expect(
      calculatePortfolioMwr(
        input({
          externalFlows: [{ date, amount: new Big(100) }]
        })
      )
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INVALID_FLOW_DATE'
    });
  });

  it.each([baselineDate, '2024-12-31', '2025-02-30'])(
    'rejects an invalid interval ending on %s',
    (date) => {
      expect(calculatePortfolioMwr(input({ endDate: date }))).toEqual({
        status: 'UNAVAILABLE',
        reason: 'INVALID_INTERVAL'
      });
    }
  );

  it('distinguishes an empty portfolio from zero return', () => {
    expect(
      calculatePortfolioMwr(
        input({
          openingValue: new Big(0),
          closingValue: new Big(0)
        })
      )
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INSUFFICIENT_CASH_FLOWS'
    });
  });

  it('does not represent an undefined XIRR as zero', () => {
    expect(
      calculatePortfolioMwr(input({ closingValue: new Big(-100) }))
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'UNDEFINED_XIRR'
    });
  });
});
