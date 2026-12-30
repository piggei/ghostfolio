import type { DailyNavCurrencyData } from '../../daily-nav-orchestrator.service';
import { buildPortfolioMwrFxSeries } from './portfolio-mwr-fx-series';

function fixture(): DailyNavCurrencyData {
  return {
    referenceDate: '2025-01-01',
    referenceRates: {
      EUR: '1',
      USD: '0.9',
      GBP: '1.2'
    },
    days: [
      {
        date: '2025-01-01',
        securities: [{ currency: 'USD', amount: '1000' }],
        cash: [{ currency: 'EUR', amount: '100' }],
        externalFlows: null
      },
      {
        date: '2025-01-02',
        securities: [{ currency: 'USD', amount: '1100' }],
        cash: [{ currency: 'EUR', amount: '100' }],
        externalFlows: [],
        fxAdjustment: '0'
      },
      {
        date: '2025-01-03',
        securities: [{ currency: 'USD', amount: '1100' }],
        cash: [
          { currency: 'EUR', amount: '100' },
          { currency: 'GBP', amount: '500' }
        ],
        externalFlows: [{ currency: 'GBP', amount: '500' }],
        fxAdjustment: '0'
      }
    ]
  };
}

function calculate(currencyData = fixture()) {
  return buildPortfolioMwrFxSeries({
    currencyData,
    baseCurrency: 'EUR'
  });
}

describe('Portfolio MWR constant FX series', () => {
  it('builds a complete constant-currency series', () => {
    expect(calculate()).toEqual({
      referenceDate: '2025-01-01',
      days: [
        {
          date: '2025-01-01',
          nav: '1000',
          externalNetFlows: null,
          fxAdjustment: null
        },
        {
          date: '2025-01-02',
          nav: '1090',
          externalNetFlows: '0',
          fxAdjustment: '0'
        },
        {
          date: '2025-01-03',
          nav: '1690',
          externalNetFlows: '600',
          fxAdjustment: '0'
        }
      ]
    });
  });

  it('values signed pending settlements at the reference rate', () => {
    const input = fixture();
    input.days[1].pendingSettlements = [{ currency: 'USD', amount: '-100' }];
    expect(calculate(input).days[1].nav).toBe('1000');
    expect(calculate(input).days[1].externalNetFlows).toBe('0');
  });

  it('preserves unavailable pending settlements instead of using zero', () => {
    const input = fixture();
    input.days[1].pendingSettlements = null;
    expect(calculate(input).days[1].nav).toBeNull();
  });

  it('requires reference FX for a nonzero payable in an additional currency', () => {
    const input = fixture();
    input.days[1].pendingSettlements = [{ currency: 'JPY', amount: '-100' }];
    expect(calculate(input).days[1].nav).toBeNull();
  });

  it('preserves missing securities valuations', () => {
    const input = fixture();

    input.days[1].securities = null;

    expect(calculate(input).days[1].nav).toBeNull();
  });

  it('preserves missing cash valuations', () => {
    const input = fixture();

    input.days[1].cash = null;

    expect(calculate(input).days[1].nav).toBeNull();
  });

  it('preserves missing external flow classification', () => {
    const input = fixture();

    input.days[1].externalFlows = null;

    expect(calculate(input).days[1].externalNetFlows).toBeNull();
  });

  it('distinguishes verified zero flows from missing flows', () => {
    const result = calculate();

    expect(result.days[0].externalNetFlows).toBeNull();
    expect(result.days[1].externalNetFlows).toBe('0');
  });

  it('preserves zero patrimonial valuations', () => {
    const input = fixture();

    input.days[1].securities = [];
    input.days[1].cash = [];

    expect(calculate(input).days[1].nav).toBe('0');
  });

  it('rejects missing reference rates for securities', () => {
    const input = fixture();

    input.referenceRates.USD = null;

    expect(calculate(input).days[1].nav).toBeNull();
  });

  it('rejects missing reference rates for external flows', () => {
    const input = fixture();

    input.referenceRates.GBP = null;

    expect(calculate(input).days[2].externalNetFlows).toBeNull();
  });

  it('preserves negative external flows', () => {
    const input = fixture();

    input.days[1].externalFlows = [{ currency: 'USD', amount: '-100' }];

    expect(calculate(input).days[1].externalNetFlows).toBe('-90');
  });

  it('preserves conversion adjustments separately', () => {
    const input = fixture();

    input.days[1].fxAdjustment = '50';

    const result = calculate(input);

    expect(result.days[1].nav).toBe('1090');
    expect(result.days[1].fxAdjustment).toBe('50');
    expect(result.days[1].externalNetFlows).toBe('0');
  });

  it('preserves unavailable conversion adjustments', () => {
    const input = fixture();

    input.days[1].fxAdjustment = null;

    expect(calculate(input).days[1].fxAdjustment).toBeNull();
  });

  it('does not silently replace invalid amounts with zero', () => {
    const input = fixture();

    input.days[1].cash = [{ currency: 'EUR', amount: 'invalid' }];

    expect(calculate(input).days[1].nav).toBeNull();
  });

  it('preserves the original financial acquisition', () => {
    const input = fixture();
    const before = JSON.stringify(input);

    calculate(input);

    expect(JSON.stringify(input)).toBe(before);
  });

  it('preserves the requested observation order', () => {
    const input = fixture();

    input.days.reverse();

    expect(calculate(input).days.map(({ date }) => date)).toEqual(
      input.days.map(({ date }) => date)
    );
  });

  it('preserves an empty acquisition', () => {
    const input = fixture();

    input.days = [];

    expect(calculate(input).days).toEqual([]);
  });
});
