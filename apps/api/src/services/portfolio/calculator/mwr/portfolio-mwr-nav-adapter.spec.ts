import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculateMwrFromDailyNav } from './portfolio-mwr-nav-adapter';

function fixture(): DailyNavFinancialResult {
  return {
    mwrPerimeter: { status: 'CERTIFIED' },
    baselineNav: {
      date: '2026-01-01',
      status: 'available',
      nav: '1000'
    },
    accounts: [
      {
        accountId: 'managed-account',
        source: 'managed',
        included: true
      }
    ],
    externalFlows: [
      { date: '2026-01-02', externalNetFlows: '0' },
      { date: '2026-01-03', externalNetFlows: '500' }
    ],
    performance: {
      userId: 'test-user',
      baseCurrency: 'EUR',
      startDate: '2026-01-02',
      endDate: '2026-01-03',
      maxAgeDays: 7,
      days: [
        {
          date: '2026-01-02',
          nav: {
            date: '2026-01-02',
            status: 'available',
            nav: '1000'
          },
          pnl: {
            status: 'available',
            dailyPnl: '0'
          }
        },
        {
          date: '2026-01-03',
          nav: {
            date: '2026-01-03',
            status: 'available',
            nav: '1500'
          },
          pnl: {
            status: 'available',
            dailyPnl: '0'
          }
        }
      ]
    }
  };
}

describe('Daily NAV portfolio MWR adapter', () => {
  it('rejects a structurally uncertified perimeter', () => {
    const result = fixture();

    result.mwrPerimeter = {
      status: 'UNSUPPORTED',
      reason: 'EXCLUDED_SETTLED_ACTIVITY'
    };

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'UNCERTIFIED_PERIMETER'
    });
  });

  it('neutralizes a verified external contribution', () => {
    expect(calculateMwrFromDailyNav(fixture())).toEqual({
      status: 'CALCULATED',
      annualizedReturn: 0,
      periodReturn: 0
    });
  });

  it('preserves verified investment gains', () => {
    const result = fixture();

    result.performance.days[1].nav = {
      date: '2026-01-03',
      status: 'available',
      nav: '1510'
    };

    const mwr = calculateMwrFromDailyNav(result);

    expect(mwr.status).toBe('CALCULATED');

    if (mwr.status === 'CALCULATED') {
      expect(mwr.periodReturn).toBeCloseTo(0.01, 10);
    }
  });

  it('does not require intermediate NAV when flows are verified', () => {
    const result = fixture();

    result.performance.days[0].nav = {
      date: '2026-01-02',
      status: 'unavailable',
      nav: null,
      reason: 'missing_securities_valuation'
    };

    result.performance.days[0].pnl = {
      status: 'unavailable',
      dailyPnl: null,
      reason: 'missing_valuation'
    };

    expect(calculateMwrFromDailyNav(result).status).toBe('CALCULATED');
  });

  it('rejects an unverified external flow', () => {
    const result = fixture();

    result.externalFlows[0].externalNetFlows = null;

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    });
  });

  it('rejects incomplete daily flow coverage', () => {
    const result = fixture();

    result.externalFlows.shift();

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    });
  });

  it('rejects duplicate accounting days', () => {
    const result = fixture();

    result.externalFlows.push(result.externalFlows[1]);

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_EXTERNAL_FLOWS'
    });
  });

  it('rejects missing closing NAV', () => {
    const result = fixture();

    result.performance.days[1].nav = {
      date: '2026-01-03',
      status: 'unavailable',
      nav: null,
      reason: 'missing_cash_balance'
    };

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNAVAILABLE',
      reason: 'MISSING_VALUATION'
    });
  });

  it('distinguishes legacy accounts', () => {
    const result = fixture();

    result.accounts[0].source = 'legacy';

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'LEGACY_CASH'
    });
  });

  it('distinguishes mixed managed and legacy accounts', () => {
    const result = fixture();

    result.accounts.push({
      accountId: 'legacy-account',
      source: 'legacy',
      included: true
    });

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'LEGACY_CASH'
    });
  });

  it('rejects an uncertified excluded cash perimeter', () => {
    const result = fixture();

    result.accounts[0].included = false;

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'EXCLUDED_CASH'
    });
  });

  it('does not certify an empty account inventory', () => {
    const result = fixture();

    result.accounts = [];

    expect(calculateMwrFromDailyNav(result)).toEqual({
      status: 'UNSUPPORTED_PERIMETER',
      reason: 'UNVERIFIED_ACCOUNTS'
    });
  });
});
