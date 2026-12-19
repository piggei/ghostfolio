import { Big } from 'big.js';

import { calculatePreparedXirr, calculateXirr } from './xirr';

type Flow = [number, string];

function solve(flows: Flow[]) {
  return calculateXirr(
    flows.map(([day, value]) => ({
      date: new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10),
      value: new Big(value)
    }))
  );
}

function relativeResidual(flows: Flow[], rate: number): number {
  const origin = Math.min(...flows.map(([day]) => day));

  const terms = flows.map(
    ([day, value]) =>
      Number(value) * Math.exp((-Math.log1p(rate) * (day - origin)) / 365)
  );

  const sum = terms.reduce((total, value) => total + value, 0);
  const magnitude = terms.reduce((total, value) => total + Math.abs(value), 0);

  return Math.abs(sum) / magnitude;
}

describe('XIRR numerical boundaries', () => {
  it.each([
    ['99', -0.01],
    ['50', -0.5],
    ['10', -0.9],
    ['1', -0.99],
    ['0.01', -0.9999],
    ['0.0001', -0.999999],
    ['200', 1],
    ['1000', 9],
    ['100000', 999]
  ])('solves an annual terminal value of %s', (terminal, expected) => {
    const flows: Flow[] = [
      [0, '-100'],
      [365, terminal]
    ];

    const result = solve(flows);

    expect(result.status).toBe('CALCULATED');
    expect(result.rate).toBeCloseTo(expected, 8);
    expect(relativeResidual(flows, result.rate)).toBeLessThan(1e-8);
  });

  it.each([1, 2, 7, 30, 365, 3650])(
    'preserves the effective return over %i days',
    (days) => {
      const flows: Flow[] = [
        [0, '-100'],
        [days, '99']
      ];

      const result = solve(flows);

      expect(result.status).toBe('CALCULATED');

      const effective = Math.expm1((Math.log1p(result.rate) * days) / 365);

      expect(effective).toBeCloseTo(-0.01, 9);
      expect(relativeResidual(flows, result.rate)).toBeLessThan(1e-8);
    }
  );

  it('does not represent a total capital loss as a calculated zero', () => {
    const result = solve([
      [0, '-100'],
      [365, '0']
    ]);

    expect(result.status).not.toBe('CALCULATED');
  });

  it('preserves a valid root under monetary scaling', () => {
    const original = solve([
      [0, '-100'],
      [365, '-50'],
      [730, '176']
    ]);

    const scaled = solve([
      [0, '-1000000000000'],
      [365, '-500000000000'],
      [730, '1760000000000']
    ]);

    expect(original.status).toBe('CALCULATED');
    expect(scaled.status).toBe('CALCULATED');
    expect(scaled.rate).toBeCloseTo(original.rate, 12);
  });

  it('merges a prepared terminal flow on the same day', () => {
    const result = calculatePreparedXirr(
      [
        { day: 0, value: new Big(-100) },
        { day: 365, value: new Big(-50) }
      ],
      { day: 365, value: new Big(160) }
    );

    expect(result.status).toBe('CALCULATED');
    expect(result.rate).toBeCloseTo(0.1, 10);
  });

  it('rejects a sequence without an admissible real root', () => {
    const result = solve([
      [0, '-100'],
      [365, '199'],
      [730, '-100']
    ]);

    expect(result.status).toBe('UNDEFINED');
  });

  it('does not report an invalid accounting date as calculated', () => {
    const result = calculateXirr([
      { date: 'invalid-date', value: new Big(-100) },
      { date: '2026-01-01', value: new Big(110) }
    ]);

    expect(result.status).not.toBe('CALCULATED');
  });
});
