import { Big } from 'big.js';

import { calculateXirr } from './xirr';

type Flow = [number, number | string];

function date(day: number): string {
  return new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10);
}

function solve(flows: Flow[]) {
  return calculateXirr(
    flows.map(([day, value]) => ({
      date: date(day),
      value: new Big(value)
    }))
  );
}

// Independent residual check using the original,
// unnormalized cash flows and actual elapsed days.
function residual(flows: Flow[], rate: number): number {
  const origin = Math.min(...flows.map(([day]) => day));

  const scale = Math.max(...flows.map(([, value]) => Math.abs(Number(value))));

  return flows.reduce(
    (sum, [day, value]) =>
      sum + Number(value) / scale / Math.pow(1 + rate, (day - origin) / 365),
    0
  );
}

describe('Independent XIRR mathematical qualification', () => {
  const cases: {
    name: string;
    flows: Flow[];
    expected: number;
  }[] = [
    {
      name: 'positive annual return',
      flows: [
        [0, -100],
        [365, 110]
      ],
      expected: 0.1
    },
    {
      name: 'negative annual return',
      flows: [
        [0, -100],
        [365, 90]
      ],
      expected: -0.1
    },
    {
      name: 'two-year compound return',
      flows: [
        [0, -100],
        [730, 121]
      ],
      expected: 0.1
    },
    {
      name: 'genuine zero return',
      flows: [
        [0, -100],
        [365, 100]
      ],
      expected: 0
    },
    {
      name: 'contribution without investment return',
      flows: [
        [0, -100],
        [180, -50],
        [365, 150]
      ],
      expected: 0
    },
    {
      name: 'withdrawal without investment return',
      flows: [
        [0, -100],
        [180, 40],
        [365, 60]
      ],
      expected: 0
    },
    {
      name: 'annual return with intermediate contribution',
      flows: [
        [0, -100],
        [365, -50],
        [730, 176]
      ],
      expected: 0.1
    },
    {
      name: 'annual return with intermediate withdrawal',
      flows: [
        [0, -100],
        [365, 50],
        [730, 66]
      ],
      expected: 0.1
    },
    {
      name: 'same-day aggregation',
      flows: [
        [0, -60],
        [0, -40],
        [365, 110]
      ],
      expected: 0.1
    },
    {
      name: 'unordered observations',
      flows: [
        [365, 110],
        [0, -100]
      ],
      expected: 0.1
    },
    {
      name: 'decimal monetary values',
      flows: [
        [0, '-0.01'],
        [365, '0.011']
      ],
      expected: 0.1
    },
    {
      name: 'large monetary values',
      flows: [
        [0, '-1000000000000'],
        [365, '1100000000000']
      ],
      expected: 0.1
    }
  ];

  it.each(cases)('$name', ({ flows, expected }) => {
    const result = solve(flows);

    expect(result.status).toBe('CALCULATED');
    expect(result.rate).toBeCloseTo(expected, 10);
    expect(Math.abs(residual(flows, result.rate))).toBeLessThan(1e-10);
  });

  it.each([1, 7, 30, 90, 365, 730])(
    'annualizes a one-percent return over %i days',
    (days) => {
      const result = solve([
        [0, -100],
        [days, 101]
      ]);

      const expected = Math.expm1((Math.log1p(0.01) * 365) / days);

      expect(result.status).toBe('CALCULATED');
      expect(result.rate / expected).toBeCloseTo(1, 9);

      const effective = Math.expm1((Math.log1p(result.rate) * days) / 365);

      expect(effective).toBeCloseTo(0.01, 10);
    }
  );

  it('distinguishes insufficient observations from zero return', () => {
    expect(
      solve([
        [0, -100],
        [0, 100]
      ]).status
    ).toBe('INSUFFICIENT_CASH_FLOWS');
  });

  it('rejects cash flows without opposite signs', () => {
    expect(
      solve([
        [0, -100],
        [365, -50]
      ]).status
    ).toBe('UNDEFINED');
  });

  it('rejects a cash-flow sequence with no real admissible root', () => {
    expect(
      solve([
        [0, -100],
        [365, 50],
        [730, -100]
      ]).status
    ).toBe('UNDEFINED');
  });

  it('selects a valid root when multiple roots exist', () => {
    const flows: Flow[] = [
      [0, -100],
      [365, 230],
      [730, -132]
    ];

    const result = solve(flows);

    expect(result.status).toBe('CALCULATED');

    expect(
      Math.min(Math.abs(result.rate - 0.1), Math.abs(result.rate - 0.2))
    ).toBeLessThan(1e-9);

    expect(Math.abs(residual(flows, result.rate))).toBeLessThan(1e-10);
  });
});
