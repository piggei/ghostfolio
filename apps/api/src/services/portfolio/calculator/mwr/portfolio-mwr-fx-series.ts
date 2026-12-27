import type { DailyNavCurrencyData } from '../../daily-nav-orchestrator.service';
import { valueAtConstantFx } from './portfolio-mwr-constant-fx';

export interface PortfolioMwrFxDay {
  date: string;
  nav: string | null;
  externalNetFlows: string | null;
  fxAdjustment: string | null;
}

export interface PortfolioMwrFxSeries {
  referenceDate: string;
  days: PortfolioMwrFxDay[];
}

/**
 * Builds a constant-currency valuation series.
 *
 * This series is not, by itself, a certification
 * of currency-neutral investment performance.
 */
export function buildPortfolioMwrFxSeries({
  currencyData,
  baseCurrency
}: {
  currencyData: DailyNavCurrencyData;
  baseCurrency: string;
}): PortfolioMwrFxSeries {
  const referenceRates = new Map(Object.entries(currencyData.referenceRates));

  const days = currencyData.days.map((day) => {
    const valuation =
      day.securities === null ||
      day.cash === null ||
      day.pendingSettlements === null
        ? null
        : valueAtConstantFx({
            amounts: [
              ...day.securities,
              ...day.cash,
              ...(day.pendingSettlements ?? [])
            ],
            baseCurrency,
            referenceRates
          });

    const flows =
      day.externalFlows === null
        ? null
        : valueAtConstantFx({
            amounts: day.externalFlows,
            baseCurrency,
            referenceRates
          });

    return {
      date: day.date,
      nav: valuation?.status === 'AVAILABLE' ? valuation.value : null,
      externalNetFlows: flows?.status === 'AVAILABLE' ? flows.value : null,
      fxAdjustment: day.fxAdjustment ?? null
    };
  });

  return {
    referenceDate: currencyData.referenceDate,
    days
  };
}
