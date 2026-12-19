import { DataService } from '@ghostfolio/ui/services';

import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';

import { GfPnlChartComponent } from './pnl-chart.component';
import { GfPortfolioPnlCalendarComponent } from './portfolio-pnl-calendar.component';

@Component({
  selector: 'gf-pnl-chart',
  template: ''
})
class PnlChartStub {
  public readonly kind = input<string>();
  public readonly colorScheme = input<unknown>();
  public readonly currency = input<string>();
  public readonly locale = input<string>();
  public readonly points = input<unknown[]>();
}

describe('Shared PnL calendar and chart data', () => {
  const chart = [
    { date: '2024-01-01', netPerformanceWithCurrencyEffect: 0 },
    { date: '2024-01-02', netPerformanceWithCurrencyEffect: 2 }
  ];
  const response = {
    days: Array.from({ length: 31 }, (_, index) => ({
      date: `2024-01-${String(index + 1).padStart(2, '0')}`,
      pnl: { status: 'available', dailyPnl: index === 1 ? '2' : '0' }
    }))
  };

  function setup(
    showDetails = true,
    renderTemplate = false,
    dailyResponse = response
  ) {
    const fetchPortfolioDailyPerformance = jest
      .fn()
      .mockReturnValue(of(dailyResponse));
    const fetchPortfolioCalendarPercentages = jest.fn().mockReturnValue(of([]));
    TestBed.configureTestingModule({
      imports: [GfPortfolioPnlCalendarComponent],
      providers: [
        {
          provide: DataService,
          useValue: {
            fetchPortfolioDailyPerformance,
            fetchPortfolioCalendarPercentages
          }
        }
      ]
    });
    if (renderTemplate) {
      TestBed.overrideComponent(GfPortfolioPnlCalendarComponent, {
        remove: { imports: [GfPnlChartComponent] },
        add: { imports: [PnlChartStub] }
      });
    } else {
      TestBed.overrideComponent(GfPortfolioPnlCalendarComponent, {
        set: { template: '' }
      });
    }
    const fixture = TestBed.createComponent(GfPortfolioPnlCalendarComponent);
    const component = fixture.componentInstance;
    fixture.componentRef.setInput('chart', chart);
    fixture.componentRef.setInput('currency', 'EUR');
    fixture.componentRef.setInput('locale', 'en-US');
    fixture.componentRef.setInput('showDetails', showDetails);
    component['referenceDate'].set(new Date(2024, 0, 1));
    const update = () => {
      fixture.detectChanges();
      TestBed.tick();
    };
    update();

    return {
      component,
      fixture,
      update,
      fetchPortfolioDailyPerformance,
      fetchPortfolioCalendarPercentages
    };
  }

  it('uses a single daily request for the calendar and both monetary charts', () => {
    const { component, fetchPortfolioDailyPerformance } = setup();
    expect(fetchPortfolioDailyPerformance.mock.calls).toEqual([
      [{ startDate: '2024-01-01', endDate: '2024-01-31' }]
    ]);
    expect(component['chartPoints']().slice(0, 2)).toEqual([
      { date: '2024-01-01', daily: 0, cumulative: 0 },
      { date: '2024-01-02', daily: 2, cumulative: 2 }
    ]);
    expect(component['chartPoints']().at(-1)?.cumulative).toBe(2);
    expect(component['periodTotal']()).toBe(2);
  });

  it('uses the opening certificate only from the active daily response', () => {
    const certified = {
      certifiedOpeningDate: '2024-01-02',
      days: response.days.slice(1)
    };
    const { component, fetchPortfolioDailyPerformance, update } = setup(
      true,
      false,
      certified
    );
    expect(component['chartPoints']().slice(0, 2)).toEqual([
      { date: '2024-01-01', daily: null, cumulative: null },
      { date: '2024-01-02', daily: 2, cumulative: 2 }
    ]);
    expect(component['chartPoints']().at(-1)?.cumulative).toBe(2);
    expect(component['hasChartGap']()).toBe(false);
    // A different request cannot inherit the certificate from the calendar.
    fetchPortfolioDailyPerformance.mockReturnValueOnce(
      of({ days: certified.days })
    );
    component['setChartRange']('custom');
    component['customStart'].set('2024-01-01');
    component['customEnd'].set('2024-01-03');
    update();
    expect(component['chartPoints']().at(-1)?.cumulative).toBeNull();
    expect(component['hasChartGap']()).toBe(true);
    // A new independent response can certify its own interval.
    fetchPortfolioDailyPerformance.mockReturnValueOnce(of(certified));
    component['customEnd'].set('2024-01-04');
    update();
    expect(component['chartPoints']().at(-1)?.cumulative).toBe(2);
    expect(component['hasChartGap']()).toBe(false);
  });

  it('keeps monetary charts when the authorized user switches to percentages', () => {
    const {
      component,
      fetchPortfolioDailyPerformance,
      fetchPortfolioCalendarPercentages,
      update
    } = setup();
    const points = component['chartPoints']();
    component['setUnit']('percentage');
    update();
    expect(fetchPortfolioDailyPerformance).toHaveBeenCalledTimes(1);
    expect(fetchPortfolioCalendarPercentages).toHaveBeenCalledTimes(1);
    expect(component['chartPoints']()).toBe(points);
  });

  it('does not request or expose monetary chart data in restricted view', () => {
    const { component, fetchPortfolioDailyPerformance } = setup(false);
    expect(component['effectiveUnit']()).toBe('percentage');
    expect(component['chartPoints']()).toEqual([]);
    expect(fetchPortfolioDailyPerformance).not.toHaveBeenCalled();
  });

  it('discards a superseded daily response before the next request starts', () => {
    const { component, fetchPortfolioDailyPerformance, update } = setup();
    const pending = new Subject<typeof response>();
    fetchPortfolioDailyPerformance.mockReturnValueOnce(pending);
    component['navigate'](1);
    update();
    expect(pending.observed).toBe(true);
    component['navigate'](1);
    pending.next(response);
    expect(component['chartPoints']()).toEqual([]);
    update();
    expect(pending.observed).toBe(false);
  });

  it('never restores monetary data after switching to restricted view', () => {
    const { component, fixture, fetchPortfolioDailyPerformance, update } =
      setup();
    const pending = new Subject<typeof response>();
    fetchPortfolioDailyPerformance.mockReturnValueOnce(pending);
    component['navigate'](1);
    update();
    fixture.componentRef.setInput('showDetails', false);
    pending.next(response);
    expect(component['chartPoints']()).toEqual([]);
    update();
    expect(pending.observed).toBe(false);
    expect(component['chartPoints']()).toEqual([]);
  });

  it('distinguishes an unavailable daily response from loading', () => {
    const { component, fetchPortfolioDailyPerformance, update } = setup();
    fetchPortfolioDailyPerformance.mockReturnValueOnce(of(null));
    component['navigate'](1);
    update();
    expect(component['chartPoints']()).toEqual([]);
    expect(component['isLoadingCharts']()).toBe(false);
    expect(component['chartsUnavailable']()).toBe(true);
  });
  it('keeps the calendar total when a custom chart range is selected', () => {
    const { component, fetchPortfolioDailyPerformance, update } = setup();
    component['setChartRange']('custom');
    component['customStart'].set('2024-01-02');
    component['customEnd'].set('2024-01-03');
    update();
    expect(fetchPortfolioDailyPerformance.mock.calls).toEqual([
      [{ startDate: '2024-01-01', endDate: '2024-01-31' }],
      [{ startDate: '2024-01-02', endDate: '2024-01-03' }]
    ]);
    expect(component['periodTotal']()).toBe(2);
    expect(component['chartPoints']()).toEqual([
      { date: '2024-01-02', daily: 2, cumulative: 2 },
      { date: '2024-01-03', daily: 0, cumulative: 2 }
    ]);
    component['setChartRange']('calendar');
    update();
    expect(fetchPortfolioDailyPerformance).toHaveBeenCalledTimes(2);
    expect(component['chartPoints']()).toHaveLength(31);
  });

  it('reuses the calendar request for an identical custom range', () => {
    const { component, fetchPortfolioDailyPerformance, update } = setup();
    component['setChartRange']('custom');
    update();
    expect(fetchPortfolioDailyPerformance).toHaveBeenCalledTimes(1);
    expect(component['chartPoints']()).toHaveLength(31);
  });

  it('clears the independent charts for an invalid custom range', () => {
    const { component, fetchPortfolioDailyPerformance, update } = setup();
    component['setChartRange']('custom');
    component['customStart'].set('2024-01-02');
    component['customEnd'].set('2024-01-03');
    update();
    component['customEnd'].set('2024-01-01');
    update();
    expect(component['invalidCustomRange']()).toBe(true);
    expect(component['chartPoints']()).toEqual([]);
    expect(fetchPortfolioDailyPerformance).toHaveBeenCalledTimes(2);
    expect(component['periodTotal']()).toBe(2);
  });

  it('ignores a superseded independent response before the next request', () => {
    const { component, fetchPortfolioDailyPerformance, update } = setup();
    const pending = new Subject<typeof response>();
    fetchPortfolioDailyPerformance.mockReturnValueOnce(pending);
    component['setChartRange']('custom');
    component['customStart'].set('2024-01-02');
    component['customEnd'].set('2024-01-03');
    update();
    expect(pending.observed).toBe(true);
    component['customEnd'].set('2024-01-04');
    pending.next(response);
    expect(component['chartPoints']()).toEqual([]);
    update();
    expect(pending.observed).toBe(false);
    expect(component['chartPoints']()).toHaveLength(3);
  });

  it('never restores independent monetary data in restricted view', () => {
    const { component, fixture, fetchPortfolioDailyPerformance, update } =
      setup();
    const pending = new Subject<typeof response>();
    fetchPortfolioDailyPerformance.mockReturnValueOnce(pending);
    component['setChartRange']('custom');
    component['customStart'].set('2024-01-02');
    component['customEnd'].set('2024-01-03');
    update();
    fixture.componentRef.setInput('showDetails', false);
    pending.next(response);
    expect(component['chartPoints']()).toEqual([]);
    update();
    expect(pending.observed).toBe(false);
    expect(component['chartPoints']()).toEqual([]);
  });

  it('does not refetch independent charts when the calendar moves', () => {
    const { component, fetchPortfolioDailyPerformance, update } = setup();
    component['setChartRange']('custom');
    component['customStart'].set('2024-01-02');
    component['customEnd'].set('2024-01-03');
    update();
    const points = component['chartPoints']();
    component['navigate'](1);
    update();
    expect(fetchPortfolioDailyPerformance).toHaveBeenCalledTimes(3);
    expect(component['chartPoints']()).toBe(points);
  });

  it('keeps both chart hosts mounted during loading and unavailable data', () => {
    const { component, fixture, fetchPortfolioDailyPerformance, update } =
      setup(true, true);
    const root: HTMLElement = fixture.nativeElement;
    const section = root.querySelector('.pnl-chart-section');
    const charts = Array.from(root.querySelectorAll('gf-pnl-chart'));
    expect(section?.querySelectorAll('gf-pnl-chart')).toHaveLength(2);
    expect(section?.querySelector('.chart-range-toolbar')).not.toBeNull();

    const pending = new Subject<typeof response | null>();
    fetchPortfolioDailyPerformance.mockReturnValueOnce(pending);
    component['setChartRange']('custom');
    component['customStart'].set('2024-01-02');
    component['customEnd'].set('2024-01-03');
    update();
    expect(component['chartPoints']()).toEqual([]);
    expect(section?.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(root.querySelectorAll('gf-pnl-chart')[0]).toBe(charts[0]);
    expect(root.querySelectorAll('gf-pnl-chart')[1]).toBe(charts[1]);

    pending.next(null);
    update();
    expect(component['chartsUnavailable']()).toBe(true);
    expect(section?.querySelector('.chart-status-overlay')).not.toBeNull();
    expect(root.querySelectorAll('gf-pnl-chart')[0]).toBe(charts[0]);
    expect(root.querySelectorAll('gf-pnl-chart')[1]).toBe(charts[1]);

    component['setChartRange']('calendar');
    update();
    expect(section?.querySelector('.chart-status-overlay')).toBeNull();
    expect(root.querySelectorAll('gf-pnl-chart')[0]).toBe(charts[0]);
    expect(root.querySelectorAll('gf-pnl-chart')[1]).toBe(charts[1]);

    fixture.componentRef.setInput('showDetails', false);
    update();
    expect(root.querySelector('.pnl-chart-section')).toBeNull();
  });
  it('keeps certified opening-day money zero and percentage unavailable, then displays a separate backend partial month', () => {
    const opening = {
      ...response,
      certifiedOpeningDate: '2024-01-02',
      days: response.days.map((row, i) => ({
        ...row,
        pnl:
          i === 0
            ? { status: 'unavailable', dailyPnl: undefined }
            : { status: 'available', dailyPnl: '0' }
      }))
    };
    const { component, fetchPortfolioCalendarPercentages, update } = setup(
      true,
      false,
      opening as typeof response
    );
    fetchPortfolioCalendarPercentages.mockImplementation(
      (periods: { startDate: string; endDate: string }[]) =>
        of(
          periods.map((period) => ({
            ...period,
            percentage:
              period.startDate === '2024-01-02' &&
              period.endDate === '2024-01-31'
                ? 10.877155447179398
                : undefined
          }))
        )
    );
    component['setUnit']('percentage');
    update();
    update();
    expect(component['periodTotal']()).toBeUndefined();
    expect(component['chartPoints']()[1].daily).toBe(0);
    expect(
      component['getValue']({ startDate: '2024-01-02', endDate: '2024-01-02' })
    ).toBeUndefined();
    expect(component['partialReturn']()?.percentage).toBe(10.877155447179398);
    expect(component['partialReturn']()?.request).toMatchObject({
      startDate: '2024-01-02',
      endDate: '2024-01-31'
    });
  });
  it.each([undefined, '2024-02-31', '2023-12-31', '2024-02-01'])(
    'does not request partial returns with missing or invalid certification %s',
    (opening) => {
      const daily = { ...response, certifiedOpeningDate: opening };
      const { component, fetchPortfolioCalendarPercentages, update } = setup(
        true,
        false,
        daily
      );
      fetchPortfolioCalendarPercentages.mockImplementation(
        (periods: { startDate: string; endDate: string }[]) =>
          of(periods.map((period) => ({ ...period, percentage: undefined })))
      );
      component['setUnit']('percentage');
      update();
      update();
      expect(component['partialReturn']()).toBeNull();
      expect(component['partialRequest']()).toBeNull();
    }
  );
  it('cancels a partial-period response after changing the visible month', () => {
    const daily = {
      ...response,
      certifiedOpeningDate: '2024-01-02',
      days: response.days.map((row, i) => ({
        ...row,
        pnl:
          i === 0
            ? { status: 'unavailable', dailyPnl: undefined }
            : { status: 'available', dailyPnl: '0' }
      }))
    } as typeof response;
    const { component, fetchPortfolioCalendarPercentages, update } = setup(
      true,
      false,
      daily
    );
    const pending = new Subject<
      { startDate: string; endDate: string; percentage?: number }[]
    >();
    let calls = 0;
    fetchPortfolioCalendarPercentages.mockImplementation(
      (periods: { startDate: string; endDate: string }[]) => {
        calls++;
        return calls === 1
          ? of(periods.map((period) => ({ ...period, percentage: undefined })))
          : pending;
      }
    );
    component['setUnit']('percentage');
    update();
    update();
    component['navigate'](1);
    update();
    pending.next([
      { startDate: '2024-01-02', endDate: '2024-01-31', percentage: 99 }
    ]);
    update();
    expect(component['partialReturn']()).toBeNull();
  });
  it('does not reuse a certificate when a new chart/filter context has the same dates', () => {
    const daily = { ...response, certifiedOpeningDate: '2024-01-01' };
    const { component, fixture, fetchPortfolioDailyPerformance, update } =
      setup(true, false, daily);
    fetchPortfolioDailyPerformance.mockReturnValueOnce(of({ ...response }));
    fixture.componentRef.setInput(
      'chart',
      chart.map((point) => ({ ...point }))
    );
    update();
    expect(component['partialRequest']()).toBeNull();
  });
  it('reproduces fixture C opening, measured zero, November monthly unavailability and exact partial interval', () => {
    const days = Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${17 + i}`,
      pnl:
        i === 0
          ? { status: 'unavailable', dailyPnl: undefined }
          : { status: 'available', dailyPnl: i === 13 ? '100' : '0' }
    }));
    const daily = { certifiedOpeningDate: '2026-11-18', days };
    const { component, fixture, fetchPortfolioCalendarPercentages, update } =
      setup(true, false, daily as typeof response);
    fixture.componentRef.setInput(
      'chart',
      days.map(({ date }) => ({ date, netPerformanceWithCurrencyEffect: 0 }))
    );
    component['referenceDate'].set(new Date(2026, 10, 1));
    fetchPortfolioCalendarPercentages.mockImplementation(
      (periods: { startDate: string; endDate: string }[]) =>
        of(
          periods.map((period) => ({
            ...period,
            percentage:
              period.startDate === '2026-11-18' &&
              period.endDate === '2026-11-30'
                ? 10.877155447179398
                : period.startDate === '2026-11-19' &&
                    period.endDate === '2026-11-19'
                  ? 0
                  : period.startDate === '2026-11-30' &&
                      period.endDate === '2026-11-30'
                    ? 10
                    : undefined
          }))
        )
    );
    component['setUnit']('percentage');
    update();
    update();
    expect(component['periodTotal']()).toBeUndefined();
    expect(
      component['getValue']({ startDate: '2026-11-18', endDate: '2026-11-18' })
    ).toBeUndefined();
    expect(
      component['getValue']({ startDate: '2026-11-19', endDate: '2026-11-19' })
    ).toBe(0);
    expect(
      component['getValue']({ startDate: '2026-11-30', endDate: '2026-11-30' })
    ).toBe(10);
    expect(
      component['chartPoints']().find((p) => p.date === '2026-11-17')?.daily
    ).toBeNull();
    expect(
      component['chartPoints']().find((p) => p.date === '2026-11-18')?.daily
    ).toBe(0);
    expect(component['partialReturn']()?.request).toMatchObject({
      startDate: '2026-11-18',
      endDate: '2026-11-30'
    });
    expect(component['partialReturn']()?.percentage).toBe(10.877155447179398);
    component['setView']('monthly');
    update();
    update();
    expect(component['periodTotal']()).toBeUndefined();
    expect(component['partialReturn']()?.request).toMatchObject({
      startDate: '2026-11-18',
      endDate: '2026-11-30'
    });
  });
});
