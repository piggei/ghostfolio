import { Big } from 'big.js';

import type { MwrCurrencyAmount } from './portfolio-mwr-constant-fx';
import { calculateMwrFxAdjustment } from './portfolio-mwr-fx-adjustment';

const referenceRates = new Map<string, string | null>([
  ['USD', '0.9'],
  ['GBP', '1.2']
]);

const marketRates = new Map<string, string | null>([
  ['USD', '0.95'],
  ['GBP', '1.25']
]);

function adjust(
  legs: MwrCurrencyAmount[],
  reference = referenceRates,
  market = marketRates
) {
  return calculateMwrFxAdjustment({
    legs,
    baseCurrency: 'EUR',
    referenceRates: reference,
    marketRates: market
  });
}

describe('Portfolio MWR internal FX adjustment', () => {
  it.each([
    ['-1000', '950', '50', '0'],
    ['-1000', '945', '50', '-5'],
    ['-500', '475', '25', '0'],
    ['-500', '470', '25', '-5'],
    ['1000', '-950', '-50', '0'],
    ['1000', '-955', '-50', '-5']
  ])(
    'preserves conversion %s USD and %s EUR',
    (usd, eur, adjustment, residual) => {
      expect(
        adjust([
          { currency: 'USD', amount: usd },
          { currency: 'EUR', amount: eur }
        ])
      ).toEqual({
        status: 'AVAILABLE',
        adjustment,
        marketResidual: residual
      });
    }
  );

  it('neutralizes a foreign currency depreciation', () => {
    expect(
      adjust(
        [
          { currency: 'USD', amount: '-1000' },
          { currency: 'EUR', amount: '850' }
        ],
        referenceRates,
        new Map([['USD', '0.85']])
      )
    ).toEqual({
      status: 'AVAILABLE',
      adjustment: '-50',
      marketResidual: '0'
    });
  });

  it('supports conversions between foreign currencies', () => {
    expect(
      adjust([
        { currency: 'USD', amount: '-1000' },
        { currency: 'GBP', amount: '760' }
      ])
    ).toEqual({
      status: 'AVAILABLE',
      adjustment: '12',
      marketResidual: '0'
    });
  });

  it('preserves same-currency internal transfers', () => {
    expect(
      adjust([
        { currency: 'CHF', amount: '-1000' },
        { currency: 'CHF', amount: '1000' }
      ])
    ).toEqual({
      status: 'AVAILABLE',
      adjustment: '0',
      marketResidual: '0'
    });
  });

  it('rejects inconsistent same-currency principal', () => {
    expect(
      adjust([
        { currency: 'EUR', amount: '-1000' },
        { currency: 'EUR', amount: '990' }
      ])
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INVALID_CONVERSION'
    });
  });

  it.each([
    [],
    [{ currency: 'USD', amount: '-1000' }],
    [
      { currency: 'USD', amount: '-1000' },
      { currency: 'EUR', amount: '-950' }
    ],
    [
      { currency: 'USD', amount: '0' },
      { currency: 'EUR', amount: '950' }
    ],
    [
      { currency: 'USD', amount: 'invalid' },
      { currency: 'EUR', amount: '950' }
    ]
  ])('rejects invalid conversion legs %j', (...args) => {
    // Jest expands array rows into individual arguments.
    const legs = args as MwrCurrencyAmount[];

    expect(adjust(legs)).toEqual({
      status: 'UNAVAILABLE',
      reason: 'INVALID_CONVERSION'
    });
  });

  it('rejects missing reference FX', () => {
    expect(
      adjust(
        [
          { currency: 'USD', amount: '-1000' },
          { currency: 'EUR', amount: '950' }
        ],
        new Map()
      )
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_REFERENCE_VALUATION'
    });
  });

  it('rejects missing market FX', () => {
    expect(
      adjust(
        [
          { currency: 'USD', amount: '-1000' },
          { currency: 'EUR', amount: '950' }
        ],
        referenceRates,
        new Map()
      )
    ).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_MARKET_VALUATION'
    });
  });

  it('preserves explicit conversion fees in the NAV', () => {
    const result = adjust([
      { currency: 'USD', amount: '-1000' },
      { currency: 'EUR', amount: '950' }
    ]);

    expect(result.status).toBe('AVAILABLE');

    if (result.status === 'AVAILABLE') {
      const closingNav = new Big('945');
      const neutralized = closingNav.minus(result.adjustment);

      expect(neutralized.toFixed()).toBe('895');
    }
  });

  it('accumulates successive conversion adjustments', () => {
    const first = adjust([
      { currency: 'USD', amount: '-1000' },
      { currency: 'EUR', amount: '950' }
    ]);

    const second = adjust([
      { currency: 'EUR', amount: '-950' },
      { currency: 'GBP', amount: '760' }
    ]);

    expect(first.status).toBe('AVAILABLE');
    expect(second.status).toBe('AVAILABLE');

    if (first.status === 'AVAILABLE' && second.status === 'AVAILABLE') {
      const correction = new Big(first.adjustment).plus(second.adjustment);

      expect(correction.toFixed()).toBe('12');

      const closingNav = new Big('760').times('1.2');

      expect(closingNav.minus(correction).toFixed()).toBe('900');
    }
  });

  it('does not mutate the supplied data', () => {
    const legs = [
      { currency: 'USD', amount: '-1000' },
      { currency: 'EUR', amount: '950' }
    ];

    const before = JSON.stringify(legs);
    const referenceBefore = [...referenceRates];
    const marketBefore = [...marketRates];

    adjust(legs);

    expect(JSON.stringify(legs)).toBe(before);
    expect([...referenceRates]).toEqual(referenceBefore);
    expect([...marketRates]).toEqual(marketBefore);
  });
});
