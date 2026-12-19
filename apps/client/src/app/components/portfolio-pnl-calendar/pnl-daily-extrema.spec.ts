import { findDailyExtremumHit, selectDailyExtrema } from './pnl-daily-extrema';

const sizes = [1828, 7307];
const widths = [360, 600, 1200];
const cases = sizes.flatMap((size) => widths.map((width) => [size, width]));

describe('F03.1 daily original extrema decoration', () => {
  it.each(widths)(
    'preserves native short-period rendering at %i px',
    (width) => {
      const values = Object.freeze([null, 0, 100, -90, 0]);
      expect(selectDailyExtrema(values, width)).toEqual({
        dense: false,
        indices: []
      });
      expect(values).toEqual([null, 0, 100, -90, 0]);
    }
  );
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'waits for a finite nonzero layout width: %s',
    (width) => {
      expect(selectDailyExtrema([100, -100], width).indices).toEqual([]);
    }
  );
  it.each(cases)(
    'keeps the only positive event in %i days at %i px',
    (size, width) => {
      const values = new Array<number | null>(size).fill(0);
      const index = Math.floor(size / 2);
      values[index] = 100;
      Object.freeze(values);
      expect(selectDailyExtrema(values, width).indices).toEqual([index]);
      expect(values[index]).toBe(100);
    }
  );
  it.each(cases)(
    'keeps the only negative event in %i days at %i px',
    (size, width) => {
      const values = new Array<number | null>(size).fill(0);
      const index = Math.floor(size / 2);
      values[index] = -100;
      expect(selectDailyExtrema(Object.freeze(values), width).indices).toEqual([
        index
      ]);
    }
  );
  it.each(cases)(
    'preserves opposite extrema without cancellation: %i/%i',
    (size, width) => {
      const values = new Array<number | null>(size).fill(0);
      const index = Math.floor(size / 2) + 2;
      values[index] = 100;
      values[index + 1] = -100;
      values[index + 2] = 20;
      values[index + 3] = -30;
      expect(selectDailyExtrema(Object.freeze(values), width).indices).toEqual([
        index,
        index + 1
      ]);
    }
  );
  it.each(cases)('keeps exact history boundaries: %i/%i', (size, width) => {
    const values = new Array<number | null>(size).fill(0);
    values[0] = 70;
    values[size - 1] = -80;
    expect(selectDailyExtrema(Object.freeze(values), width).indices).toEqual([
      0,
      size - 1
    ]);
  });
  it.each(cases)(
    'does not invent extrema for zero or unavailable series: %i/%i',
    (size, width) => {
      const zero = Object.freeze(new Array<number | null>(size).fill(0));
      const missing = Object.freeze(new Array<number | null>(size).fill(null));
      expect(selectDailyExtrema(zero, width).indices).toEqual([]);
      expect(selectDailyExtrema(missing, width).indices).toEqual([]);
      expect(zero.every((v) => v === 0)).toBe(true);
      expect(missing.every((v) => v === null)).toBe(true);
    }
  );
  it.each(cases)(
    'bounds decoration and retains bin extrema in a mixed series: %i/%i',
    (size, width) => {
      const values = Object.freeze(
        Array.from({ length: size }, (_, i) =>
          i % 4 === 0 ? null : i % 4 === 1 ? 0 : i % 4 === 2 ? i : -i
        )
      );
      const before = [...values];
      const plan = selectDailyExtrema(values, width);
      expect(plan.indices.length).toBeLessThanOrEqual(
        2 * Math.floor(width / 6)
      );
      const selected = new Set(plan.indices);
      const slots = Math.floor(width / 6);
      for (let bin = 0; bin < slots; bin++) {
        const points = values.flatMap((value, i) =>
          Math.floor(((i + 0.5) * slots) / size) === bin &&
          value !== null &&
          value !== 0
            ? [{ index: i, value }]
            : []
        );
        for (const sign of [-1, 1]) {
          const matching = points.filter(
            ({ value }) => Math.sign(value) === sign
          );
          if (matching.length) {
            const extreme = matching.reduce((a, b) =>
              sign * a.value >= sign * b.value ? a : b
            );
            expect(selected.has(extreme.index)).toBe(true);
          }
        }
      }
      expect(values).toEqual(before);
    }
  );
  it('recomputes at native/dense and interval boundaries after resize', () => {
    const values = new Array<number | null>(120).fill(0);
    values[3] = 10;
    values[5] = 20;
    expect(selectDailyExtrema(values, 600).dense).toBe(false);
    expect(selectDailyExtrema(values, 360).dense).toBe(true);
    expect(selectDailyExtrema(values, 12).indices).toEqual([5]);
    expect(selectDailyExtrema(values, 360).indices).toEqual([3, 5]);
  });
  it('keeps equal extrema deterministic, ignores invalid values without changing them', () => {
    const values = Object.freeze([100, 100, null, 0, Number.NaN, -80, -80]);
    expect(selectDailyExtrema(values, 1).indices).toEqual([0, 5]);
    expect(Number.isNaN(values[4])).toBe(true);
  });
  it('hits original positive and negative observations and leaves other indices alone', () => {
    const values = [0, 100, -100, null];
    const coordinates = {
      x: (i: number) => i * 0.05 + 50,
      y: (v: number) => 100 - v,
      zero: 100
    };
    expect(
      findDailyExtremumHit([1, 2], values, { x: 52, y: 0 }, coordinates)
    ).toBe(1);
    expect(
      findDailyExtremumHit([1, 2], values, { x: 52, y: 200 }, coordinates)
    ).toBe(2);
    expect(
      findDailyExtremumHit([1, 2], values, { x: 70, y: 0 }, coordinates)
    ).toBeUndefined();
  });
});
