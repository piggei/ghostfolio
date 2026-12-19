import { PortfolioPerformance } from '@ghostfolio/common/interfaces';

import { resolvePerformanceValue } from './portfolio-performance-value';

describe('F02 server-provided portfolio value and privacy', () => {
  const performance = {
    currentValueInBaseCurrency: 30,
    currentNetWorth: 130,
    totalCashInBaseCurrency: 100,
    netPerformancePercentageWithCurrencyEffect: 0.12
  } as PortfolioPerformance;
  it('keeps the legacy investment value when no cash perimeter is requested', () => {
    expect(resolvePerformanceValue(performance, { showDetails: true })).toBe(
      30
    );
  });
  it('uses net worth including cash, and removes cash only when explicitly selected', () => {
    expect(
      resolvePerformanceValue(performance, {
        showDetails: true,
        includeCash: true
      })
    ).toBe(130);
    expect(
      resolvePerformanceValue(performance, {
        showDetails: true,
        includeCash: false
      })
    ).toBe(30);
  });
  it('displays a liquid-only portfolio and a measured zero', () => {
    expect(
      resolvePerformanceValue(
        { ...performance, currentValueInBaseCurrency: 0, currentNetWorth: 100 },
        { showDetails: true, includeCash: true }
      )
    ).toBe(100);
    expect(
      resolvePerformanceValue(
        { ...performance, currentNetWorth: 0 },
        { showDetails: true, includeCash: true }
      )
    ).toBe(0);
  });
  it.each([undefined, true, false])(
    'never shows money in Presenter/Zen even if the server sends it (%s)',
    (includeCash) => {
      expect(
        resolvePerformanceValue(performance, {
          showDetails: false,
          includeCash
        })
      ).toBe(12);
    }
  );
  it('keeps unavailable returns unavailable and accepts an actual zero', () => {
    expect(
      resolvePerformanceValue(
        { ...performance, netPerformancePercentageWithCurrencyEffect: null },
        { showDetails: false }
      )
    ).toBeNull();
    expect(
      resolvePerformanceValue(
        { ...performance, netPerformancePercentageWithCurrencyEffect: 0 },
        { showDetails: false }
      )
    ).toBe(0);
  });
  it('supports older response contracts without patrimonial fields', () => {
    expect(
      resolvePerformanceValue(
        { currentValueInBaseCurrency: 30 } as PortfolioPerformance,
        { showDetails: true, includeCash: true }
      )
    ).toBe(30);
  });
  it('does not replace a partial patrimonial response with the investment value', () => {
    expect(
      resolvePerformanceValue(
        { ...performance, currentNetWorth: undefined },
        { showDetails: true, includeCash: true }
      )
    ).toBeNull();
    expect(
      resolvePerformanceValue(
        { ...performance, totalCashInBaseCurrency: undefined },
        { showDetails: true, includeCash: false }
      )
    ).toBeNull();
  });
  it.each([NaN, Infinity, -Infinity])(
    'rejects non-finite monetary and percentage values (%s)',
    (value) => {
      expect(
        resolvePerformanceValue(
          { ...performance, currentNetWorth: value },
          { showDetails: true, includeCash: true }
        )
      ).toBeNull();
      expect(
        resolvePerformanceValue(
          { ...performance, netPerformancePercentageWithCurrencyEffect: value },
          { showDetails: false }
        )
      ).toBeNull();
    }
  );
});
