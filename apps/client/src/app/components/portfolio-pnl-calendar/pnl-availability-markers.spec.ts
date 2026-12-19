import { selectAvailabilityMarkers } from './pnl-availability-markers';

describe('Adaptive decorative availability markers', () => {
  it('retains the exact short-period marker indices', () => {
    expect(selectAvailabilityMarkers([null, 0, 10, -4, 0, null], 600)).toEqual([
      0, 1, 4, 5
    ]);
  });
  it.each([1826, 7306])(
    'bounds markers for %i days without changing any financial observation',
    (count) => {
      const values = Array.from({ length: count }, (_, i) =>
        i % 3 === 0 ? null : i % 3 === 1 ? 0 : i % 5 === 0 ? -i : i
      );
      const original = [...values];
      const start = performance.now();
      const markers = selectAvailabilityMarkers(values, 600);
      expect(values).toEqual(original);
      expect(markers.length).toBeLessThanOrEqual(120);
      expect(markers.some((i) => values[i] === null)).toBe(true);
      expect(markers.some((i) => values[i] === 0)).toBe(true);
      expect(markers.every((i) => values[i] === null || values[i] === 0)).toBe(
        true
      );
      // Bar data and tooltip indices remain the unmodified full array; no extrema are removed.
      expect(Math.min(...values.filter((v): v is number => v !== null))).toBe(
        Math.min(...original.filter((v): v is number => v !== null))
      );
      expect(performance.now() - start).toBeLessThan(500);
    }
  );
});
