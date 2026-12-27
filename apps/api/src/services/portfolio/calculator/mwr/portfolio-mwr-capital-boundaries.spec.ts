import { Big } from 'big.js';

import { calculatePortfolioMwr } from './portfolio-mwr';

type Flow = [string, string];

function calculate(
  opening: string,
  closing: string,
  flows: Flow[] | null = []
) {
  return calculatePortfolioMwr({
    baselineDate: '2025-01-01',
    endDate: '2026-01-01',
    openingValue: new Big(opening),
    closingValue: new Big(closing),
    externalFlows:
      flows === null
        ? null
        : flows.map(([date, amount]) => ({
            date,
            amount: new Big(amount)
          }))
  });
}

describe('Portfolio MWR capital boundaries', () => {
  it('preserves an empty portfolio as unavailable', () => {
    expect(calculate('0', '0').status).toBe('UNAVAILABLE');
  });

  it('recognizes complete capital loss', () => {
    expect(calculate('1000', '0')).toEqual({
      status: 'CALCULATED',
      annualizedReturn: -1,
      periodReturn: -1
    });
  });

  it('recognizes complete loss after initial funding', () => {
    expect(calculate('0', '0', [['2025-01-02', '1000']])).toEqual({
      status: 'CALCULATED',
      annualizedReturn: -1,
      periodReturn: -1
    });
  });

  it('recognizes complete loss after additional funding', () => {
    expect(calculate('1000', '0', [['2025-06-01', '500']])).toEqual({
      status: 'CALCULATED',
      annualizedReturn: -1,
      periodReturn: -1
    });
  });

  it('does not interpret a full withdrawal as a loss', () => {
    const result = calculate('1000', '0', [['2026-01-01', '-1000']]);

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(0, 12);
    }
  });

  it('preserves partial capital recovery', () => {
    const result = calculate('1000', '0', [['2026-01-01', '-100']]);

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(-0.9, 10);
    }
  });

  it('does not invent a return for same-day funding', () => {
    expect(calculate('0', '1000', [['2026-01-01', '1000']]).status).toBe(
      'UNAVAILABLE'
    );
  });

  it('does not infer total loss without elapsed investment time', () => {
    expect(calculate('0', '0', [['2026-01-01', '1000']]).status).toBe(
      'UNAVAILABLE'
    );
  });

  it('preserves a genuine zero return on cash', () => {
    const result = calculate('1000', '1000');

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(0, 12);
    }
  });

  it('recognizes retained cash interest', () => {
    const result = calculate('1000', '1050');

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(0.05, 10);
    }
  });

  it('does not infer a loss from missing flow coverage', () => {
    expect(calculate('1000', '0', null)).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    });
  });

  it('does not infer total loss from an invalid flow date', () => {
    expect(calculate('1000', '0', [['2026-01-02', '100']])).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INVALID_FLOW_DATE'
    });
  });
});
