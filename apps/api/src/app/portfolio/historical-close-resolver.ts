export interface HistoricalCloseObservation {
  date: string;
  marketPrice: number;
  state: 'CLOSE' | 'INTRADAY';
  isCarriedForward: boolean;
}

export interface HistoricalCloseInput {
  lookup?: HistoricalCloseLookup;
  date: string;
  observations: readonly HistoricalCloseObservation[];
  maxAgeDays: number;
}

export type HistoricalCloseResult =
  | {
      status: 'available';
      price: string;
      sourceDate: string;
    }
  | {
      status: 'unavailable';
      price: null;
      reason:
        | 'missing_price'
        | 'missing_original_close'
        | 'stale_price'
        | 'invalid_price';
    };

function parseCivilDate(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError('Historical close dates must use YYYY-MM-DD');
  }

  const timestamp = Date.parse(`${value}T00:00:00.000Z`);

  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw new RangeError('Invalid historical close date');
  }

  return timestamp;
}

/**
 * Resolves the latest genuine CLOSE at or before a requested civil date.
 *
 * Carried-forward rows can indicate that an earlier price was propagated,
 * but cannot establish a new original closing date.
 *
 * The caller must supply sufficient historical lookback to locate the
 * genuine close. The function never fetches or synthesizes market data.
 */

interface PreparedHistoricalClose {
  originals: {
    timestamp: number;
    observation: HistoricalCloseObservation;
  }[];
  firstCarriedForward: number;
}

/**
 * Request-local index for immutable historical observations.
 *
 * No global state or cross-request reuse.
 * The last original observation on a duplicate date wins.
 */
export class HistoricalCloseLookup {
  private readonly civilDates = new Map<string, number>();

  private parseDate(value: string): number {
    const cached = this.civilDates.get(value);

    if (cached !== undefined) {
      return cached;
    }

    const timestamp = parseCivilDate(value);

    this.civilDates.set(value, timestamp);

    return timestamp;
  }

  private readonly indexes = new WeakMap<
    readonly HistoricalCloseObservation[],
    PreparedHistoricalClose
  >();

  public resolve(input: HistoricalCloseInput): HistoricalCloseResult {
    const { date, observations, maxAgeDays } = input;
    const requestedTimestamp = this.parseDate(date);

    if (!Number.isInteger(maxAgeDays) || maxAgeDays < 0) {
      throw new RangeError('maxAgeDays must be a non-negative integer');
    }

    let prepared = this.indexes.get(observations);

    if (!prepared) {
      const originals = new Map<number, HistoricalCloseObservation>();

      let firstCarriedForward = Number.POSITIVE_INFINITY;

      for (const observation of observations) {
        const timestamp = this.parseDate(observation.date);

        if (observation.state !== 'CLOSE') {
          continue;
        }

        if (observation.isCarriedForward) {
          firstCarriedForward = Math.min(firstCarriedForward, timestamp);

          continue;
        }

        originals.set(timestamp, { ...observation });
      }

      prepared = {
        originals: [...originals.entries()]
          .sort(([a], [b]) => a - b)
          .map(([timestamp, observation]) => ({
            timestamp,
            observation
          })),
        firstCarriedForward
      };

      this.indexes.set(observations, prepared);
    }

    // Upper bound: first original close after the request.
    let low = 0;
    let high = prepared.originals.length;

    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);

      if (prepared.originals[middle].timestamp <= requestedTimestamp) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    const latest = prepared.originals[low - 1];

    if (!latest) {
      return {
        status: 'unavailable',
        price: null,
        reason:
          prepared.firstCarriedForward <= requestedTimestamp
            ? 'missing_original_close'
            : 'missing_price'
      };
    }

    const { observation, timestamp } = latest;

    if (
      !Number.isFinite(observation.marketPrice) ||
      observation.marketPrice <= 0
    ) {
      return {
        status: 'unavailable',
        price: null,
        reason: 'invalid_price'
      };
    }

    const ageDays = (requestedTimestamp - timestamp) / 86400000;

    if (ageDays > maxAgeDays) {
      return {
        status: 'unavailable',
        price: null,
        reason: 'stale_price'
      };
    }

    return {
      status: 'available',
      price: observation.marketPrice.toString(),
      sourceDate: observation.date
    };
  }
}

export function resolveHistoricalClose({
  date,
  observations,
  maxAgeDays,
  lookup
}: HistoricalCloseInput): HistoricalCloseResult {
  if (lookup) {
    return lookup.resolve({ date, observations, maxAgeDays });
  }

  const requestedTimestamp = parseCivilDate(date);

  if (!Number.isInteger(maxAgeDays) || maxAgeDays < 0) {
    throw new RangeError('maxAgeDays must be a non-negative integer');
  }

  let latestOriginal: HistoricalCloseObservation | undefined;
  let latestOriginalTimestamp = Number.NEGATIVE_INFINITY;
  let hasCarriedForward = false;

  for (const observation of observations) {
    const observationTimestamp = parseCivilDate(observation.date);

    if (
      observationTimestamp > requestedTimestamp ||
      observation.state !== 'CLOSE'
    ) {
      continue;
    }

    if (observation.isCarriedForward) {
      hasCarriedForward = true;
      continue;
    }

    if (observationTimestamp >= latestOriginalTimestamp) {
      latestOriginal = observation;
      latestOriginalTimestamp = observationTimestamp;
    }
  }

  if (!latestOriginal) {
    return {
      status: 'unavailable',
      price: null,
      reason: hasCarriedForward ? 'missing_original_close' : 'missing_price'
    };
  }

  if (
    !Number.isFinite(latestOriginal.marketPrice) ||
    latestOriginal.marketPrice <= 0
  ) {
    return {
      status: 'unavailable',
      price: null,
      reason: 'invalid_price'
    };
  }

  const ageDays = (requestedTimestamp - latestOriginalTimestamp) / 86400000;

  if (ageDays > maxAgeDays) {
    return {
      status: 'unavailable',
      price: null,
      reason: 'stale_price'
    };
  }

  return {
    status: 'available',
    price: latestOriginal.marketPrice.toString(),
    sourceDate: latestOriginal.date
  };
}
