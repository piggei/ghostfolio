import type { HoldingBalance } from './interfaces/holding-balance.interface';
import type { HoldingBalancesAtDate } from './interfaces/holding-balances-at-date.interface';

export type DailySecuritiesHoldingsResult =
  | {
      date: string;
      status: 'available';
      sourceDate: string;
      holdings: HoldingBalance[];
    }
  | {
      date: string;
      status: 'unavailable';
      reason: 'missing_holdings_history';
      holdings: [];
    };

function validateCivilDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new RangeError('Invalid holdings date');
  }

  const parsed = new Date(`${date}T00:00:00.000Z`);

  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    throw new RangeError('Invalid holdings date');
  }
}

/**
 * Selects securities held at the close of a calendar day.
 *
 * Historical quantities are supplied by Ghostfolio's existing
 * PortfolioCalculator and are never recalculated here.
 *
 * CASH positions are excluded because managed cash is valued separately
 * from its decimal ledger.
 *
 * The caller must ensure that the supplied history covers the portfolio
 * scope and contains all relevant activities.
 */
/**
 * Calculation-local index for immutable holdings history.
 * The first snapshot on a duplicate date wins.
 */
export class DailySecuritiesHoldingsLookup {
  private readonly indexes = new WeakMap<
    readonly HoldingBalancesAtDate[],
    HoldingBalancesAtDate[]
  >();

  public findLatest(
    date: string,
    history: readonly HoldingBalancesAtDate[]
  ): HoldingBalancesAtDate | undefined {
    let prepared = this.indexes.get(history);

    if (!prepared) {
      const byDate = new Map<string, HoldingBalancesAtDate>();

      for (const snapshot of history) {
        validateCivilDate(snapshot.date);

        if (!byDate.has(snapshot.date)) {
          byDate.set(snapshot.date, snapshot);
        }
      }

      prepared = [...byDate.values()].sort((a, b) =>
        a.date < b.date ? -1 : a.date > b.date ? 1 : 0
      );

      this.indexes.set(history, prepared);
    }

    let low = 0;
    let high = prepared.length;

    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);

      if (prepared[middle].date <= date) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    return prepared[low - 1];
  }
}

export function selectDailySecuritiesHoldings({
  date,
  history,
  lookup
}: {
  date: string;
  history: readonly HoldingBalancesAtDate[];
  lookup?: DailySecuritiesHoldingsLookup;
}): DailySecuritiesHoldingsResult {
  validateCivilDate(date);

  let latest: HoldingBalancesAtDate | undefined;

  if (lookup) {
    latest = lookup.findLatest(date, history);
  } else {
    for (const snapshot of history) {
      validateCivilDate(snapshot.date);

      if (
        snapshot.date <= date &&
        (latest === undefined || snapshot.date > latest.date)
      ) {
        latest = snapshot;
      }
    }
  }

  if (!latest) {
    return {
      date,
      status: 'unavailable',
      reason: 'missing_holdings_history',
      holdings: []
    };
  }

  const holdings = latest.holdings.filter((holding) => {
    return (
      holding.assetSubClass !== 'CASH' &&
      holding.includeInHoldings &&
      !holding.quantity.eq(0)
    );
  });

  return {
    date,
    status: 'available',
    sourceDate: latest.date,
    holdings
  };
}
