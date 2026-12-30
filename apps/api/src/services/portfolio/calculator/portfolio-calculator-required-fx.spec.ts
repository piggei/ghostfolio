import { PortfolioResponseFxRateUnavailableError } from '@ghostfolio/api/services/exchange-rate-data/interfaces/portfolio-response-fx-capture.interface';
import { PortfolioSnapshotComputationError } from '@ghostfolio/api/services/portfolio/errors/portfolio-snapshot-computation.error';

import { PortfolioCalculator } from './portfolio-calculator';

interface FxArguments {
  currency: string | undefined;
  date: string;
  rate: number | undefined;
  required?: boolean;
}

describe('PortfolioCalculator required FX contract', () => {
  function resolve(
    args: FxArguments,
    { ngEnabled = true, guarded = false } = {}
  ): number {
    const calculator = Object.create(PortfolioCalculator.prototype);

    Object.assign(calculator, {
      configurationService: {
        get: jest.fn((key: string) => {
          expect(key).toBe('GHOSTFOLIO_NG');

          return ngEnabled;
        })
      },
      currency: 'EUR',
      responseFxCapture: guarded ? {} : undefined
    });

    return calculator.resolveRequiredExchangeRate(args);
  }

  const date = '2025-06-10';

  it('uses identity for the same currency', () => {
    expect(resolve({ currency: 'EUR', date, rate: undefined })).toBe(1);
  });

  it('uses identity even if a same-currency rate is invalid', () => {
    expect(resolve({ currency: 'EUR', date, rate: Number.NaN })).toBe(1);
  });

  it('preserves a valid foreign exchange rate', () => {
    expect(resolve({ currency: 'USD', date, rate: 0.85 })).toBe(0.85);
  });

  it.each([
    undefined,
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY
  ])('rejects invalid required FX rate %s', (rate) => {
    expect(() => {
      resolve({ currency: 'USD', date, rate });
    }).toThrow(PortfolioSnapshotComputationError);
  });

  it.each([undefined, '', '   '])(
    'rejects unknown currency %s even with a valid rate',
    (currency) => {
      expect(() => {
        resolve({ currency, date, rate: 0.85 });
      }).toThrow(PortfolioSnapshotComputationError);
    }
  );

  it('uses a neutral factor for an unnecessary missing conversion', () => {
    expect(
      resolve({
        currency: 'USD',
        date,
        rate: undefined,
        required: false
      })
    ).toBe(1);
  });

  it('uses a neutral factor for an unnecessary unknown-currency conversion', () => {
    expect(
      resolve({
        currency: undefined,
        date,
        rate: 0.85,
        required: false
      })
    ).toBe(1);
  });

  it('preserves valid FX for an optional conversion', () => {
    expect(
      resolve({
        currency: 'USD',
        date,
        rate: 0.85,
        required: false
      })
    ).toBe(0.85);
  });

  it('rejects missing FX with the dedicated guarded-response error', () => {
    expect(() => {
      resolve({ currency: 'USD', date, rate: undefined }, { guarded: true });
    }).toThrow(PortfolioResponseFxRateUnavailableError);
  });

  it('rejects unknown currency with the dedicated guarded-response error', () => {
    expect(() => {
      resolve({ currency: undefined, date, rate: 0.85 }, { guarded: true });
    }).toThrow(PortfolioResponseFxRateUnavailableError);
  });

  it('includes the currency pair and date in the snapshot error', () => {
    expect(() => {
      resolve({ currency: 'USD', date, rate: undefined });
    }).toThrow('Portfolio FX rate unavailable for USDEUR at 2025-06-10');
  });

  it('identifies an unknown source currency explicitly', () => {
    expect(() => {
      resolve({ currency: undefined, date, rate: 0.85 });
    }).toThrow(
      'Portfolio FX rate unavailable: source currency is unknown at 2025-06-10'
    );
  });

  it('preserves the standard-mode missing-rate fallback', () => {
    expect(
      resolve({ currency: 'USD', date, rate: undefined }, { ngEnabled: false })
    ).toBe(1);
  });

  it('preserves the standard-mode supplied rate', () => {
    expect(
      resolve({ currency: undefined, date, rate: 0.85 }, { ngEnabled: false })
    ).toBe(0.85);
  });
});
