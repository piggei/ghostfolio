import type { HistoricalDataItem } from '@ghostfolio/common/interfaces';

export interface PnlCalendarDay {
  date: string;
  amount?: number;
  percentagePoints?: number;
}

export interface PnlCalendarPeriod {
  amount?: number;
  endDate: string;
  percentagePoints?: number;
  startDate: string;
}

// Work on ISO calendar dates, not local instants: DST must not change the day.
export function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days));

  return result.toISOString().slice(0, 10);
}

/** Current local calendar date, independent of UTC rollover. */
export function getLocalTodayKey(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

export function getMonday(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return addCalendarDays(date, -((weekday + 6) % 7));
}

export function getPnlCalendarDataRange({
  referenceDate,
  view,
  today = getLocalTodayKey(),
  firstHistoricalDate
}: {
  referenceDate: Date;
  view: 'daily' | 'weekly' | 'monthly' | 'last30';
  today?: string;
  firstHistoricalDate?: string;
}): { startDate: string; endDate: string } | null {
  const year = referenceDate.getFullYear();
  const month = referenceDate.getMonth();

  const toDateKey = (dateYear: number, dateMonth: number, day: number) =>
    new Date(Date.UTC(dateYear, dateMonth, day)).toISOString().slice(0, 10);

  const monthStart = toDateKey(year, month, 1);
  const monthEnd = addCalendarDays(toDateKey(year, month + 1, 1), -1);
  const rolling = view === 'last30';
  const annual = view === 'monthly';

  const requestedEnd = rolling
    ? toDateKey(year, month, referenceDate.getDate())
    : view === 'weekly'
      ? addCalendarDays(getMonday(monthEnd), 6)
      : annual
        ? addCalendarDays(toDateKey(year, 12, 1), -1)
        : monthEnd;

  const endDate = requestedEnd > today ? today : requestedEnd;

  let startDate = rolling
    ? addCalendarDays(endDate, -29)
    : view === 'weekly'
      ? getMonday(monthStart)
      : annual
        ? toDateKey(year, 0, 1)
        : monthStart;

  if (firstHistoricalDate && firstHistoricalDate > startDate) {
    startDate = firstHistoricalDate;
  }

  return startDate <= endDate ? { startDate, endDate } : null;
}

/**
 * The portfolio performance chart contains cumulative values for its range.
 * Their differences give the period's monetary PnL and the CHANGE in the
 * cumulative return (percentage points), not a period's investment return.
 * Do not replace the latter with a "daily return" label: ROAI and other
 * non-time-weighted methods cannot be chained that way.
 */
export function getPnlCalendarDays(
  chart: HistoricalDataItem[]
): PnlCalendarDay[] {
  const items = [...chart]
    .filter(({ date }) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort((a, b) => a.date.localeCompare(b.date));
  const days: PnlCalendarDay[] = [];

  for (let index = 1; index < items.length; index++) {
    const current = items[index];
    const previous = items[index - 1];

    // A multi-day delta is not a daily PnL: do not assign it to the last day.
    if (current.date !== addCalendarDays(previous.date, 1)) {
      continue;
    }

    const amount = differenceOrUndefined(
      current.netPerformanceWithCurrencyEffect,
      previous.netPerformanceWithCurrencyEffect
    );
    const percentagePoints = differenceOrUndefined(
      current.netPerformanceInPercentageWithCurrencyEffect ?? undefined,
      previous.netPerformanceInPercentageWithCurrencyEffect ?? undefined
    );

    if (amount !== undefined || percentagePoints !== undefined) {
      days.push({
        amount,
        date: current.date,
        percentagePoints:
          percentagePoints === undefined ? undefined : percentagePoints * 100
      });
    }
  }

  return days;
}

export function aggregatePnlCalendarDays({
  days,
  endDate,
  startDate,
  requireComplete = false,
  requireFirstHistoricalDay = false,
  asOfDate = getLocalTodayKey(),
  firstHistoricalDate
}: {
  days: PnlCalendarDay[];
  endDate: string;
  startDate: string;
  requireComplete?: boolean;
  requireFirstHistoricalDay?: boolean;
  asOfDate?: string;
  firstHistoricalDate?: string;
}): PnlCalendarPeriod {
  let amount: number | undefined;
  let percentagePoints: number | undefined;

  for (const day of days) {
    if (day.date < startDate || day.date > endDate) {
      continue;
    }

    if (day.amount !== undefined) {
      amount = (amount ?? 0) + day.amount;
    }

    if (day.percentagePoints !== undefined) {
      percentagePoints = (percentagePoints ?? 0) + day.percentagePoints;
    }
  }

  // A partial monetary sum must not be presented as a full period result.
  // Ignore future dates, but require one finite monetary observation for
  // every elapsed calendar day in a complete-period aggregation.
  if (requireComplete) {
    const lastRequiredDate = endDate < asOfDate ? endDate : asOfDate;
    const observed = new Set(
      days
        .filter(
          ({ amount: value, date }) =>
            typeof value === 'number' &&
            Number.isFinite(value) &&
            date >= startDate &&
            date <= lastRequiredDate
        )
        .map(({ date }) => date)
    );
    // Before the first observable daily PnL there is no return to report.
    // Do not mistake that pre-history for a gap inside the observed series.
    // A missing observation AFTER the first day still invalidates the total.
    const firstObservedDate = days
      .filter(
        ({ amount: value, date }) =>
          typeof value === 'number' &&
          Number.isFinite(value) &&
          date <= lastRequiredDate
      )
      .map(({ date }) => date)
      .sort()[0];
    // Only a known start of the underlying chart can justify trimming
    // pre-history. The first monetary observation alone is not evidence
    // of inception: it might follow an unobserved data gap.
    // The NAV endpoint can observe the inception day using its opening
    // baseline. Unlike legacy cumulative-chart differences, it must not
    // silently trim a missing observation at or after known inception.
    let effectiveStart = startDate;

    if (requireFirstHistoricalDay) {
      if (firstHistoricalDate && firstHistoricalDate > startDate) {
        effectiveStart = firstHistoricalDate;
      }
    } else if (
      firstHistoricalDate &&
      firstHistoricalDate >= startDate &&
      firstObservedDate &&
      firstObservedDate > startDate
    ) {
      effectiveStart = firstObservedDate;
    }
    let isComplete =
      Boolean(firstObservedDate) && effectiveStart <= lastRequiredDate;
    for (
      let date = effectiveStart;
      isComplete && date <= lastRequiredDate;
      date = addCalendarDays(date, 1)
    ) {
      if (!observed.has(date)) {
        isComplete = false;
      }
    }
    if (!isComplete) {
      amount = undefined;
    }
  }

  return {
    amount,
    endDate,
    percentagePoints,
    startDate
  };
}

/** Aggregate the complete ISO Monday-Sunday week. */
export function aggregatePnlCalendarWeek({
  days,
  weekStart,
  requireComplete = false,
  requireFirstHistoricalDay = false,
  asOfDate,
  firstHistoricalDate
}: {
  days: PnlCalendarDay[];
  weekStart: string;
  requireComplete?: boolean;
  requireFirstHistoricalDay?: boolean;
  asOfDate?: string;
  firstHistoricalDate?: string;
}): PnlCalendarPeriod {
  return aggregatePnlCalendarDays({
    days,
    startDate: weekStart,
    endDate: addCalendarDays(weekStart, 6),
    requireComplete,
    requireFirstHistoricalDay,
    asOfDate,
    firstHistoricalDate
  });
}

function differenceOrUndefined(
  current: number | undefined,
  previous: number | undefined
): number | undefined {
  return typeof current === 'number' &&
    Number.isFinite(current) &&
    typeof previous === 'number' &&
    Number.isFinite(previous)
    ? current - previous
    : undefined;
}

export interface PnlChartPoint {
  date: string;
  daily: number | null;
  cumulative: number | null;
}

/**
 * Monetary PnL is additive. Missing days invalidate subsequent cumulative
 * values, but do not prevent displaying later available daily observations.
 * A server-certified zero opening is the only permitted exception for the
 * pre-opening prefix; the missing observations themselves remain unavailable.
 * The caller supplies the same elapsed range used for the daily request.
 */
export function getPnlChartPoints({
  days,
  startDate,
  endDate,
  certifiedOpeningDate
}: {
  days: PnlCalendarDay[];
  startDate: string;
  endDate: string;
  certifiedOpeningDate?: string;
}): PnlChartPoint[] {
  const amounts = new Map(days.map(({ date, amount }) => [date, amount]));
  const points: PnlChartPoint[] = [];
  // Ignore absent, malformed, out-of-range or contradictory certificates.
  // Never infer inception from the first observed daily amount.
  const opening =
    typeof certifiedOpeningDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(certifiedOpeningDate) &&
    Number.isFinite(Date.parse(certifiedOpeningDate)) &&
    new Date(certifiedOpeningDate).toISOString().slice(0, 10) ===
      certifiedOpeningDate &&
    certifiedOpeningDate >= startDate &&
    certifiedOpeningDate <= endDate &&
    !days.some(
      ({ date, amount }) =>
        date >= startDate &&
        date < certifiedOpeningDate &&
        typeof amount === 'number' &&
        Number.isFinite(amount)
    )
      ? certifiedOpeningDate
      : undefined;
  let cumulative: number | null = 0;

  for (let date = startDate; date <= endDate; date = addCalendarDays(date, 1)) {
    const amount = amounts.get(date);
    const daily =
      typeof amount === 'number' && Number.isFinite(amount) ? amount : null;
    if (opening && date < opening) {
      points.push({ date, daily, cumulative: null });
      continue;
    }
    cumulative =
      cumulative === null || daily === null ? null : cumulative + daily;
    points.push({ date, daily, cumulative });
  }

  return points;
}

export type PnlChartRange =
  'calendar' | '1m' | '3m' | '6m' | 'ytd' | '1y' | 'max' | 'custom';

export function getIndependentPnlRange({
  range,
  firstHistoricalDate,
  today = getLocalTodayKey(),
  customStart,
  customEnd
}: {
  range: Exclude<PnlChartRange, 'calendar'>;
  firstHistoricalDate?: string;
  today?: string;
  customStart?: string;
  customEnd?: string;
}): { startDate: string; endDate: string } | null {
  if (!firstHistoricalDate) {
    return null;
  }

  let startDate = firstHistoricalDate;
  let endDate = today;

  if (range === 'custom') {
    const valid = (date: string | undefined): date is string =>
      !!date &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date;

    if (
      !valid(customStart) ||
      !valid(customEnd) ||
      customStart > customEnd ||
      customStart < firstHistoricalDate ||
      customEnd > today
    ) {
      return null;
    }
    startDate = customStart;
    endDate = customEnd;
  } else if (range === 'ytd') {
    startDate = today.slice(0, 4) + '-01-01';
  } else if (range !== 'max') {
    const months = { '1m': 1, '3m': 3, '6m': 6, '1y': 12 }[range];
    const [year, month, day] = today.split('-').map(Number);
    const target = new Date(Date.UTC(year, month - 1 - months, 1));
    const lastDay = new Date(
      Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
    ).getUTCDate();
    target.setUTCDate(Math.min(day, lastDay));
    startDate = target.toISOString().slice(0, 10);
  }

  if (startDate < firstHistoricalDate) {
    startDate = firstHistoricalDate;
  }
  return startDate <= endDate ? { startDate, endDate } : null;
}
