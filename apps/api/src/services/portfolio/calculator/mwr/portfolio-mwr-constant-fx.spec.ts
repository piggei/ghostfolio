import { Big } from 'big.js';

import { calculatePortfolioMwr } from './portfolio-mwr';
import {
  MwrCurrencyAmount,
  valueAtConstantFx
} from './portfolio-mwr-constant-fx';

const referenceRates = new Map<string, string | null>([
  ['USD', '0.9'],
  ['GBP', '1.2'],
  ['JPY', '0.006']
]);

function value(amounts: MwrCurrencyAmount[], rates = referenceRates) {
  return valueAtConstantFx({
    amounts,
    baseCurrency: 'EUR',
    referenceRates: rates
  });
}

function availableValue(
  amounts: MwrCurrencyAmount[],
  rates = referenceRates
): Big {
  const result = value(amounts, rates);

  if (result.status !== 'AVAILABLE') {
    throw new Error(result.reason);
  }

  return new Big(result.value);
}

describe('Portfolio MWR constant FX valuation', () => {
  it('preserves base currency amounts', () => {
    expect(value([{ currency: 'EUR', amount: '123.456789' }])).toEqual({
      status: 'AVAILABLE',
      value: '123.456789'
    });
  });

  it('converts foreign currency at the reference rate', () => {
    expect(value([{ currency: 'USD', amount: '1000' }])).toEqual({
      status: 'AVAILABLE',
      value: '900'
    });
  });

  it('values multiple currencies', () => {
    expect(
      value([
        { currency: 'EUR', amount: '100' },
        { currency: 'USD', amount: '1000' },
        { currency: 'GBP', amount: '500' },
        { currency: 'JPY', amount: '10000' }
      ])
    ).toEqual({
      status: 'AVAILABLE',
      value: '1660'
    });
  });

  it('combines securities and cash in the same currency', () => {
    expect(
      value([
        { currency: 'USD', amount: '1000' },
        { currency: 'USD', amount: '200' }
      ])
    ).toEqual({
      status: 'AVAILABLE',
      value: '1080'
    });
  });

  it('preserves negative balances and withdrawals', () => {
    expect(
      value([
        { currency: 'EUR', amount: '1000' },
        { currency: 'USD', amount: '-200' }
      ])
    ).toEqual({
      status: 'AVAILABLE',
      value: '820'
    });
  });

  it('preserves an empty portfolio', () => {
    expect(value([])).toEqual({
      status: 'AVAILABLE',
      value: '0'
    });
  });

  it('does not require FX for a zero exposure', () => {
    expect(value([{ currency: 'CHF', amount: '0' }])).toEqual({
      status: 'AVAILABLE',
      value: '0'
    });
  });

  it('aggregates cancelling currency amounts exactly', () => {
    expect(
      value([
        { currency: 'CHF', amount: '100.123456789' },
        { currency: 'CHF', amount: '-100.123456789' }
      ])
    ).toEqual({
      status: 'AVAILABLE',
      value: '0'
    });
  });

  it('rejects missing reference FX', () => {
    expect(value([{ currency: 'CHF', amount: '100' }])).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_FX',
      currency: 'CHF'
    });
  });

  it('rejects explicitly unavailable FX', () => {
    expect(
      value([{ currency: 'USD', amount: '100' }], new Map([['USD', null]]))
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_FX',
      currency: 'USD'
    });
  });

  it.each(['0', '-1', 'invalid'])('rejects invalid FX rate %s', (rate) => {
    expect(
      value([{ currency: 'USD', amount: '100' }], new Map([['USD', rate]]))
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INVALID_FX',
      currency: 'USD'
    });
  });

  it('rejects invalid monetary amounts', () => {
    expect(value([{ currency: 'USD', amount: 'invalid' }])).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INVALID_AMOUNT',
      currency: 'USD'
    });
  });

  it('preserves decimal monetary precision', () => {
    expect(value([{ currency: 'USD', amount: '0.123456789123' }])).toEqual({
      status: 'AVAILABLE',
      value: '0.1111111102107'
    });
  });

  it('does not mutate the reference rates or amounts', () => {
    const amounts = [{ currency: 'USD', amount: '1000' }];

    const before = JSON.stringify(amounts);
    const ratesBefore = [...referenceRates];

    value(amounts);

    expect(JSON.stringify(amounts)).toBe(before);
    expect([...referenceRates]).toEqual(ratesBefore);
  });

  it('separates asset appreciation from currency movement', () => {
    const openingValue = availableValue([{ currency: 'USD', amount: '1000' }]);

    const closingValue = availableValue([{ currency: 'USD', amount: '1100' }]);

    const result = calculatePortfolioMwr({
      baselineDate: '2025-01-01',
      endDate: '2026-01-01',
      openingValue,
      closingValue,
      externalFlows: []
    });

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(0.1, 10);
    }
  });

  it('neutralizes a pure currency appreciation', () => {
    const openingValue = availableValue([{ currency: 'USD', amount: '1000' }]);

    const result = calculatePortfolioMwr({
      baselineDate: '2025-01-01',
      endDate: '2026-01-01',
      openingValue,
      closingValue: openingValue,
      externalFlows: []
    });

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(0, 10);
    }
  });

  it('values external contributions at the same reference FX', () => {
    const openingValue = availableValue([{ currency: 'USD', amount: '1000' }]);

    const closingValue = availableValue([{ currency: 'USD', amount: '1200' }]);

    const contribution = availableValue([{ currency: 'USD', amount: '200' }]);

    const result = calculatePortfolioMwr({
      baselineDate: '2025-01-01',
      endDate: '2026-01-01',
      openingValue,
      closingValue,
      externalFlows: [
        {
          date: '2026-01-01',
          amount: contribution
        }
      ]
    });

    expect(result.status).toBe('CALCULATED');

    if (result.status === 'CALCULATED') {
      expect(result.periodReturn).toBeCloseTo(0, 10);
    }
  });
});
