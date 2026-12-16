/**
 * Preserves legacy UTC-midnight accounting dates while retaining
 * the existing local interpretation of explicitly timed activities.
 *
 * This compatibility policy does not mutate persisted timestamps.
 */
export function normalizeActivityAccountingDate(date: Date): Date {
  if (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  ) {
    return new Date(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate()
    );
  }

  return new Date(date.getTime());
}
