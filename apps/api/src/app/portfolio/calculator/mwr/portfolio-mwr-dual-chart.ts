import type { DailyNavFinancialResult } from '../../daily-nav-orchestrator.service';
import { calculatePortfolioMwrChart } from './portfolio-mwr-chart';
import { buildPortfolioMwrFxSeries } from './portfolio-mwr-fx-series';

export interface PortfolioMwrDualChartPoint {
  date: string;
  withCurrencyEffect: number | null;
  withoutCurrencyEffect: number | null;
  annualizedWithCurrencyEffect: number | null;
  annualizedWithoutCurrencyEffect: number | null;
}

export type PortfolioMwrDualChartResult =
  | { status: 'LEGACY' }
  | {
      status: 'HANDLED';
      points: PortfolioMwrDualChartPoint[];
    };

/**
 * Calculates actual and certified constant-currency
 * MWR from the same financial acquisition.
 */
export function calculatePortfolioMwrDualChart(
  financial: DailyNavFinancialResult,
  dates: readonly string[]
): PortfolioMwrDualChartResult {
  const actual = calculatePortfolioMwrChart(financial, dates);

  if (actual.status === 'LEGACY') {
    return actual;
  }

  const points: PortfolioMwrDualChartPoint[] = actual.points.map(
    ({ date, periodReturn, annualizedReturn }) => ({
      date,
      withCurrencyEffect: periodReturn,
      withoutCurrencyEffect: null,
      annualizedWithCurrencyEffect: annualizedReturn,
      annualizedWithoutCurrencyEffect: null
    })
  );

  const { currencyData, performance, baselineNav } = financial;

  if (
    financial.mwrPerimeter.status !== 'CERTIFIED' ||
    !currencyData?.certification ||
    currencyData.referenceDate !== baselineNav.date
  ) {
    return { status: 'HANDLED', points };
  }

  const series = buildPortfolioMwrFxSeries({
    currencyData,
    baseCurrency: performance.baseCurrency
  });

  const byDate = new Map(series.days.map((day) => [day.date, day]));

  const certification = new Map(
    currencyData.certification.map(({ date, status }) => [date, status])
  );

  if (
    byDate.size !== series.days.length ||
    certification.size !== currencyData.certification.length ||
    certification.size !== performance.days.length ||
    series.days.length !== performance.days.length + 1
  ) {
    return { status: 'HANDLED', points };
  }

  const opening = byDate.get(baselineNav.date);

  if (baselineNav.status !== 'available' || opening?.nav == null) {
    return { status: 'HANDLED', points };
  }

  const eligibleDates = new Set<string>();
  let verified = true;

  for (const { date } of performance.days) {
    const day = byDate.get(date);

    if (
      day?.externalNetFlows == null ||
      certification.get(date) !== 'VERIFIED'
    ) {
      verified = false;
    }

    if (verified && day?.nav !== null && day?.nav !== undefined) {
      eligibleDates.add(date);
    }
  }

  const eligible = dates.filter((date) => eligibleDates.has(date));

  if (eligible.length === 0) {
    return { status: 'HANDLED', points };
  }

  const neutralFinancial: DailyNavFinancialResult = {
    ...financial,
    baselineNav: {
      ...baselineNav,
      nav: opening.nav
    },
    externalFlows: financial.externalFlows.map((flow) => ({
      ...flow,
      externalNetFlows: byDate.get(flow.date)?.externalNetFlows ?? null
    })),
    performance: {
      ...performance,
      days: performance.days.map((day) => {
        const valuation = byDate.get(day.date);

        if (day.nav.status !== 'available' || valuation?.nav == null) {
          return day;
        }

        return {
          ...day,
          nav: {
            ...day.nav,
            nav: valuation.nav
          }
        };
      })
    }
  };

  const neutral = calculatePortfolioMwrChart(neutralFinancial, eligible);

  if (neutral.status === 'HANDLED') {
    const neutralByDate = new Map(
      neutral.points.map((point) => [point.date, point])
    );

    for (const point of points) {
      if (point.withCurrencyEffect !== null) {
        const neutralPoint = neutralByDate.get(point.date);
        point.withoutCurrencyEffect = neutralPoint?.periodReturn ?? null;
        point.annualizedWithoutCurrencyEffect =
          neutralPoint?.annualizedReturn ?? null;
      }
    }
  }

  return { status: 'HANDLED', points };
}
