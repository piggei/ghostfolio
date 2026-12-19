import type { HistoricalDataItem } from '@ghostfolio/common/interfaces';
import type { ColorScheme } from '@ghostfolio/common/types';
import { DataService } from '@ghostfolio/ui/services';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { catchError, map, of, switchMap } from 'rxjs';

import { GfPnlChartComponent } from './pnl-chart.component';
import {
  addCalendarDays,
  aggregatePnlCalendarDays,
  aggregatePnlCalendarWeek,
  getLocalTodayKey,
  getIndependentPnlRange,
  type PnlChartRange,
  getPnlCalendarDataRange,
  getMonday,
  getPnlCalendarDays,
  getPnlChartPoints,
  type PnlCalendarPeriod
} from './portfolio-pnl-calendar.helper';

interface PartialCalendarRequest {
  startDate: string;
  endDate: string;
  context: HistoricalDataItem[];
}
interface CalendarPercentage {
  startDate: string;
  endDate: string;
  percentage?: number;
}
type CalendarView = 'daily' | 'weekly' | 'monthly' | 'last30';
type CalendarUnit = 'currency' | 'percentage';

interface CalendarCell extends PnlCalendarPeriod {
  label: string;
  outsideMonth?: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GfPnlChartComponent, MatButtonModule, MatCardModule],
  selector: 'gf-portfolio-pnl-calendar',
  styleUrls: ['./portfolio-pnl-calendar.component.scss'],
  templateUrl: './portfolio-pnl-calendar.component.html'
})
export class GfPortfolioPnlCalendarComponent {
  public readonly chart = input<HistoricalDataItem[] | null>(null);
  public readonly colorScheme = input<ColorScheme>();
  public readonly currency = input.required<string>();
  public readonly locale = input.required<string>();
  public readonly showDetails = input(false);

  protected readonly view = signal<CalendarView>('daily');
  protected readonly unit = signal<CalendarUnit>('currency');
  protected readonly referenceDate = signal(new Date());
  protected readonly chartRange = signal<PnlChartRange>('calendar');
  protected get today(): string {
    return getLocalTodayKey();
  }
  protected readonly customStart = signal('');
  protected readonly customEnd = signal(this.today);
  protected readonly chartRanges: { value: PnlChartRange; label: string }[] = [
    { value: 'calendar', label: $localize`:@@ngPnlFollowCalendar:Calendar` },
    { value: '1m', label: '1M' },
    { value: '3m', label: '3M' },
    { value: '6m', label: '6M' },
    { value: 'ytd', label: 'YTD' },
    { value: '1y', label: '1Y' },
    { value: 'max', label: 'MAX' },
    { value: 'custom', label: $localize`:@@ngPnlCustomRange:Custom` }
  ];

  protected readonly effectiveUnit = computed<CalendarUnit>(() => {
    return this.showDetails() ? this.unit() : 'percentage';
  });

  private readonly chartDays = computed(() =>
    getPnlCalendarDays(this.chart() ?? [])
  );

  private readonly monetaryDays = computed(() => {
    const dailyPnl = this.currentDailyPnl();

    return dailyPnl
      ? [...dailyPnl.entries()].map(([date, amount]) => ({ date, amount }))
      : [];
  });

  protected readonly days = computed(() => {
    const chartDays = this.chartDays();

    if (this.effectiveUnit() !== 'currency') {
      return chartDays;
    }

    const dailyPnl = this.currentDailyPnl();

    if (dailyPnl === null) {
      return chartDays.map(({ date, percentagePoints }) => ({
        date,
        amount: undefined,
        percentagePoints
      }));
    }

    const percentageByDate = new Map(
      chartDays.map(({ date, percentagePoints }) => [date, percentagePoints])
    );

    return this.monetaryDays().map(({ date, amount }) => ({
      date,
      amount,
      percentagePoints: percentageByDate.get(date)
    }));
  });
  protected readonly firstHistoricalDate = computed(() => {
    return this.chart()
      ?.map(({ date }) => date)
      .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
      .sort()[0];
  });
  protected readonly weekdays = computed(() => {
    const formatter = new Intl.DateTimeFormat(this.locale(), {
      weekday: 'short',
      timeZone: 'UTC'
    });

    return Array.from({ length: 7 }, (_, index) => {
      return formatter.format(new Date(Date.UTC(2024, 0, 1 + index)));
    });
  });

  protected readonly title = computed(() => {
    const referenceDate = this.referenceDate();

    if (this.view() === 'last30') {
      const endDate = this.toDateKey(
        referenceDate.getFullYear(),
        referenceDate.getMonth(),
        referenceDate.getDate()
      );
      return `${this.formatShortDate(addCalendarDays(endDate, -29))} – ${this.formatShortDate(endDate)}`;
    }

    return new Intl.DateTimeFormat(this.locale(), {
      month: this.view() === 'monthly' ? undefined : 'long',
      year: 'numeric'
    }).format(referenceDate);
  });

  protected readonly cells = computed<CalendarCell[]>(() => {
    const referenceDate = this.referenceDate();
    const year = referenceDate.getFullYear();
    const month = referenceDate.getMonth();
    const days = this.days();

    if (this.view() === 'last30') {
      const lastDate = this.toDateKey(year, month, referenceDate.getDate());
      const firstDate = addCalendarDays(lastDate, -29);
      const rollingFirstMonday = getMonday(firstDate);
      const rollingLastSunday = addCalendarDays(getMonday(lastDate), 6);
      const numberOfDays =
        Math.round(
          (Date.parse(`${rollingLastSunday}T00:00:00Z`) -
            Date.parse(`${rollingFirstMonday}T00:00:00Z`)) /
            86400000
        ) + 1;

      return Array.from({ length: numberOfDays }, (_, index) => {
        const startDate = addCalendarDays(rollingFirstMonday, index);
        return {
          ...aggregatePnlCalendarDays({ days, endDate: startDate, startDate }),
          label: `${Number(startDate.slice(8, 10))}`,
          outsideMonth: startDate < firstDate || startDate > lastDate
        };
      });
    }

    if (this.view() === 'monthly') {
      return Array.from({ length: 12 }, (_, index) => {
        const startDate = this.toDateKey(year, index, 1);
        const endDate = addCalendarDays(this.toDateKey(year, index + 1, 1), -1);

        return {
          ...aggregatePnlCalendarDays({
            days,
            endDate,
            startDate,
            requireComplete: true,
            requireFirstHistoricalDay: true,
            firstHistoricalDate: this.firstHistoricalDate()
          }),
          label: new Intl.DateTimeFormat(this.locale(), {
            month: 'short',
            timeZone: 'UTC'
          }).format(new Date(Date.UTC(year, index, 1)))
        };
      });
    }

    const monthStart = this.toDateKey(year, month, 1);
    const monthEnd = addCalendarDays(this.toDateKey(year, month + 1, 1), -1);
    const firstMonday = getMonday(monthStart);
    const lastSunday = addCalendarDays(getMonday(monthEnd), 6);
    const weekCount =
      ((Date.parse(`${lastSunday}T00:00:00Z`) -
        Date.parse(`${firstMonday}T00:00:00Z`)) /
        86400000 +
        1) /
      7;

    if (this.view() === 'weekly') {
      return Array.from({ length: weekCount }, (_, index) => {
        const startDate = addCalendarDays(firstMonday, index * 7);
        const endDate = addCalendarDays(startDate, 6);

        return {
          ...aggregatePnlCalendarWeek({
            days,
            weekStart: startDate,
            requireComplete: true,
            requireFirstHistoricalDay: true,
            firstHistoricalDate: this.firstHistoricalDate()
          }),
          label: `${this.formatShortDate(startDate)} – ${this.formatShortDate(endDate)}`
        };
      });
    }

    return Array.from({ length: weekCount * 7 }, (_, index) => {
      const startDate = addCalendarDays(firstMonday, index);

      return {
        ...aggregatePnlCalendarDays({
          days,
          endDate: startDate,
          startDate
        }),
        label: `${Number(startDate.slice(8, 10))}`,
        outsideMonth: startDate < monthStart || startDate > monthEnd
      };
    });
  });

  protected readonly periodTotal = computed(() => {
    const date = this.referenceDate();
    const year = date.getFullYear();
    const month = date.getMonth();
    const isYear = this.view() === 'monthly';
    const isRolling = this.view() === 'last30';
    const endDate = isRolling
      ? this.toDateKey(year, month, date.getDate())
      : addCalendarDays(this.toDateKey(year, isYear ? 12 : month + 1, 1), -1);
    const startDate = isRolling
      ? addCalendarDays(endDate, -29)
      : this.toDateKey(year, isYear ? 0 : month, 1);
    const period = aggregatePnlCalendarDays({
      days: this.days(),
      endDate,
      startDate,
      requireComplete: true,
      requireFirstHistoricalDay: true,
      firstHistoricalDate: this.firstHistoricalDate()
    });

    return this.effectiveUnit() === 'currency'
      ? period.amount
      : this.getPeriodPercentage(startDate, endDate);
  });

  private readonly dataService = inject(DataService);
  private readonly dailyPnl = signal<{
    period: { startDate: string; endDate: string };
    amounts: Map<string, number | undefined> | null;
    certifiedOpeningDate?: string;
  } | null>(null);
  private readonly percentages = signal<Map<string, number> | null>(null);

  private readonly dailyPnlRequest = computed(() => {
    if (this.chart() === null || !this.showDetails()) {
      return null;
    }

    return getPnlCalendarDataRange({
      referenceDate: this.referenceDate(),
      view: this.view(),
      firstHistoricalDate: this.firstHistoricalDate()
    });
  });

  private readonly currentDailyPnl = computed(() => {
    const result = this.dailyPnl();

    return result?.period === this.dailyPnlRequest()
      ? (result?.amounts ?? null)
      : null;
  });

  private readonly independentRequest = computed(() => {
    const range = this.chartRange();
    if (!this.showDetails() || this.chart() === null || range === 'calendar') {
      return null;
    }
    return getIndependentPnlRange({
      range,
      firstHistoricalDate: this.firstHistoricalDate(),
      customStart: this.customStart(),
      customEnd: this.customEnd(),
      today: this.today
    });
  });

  private readonly independentFetchRequest = computed(
    () => {
      const range = this.independentRequest();
      const calendar = this.dailyPnlRequest();
      if (
        range?.startDate === calendar?.startDate &&
        range?.endDate === calendar?.endDate
      ) {
        return null;
      }
      return range;
    },
    {
      equal: (a, b) =>
        a?.startDate === b?.startDate && a?.endDate === b?.endDate
    }
  );

  private readonly independentPnl = signal<{
    period: { startDate: string; endDate: string };
    amounts: Map<string, number | undefined> | null;
    certifiedOpeningDate?: string;
  } | null>(null);

  private readonly chartRequest = computed(() =>
    this.chartRange() === 'calendar'
      ? this.dailyPnlRequest()
      : this.independentRequest()
  );

  private readonly chartResult = computed(() => {
    const request = this.independentFetchRequest();
    const result = request ? this.independentPnl() : this.dailyPnl();
    return result?.period === (request ?? this.dailyPnlRequest())
      ? result
      : null;
  });

  protected readonly invalidCustomRange = computed(
    () => this.chartRange() === 'custom' && !this.independentRequest()
  );

  protected readonly chartPoints = computed(() => {
    const period = this.chartRequest();
    const amounts = this.chartResult()?.amounts;
    if (!period || !amounts) {
      return [];
    }
    return getPnlChartPoints({
      ...period,
      certifiedOpeningDate: this.chartResult()?.certifiedOpeningDate,
      days: [...amounts.entries()].map(([date, amount]) => ({ date, amount }))
    });
  });

  protected readonly chartRangeLabel = computed(() => {
    const period = this.chartRequest();
    if (!period) {
      return '';
    }
    const formatter = new Intl.DateTimeFormat(this.locale(), {
      dateStyle: 'medium',
      timeZone: 'UTC'
    });
    return `${formatter.format(new Date(`${period.startDate}T00:00:00Z`))} – ${formatter.format(new Date(`${period.endDate}T00:00:00Z`))}`;
  });

  protected readonly isLoadingCharts = computed(
    () => !!this.chartRequest() && !this.chartResult()
  );

  protected readonly chartsUnavailable = computed(
    () =>
      !this.invalidCustomRange() &&
      (!this.chartRequest() || this.chartResult()?.amounts === null)
  );

  protected readonly hasChartGap = computed(() => {
    const points = this.chartPoints();
    const firstCumulative = points.findIndex(
      ({ cumulative }) => cumulative !== null
    );

    // A proven pre-opening prefix remains unavailable but does not
    // invalidate cumulative PnL. The existing gap note applies only when
    // an unavailable observation actually invalidates the cumulative series.
    return points.some(
      ({ daily }, index) =>
        daily === null && (firstCumulative === -1 || index >= firstCumulative)
    );
  });

  private readonly percentageRequest = computed(() => {
    if (
      this.chart() === null ||
      this.effectiveUnit() !== 'percentage' ||
      this.days().length === 0
    ) {
      return null;
    }
    const date = this.referenceDate();
    const year = date.getFullYear();
    const month = date.getMonth();
    const rolling = this.view() === 'last30';
    const annual = this.view() === 'monthly';
    const endDate = rolling
      ? this.toDateKey(year, month, date.getDate())
      : addCalendarDays(this.toDateKey(year, annual ? 12 : month + 1, 1), -1);
    const startDate = rolling
      ? addCalendarDays(endDate, -29)
      : this.toDateKey(year, annual ? 0 : month, 1);
    const today = getLocalTodayKey();
    const periods = this.cells()
      .filter(
        ({ outsideMonth, startDate: cellStartDate }) =>
          !outsideMonth && cellStartDate <= today
      )
      .map(({ startDate: cellStartDate, endDate: cellEndDate }) => ({
        startDate: cellStartDate,
        endDate: cellEndDate > today ? today : cellEndDate
      }));
    if (startDate <= today) {
      periods.push({ startDate, endDate: endDate > today ? today : endDate });
    }
    return periods;
  });

  private readonly percentagePeriods = signal<Set<string>>(new Set());
  private readonly partialRequest = computed<PartialCalendarRequest | null>(
    () => {
      const context = this.chart();
      const daily = this.dailyPnl();
      const current = this.dailyPnlRequest();
      if (
        !context ||
        !this.showDetails() ||
        this.effectiveUnit() !== 'percentage' ||
        !['daily', 'weekly', 'monthly'].includes(this.view()) ||
        !current ||
        daily?.period !== current ||
        !daily.amounts
      )
        return null;
      const opening = daily.certifiedOpeningDate;
      if (!opening || !/^\d{4}-\d{2}-\d{2}$/.test(opening)) return null;
      const parsed = new Date(`${opening}T00:00:00Z`);
      if (
        !Number.isFinite(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== opening
      )
        return null;
      const date = this.referenceDate();
      if (
        this.view() === 'monthly' &&
        parsed.getUTCFullYear() !== date.getFullYear()
      )
        return null;
      const month =
        this.view() === 'monthly' ? parsed.getUTCMonth() : date.getMonth();
      const startDate = this.toDateKey(date.getFullYear(), month, 1);
      const monthEnd = addCalendarDays(
        this.toDateKey(date.getFullYear(), month + 1, 1),
        -1
      );
      const endDate = monthEnd > this.today ? this.today : monthEnd;
      const key = `${startDate}|${endDate}`;
      if (
        !this.percentagePeriods().has(key) ||
        this.percentages()?.has(key) ||
        opening <= startDate ||
        opening > endDate ||
        opening < current.startDate ||
        opening > current.endDate ||
        daily.amounts.get(opening) !== 0
      )
        return null;
      if (
        [...daily.amounts.entries()].some(
          ([day, amount]) =>
            day < current.startDate ||
            day > current.endDate ||
            (day < opening && amount !== undefined)
        )
      )
        return null;
      return { startDate: opening, endDate, context };
    }
  );
  private readonly partialResult = signal<{
    request: PartialCalendarRequest;
    percentage: number;
  } | null>(null);
  protected readonly partialReturn = computed(() => {
    const result = this.partialResult();
    return result?.request === this.partialRequest() ? result : null;
  });
  protected readonly partialRangeLabel = computed(() => {
    const result = this.partialReturn();
    const formatter = new Intl.DateTimeFormat(this.locale(), {
      dateStyle: 'medium',
      timeZone: 'UTC'
    });
    return result
      ? `${formatter.format(new Date(result.request.startDate + 'T00:00:00Z'))} – ${formatter.format(new Date(result.request.endDate + 'T00:00:00Z'))}`
      : '';
  });
  public constructor() {
    toObservable(this.dailyPnlRequest)
      .pipe(
        switchMap((period) => {
          this.dailyPnl.set(null);

          return period
            ? this.dataService.fetchPortfolioDailyPerformance(period).pipe(
                map((response) => ({ period, response })),
                catchError(() => of({ period, response: null }))
              )
            : of(null);
        }),
        takeUntilDestroyed()
      )
      .subscribe((result) => {
        if (result === null) {
          return;
        }

        if (result.period !== this.dailyPnlRequest()) {
          return;
        }

        if (!result.response) {
          this.dailyPnl.set({ period: result.period, amounts: null });
          return;
        }

        this.dailyPnl.set({
          period: result.period,
          certifiedOpeningDate: result.response.certifiedOpeningDate,
          amounts: new Map(
            result.response.days.map(({ date, pnl }) => {
              if (pnl.status !== 'available') {
                return [date, undefined] as const;
              }

              const amount = Number(pnl.dailyPnl);

              return [
                date,
                Number.isFinite(amount) ? amount : undefined
              ] as const;
            })
          )
        });
      });

    toObservable(this.independentFetchRequest)
      .pipe(
        switchMap((period) => {
          this.independentPnl.set(null);
          return period
            ? this.dataService.fetchPortfolioDailyPerformance(period).pipe(
                map((response) => ({ period, response })),
                catchError(() => of({ period, response: null }))
              )
            : of(null);
        }),
        takeUntilDestroyed()
      )
      .subscribe((result) => {
        if (result === null) {
          return;
        }

        if (result.period !== this.independentFetchRequest()) {
          return;
        }
        this.independentPnl.set({
          period: result.period,
          certifiedOpeningDate: result.response?.certifiedOpeningDate,
          amounts: result.response
            ? new Map(
                result.response.days.map(({ date, pnl }) => {
                  const amount =
                    pnl.status === 'available' ? Number(pnl.dailyPnl) : NaN;
                  return [
                    date,
                    Number.isFinite(amount) ? amount : undefined
                  ] as const;
                })
              )
            : null
        });
      });

    toObservable(this.percentageRequest)
      .pipe(
        switchMap((periods) => {
          this.percentages.set(null);
          this.percentagePeriods.set(new Set());
          return periods?.length
            ? this.dataService.fetchPortfolioCalendarPercentages(periods).pipe(
                map((results) => ({ request: periods, results })),
                catchError(() =>
                  of({ request: periods, results: [] as CalendarPercentage[] })
                )
              )
            : of({ request: periods, results: [] as CalendarPercentage[] });
        }),
        takeUntilDestroyed()
      )
      .subscribe(({ request, results }) => {
        if (request !== this.percentageRequest()) return;
        const requested = new Set(
          (request ?? []).map(
            ({ startDate, endDate }) => `${startDate}|${endDate}`
          )
        );
        results = results.filter(({ startDate, endDate }) =>
          requested.has(`${startDate}|${endDate}`)
        );
        this.percentagePeriods.set(
          new Set(
            results.map(({ startDate, endDate }) => `${startDate}|${endDate}`)
          )
        );
        this.percentages.set(
          new Map(
            results.flatMap(({ startDate, endDate, percentage }) =>
              typeof percentage === 'number' && Number.isFinite(percentage)
                ? [[`${startDate}|${endDate}`, percentage] as const]
                : []
            )
          )
        );
      });
    toObservable(this.partialRequest)
      .pipe(
        switchMap((request) => {
          this.partialResult.set(null);
          return request
            ? this.dataService
                .fetchPortfolioCalendarPercentages([
                  { startDate: request.startDate, endDate: request.endDate }
                ])
                .pipe(
                  map((results) => ({ request, results })),
                  catchError(() =>
                    of({ request, results: [] as CalendarPercentage[] })
                  )
                )
            : of(null);
        }),
        takeUntilDestroyed()
      )
      .subscribe((result) => {
        if (result === null) return;
        if (result.request !== this.partialRequest()) return;
        const matching = result.results.filter(
          (row) =>
            row.startDate === result.request.startDate &&
            row.endDate === result.request.endDate
        );
        const percentage =
          matching.length === 1 ? matching[0].percentage : undefined;
        if (typeof percentage === 'number' && Number.isFinite(percentage))
          this.partialResult.set({ request: result.request, percentage });
      });
  }

  protected setView(view: CalendarView) {
    if (view === 'last30') {
      // Last 30 days always means the current rolling window, not a
      // historical window inherited from monthly navigation.
      this.referenceDate.set(new Date());
    }
    this.view.set(view);
  }

  protected setChartRange(range: PnlChartRange) {
    if (range === 'custom' && !this.customStart()) {
      const current = this.chartRequest();
      this.customStart.set(
        current?.startDate ?? this.firstHistoricalDate() ?? ''
      );
      this.customEnd.set(current?.endDate ?? this.today);
    }
    this.chartRange.set(range);
  }

  protected setUnit(unit: CalendarUnit) {
    this.unit.set(unit);
  }

  protected navigate(direction: -1 | 1) {
    if (this.view() === 'last30') {
      return;
    }

    const date = this.referenceDate();

    this.referenceDate.set(
      new Date(
        date.getFullYear(),
        date.getMonth() + (this.view() === 'monthly' ? 12 : 1) * direction,
        1
      )
    );
  }

  protected getValue(cell: PnlCalendarPeriod): number | undefined {
    return this.effectiveUnit() === 'currency'
      ? cell.amount
      : this.getPeriodPercentage(cell.startDate, cell.endDate);
  }

  protected formatValue(value: number | undefined): string {
    if (value === undefined) {
      return '—';
    }

    return (
      new Intl.NumberFormat(this.locale(), {
        ...(this.effectiveUnit() === 'currency'
          ? { currency: this.currency(), style: 'currency' as const }
          : { style: 'decimal' as const }),
        maximumFractionDigits: 2,
        minimumFractionDigits: 2,
        signDisplay: 'exceptZero'
      }).format(value) + (this.effectiveUnit() === 'percentage' ? ' %' : '')
    );
  }

  private getPeriodPercentage(
    startDate: string,
    endDate: string
  ): number | undefined {
    const today = getLocalTodayKey();
    if (startDate > today) {
      return undefined;
    }
    return this.percentages()?.get(
      `${startDate}|${endDate > today ? today : endDate}`
    );
  }

  private formatShortDate(date: string): string {
    return new Intl.DateTimeFormat(this.locale(), {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC'
    }).format(new Date(`${date}T00:00:00Z`));
  }

  private toDateKey(year: number, month: number, day: number): string {
    return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
  }
}
