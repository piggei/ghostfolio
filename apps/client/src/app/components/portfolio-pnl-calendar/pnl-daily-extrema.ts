/** CSS pixels, independent of the canvas device-pixel ratio. */
export const DAILY_EXTREMUM_RADIUS = 2.5;
export const DAILY_EXTREMUM_STROKE = 2;

export interface DailyExtremaPlan {
  dense: boolean;
  indices: number[];
}

/**
 * Decorate original observations, never aggregate financial values. Category
 * centres share equal time slots. Keep both signs in every six-pixel interval;
 * equal extrema choose the first original observation deterministically.
 * O(n + width) time, O(width) additional storage; input is never modified.
 */
export function selectDailyExtrema(
  values: readonly (number | null)[],
  width: number
): DailyExtremaPlan {
  if (!Number.isFinite(width) || width <= 0 || values.length <= width / 4) {
    return { dense: false, indices: [] };
  }
  const bins = Math.max(1, Math.floor(width / 6));
  const positive: (number | undefined)[] = new Array<number | undefined>(bins);
  const negative: (number | undefined)[] = new Array<number | undefined>(bins);
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    if (value === null || !Number.isFinite(value) || value === 0) continue;
    const bin = Math.min(
      bins - 1,
      Math.floor(((index + 0.5) * bins) / values.length)
    );
    const candidates = value > 0 ? positive : negative;
    const previous = candidates[bin];
    const previousValue = previous === undefined ? undefined : values[previous];
    if (
      previousValue === undefined ||
      previousValue === null ||
      (value > 0 ? value > previousValue : value < previousValue)
    ) {
      candidates[bin] = index;
    }
  }
  const indices: number[] = [];
  for (let bin = 0; bin < bins; bin++) {
    const high = positive[bin];
    const low = negative[bin];
    if (high !== undefined && low !== undefined) {
      indices.push(Math.min(high, low), Math.max(high, low));
    } else if (high !== undefined) {
      indices.push(high);
    } else if (low !== undefined) {
      indices.push(low);
    }
  }
  return { dense: true, indices };
}

/** Hit a visible original extremum, not an unrelated subpixel neighbour. */
export function findDailyExtremumHit(
  indices: readonly number[],
  values: readonly (number | null)[],
  pointer: { x: number; y: number },
  coordinates: {
    zero: number;
    x(index: number): number;
    y(value: number): number;
  }
): number | undefined {
  let nearest: number | undefined;
  let distance = Number.POSITIVE_INFINITY;
  const tolerance = DAILY_EXTREMUM_RADIUS + 2;
  for (const index of indices) {
    const value = values[index];
    if (value === null || !Number.isFinite(value)) continue;
    const x = coordinates.x(index);
    const y = coordinates.y(value);
    if (
      Math.abs(pointer.x - x) > tolerance ||
      pointer.y < Math.min(y, coordinates.zero) - tolerance ||
      pointer.y > Math.max(y, coordinates.zero) + tolerance
    )
      continue;
    const next = Math.hypot(pointer.x - x, pointer.y - y);
    if (next < distance) {
      nearest = index;
      distance = next;
    }
  }
  return nearest;
}
