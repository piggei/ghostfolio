import { format } from 'date-fns';

import { normalizeActivityAccountingDate } from './activity-accounting-date';

describe('Activity accounting date compatibility', () => {
  it.each([
    '2021-11-30',
    '2024-02-29',
    '2026-03-08',
    '2026-03-29',
    '2026-10-25',
    '2026-11-01',
    '2026-12-31'
  ])('preserves the UTC accounting day %s', (day) => {
    const original = new Date(`${day}T00:00:00.000Z`);
    const normalized = normalizeActivityAccountingDate(original);

    expect(format(normalized, 'yyyy-MM-dd')).toBe(day);
    expect(original.toISOString()).toBe(`${day}T00:00:00.000Z`);
    expect(normalized).not.toBe(original);
  });

  it.each([
    '2026-01-15T23:00:00.000Z',
    '2026-07-15T22:00:00.000Z',
    '2026-03-29T01:30:00.000Z',
    '2026-10-25T01:30:00.000Z',
    '2026-12-15T13:37:35.463Z',
    '2026-12-15T00:00:00.001Z'
  ])('preserves the legacy timed activity %s', (timestamp) => {
    const original = new Date(timestamp);
    const normalized = normalizeActivityAccountingDate(original);

    expect(normalized.getTime()).toBe(original.getTime());
    expect(format(normalized, 'yyyy-MM-dd')).toBe(
      format(original, 'yyyy-MM-dd')
    );
    expect(normalized).not.toBe(original);
  });
});
