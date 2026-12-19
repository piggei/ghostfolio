import {
  addCalendarDays,
  aggregatePnlCalendarDays,
  aggregatePnlCalendarWeek,
  getIndependentPnlRange,
  getLocalTodayKey,
  getPnlCalendarDataRange,
  getMonday,
  getPnlCalendarDays,
  getPnlChartPoints
} from './portfolio-pnl-calendar.helper';

describe('PnL calendar', () => {
  it('calculates monetary PnL and changes in percentage points from cumulative values', () => {
    const days = getPnlCalendarDays([
      {
        date: '2026-01-01',
        netPerformanceWithCurrencyEffect: 50,
        netPerformanceInPercentageWithCurrencyEffect: 0.05
      },
      {
        date: '2026-01-02',
        netPerformanceWithCurrencyEffect: 65,
        netPerformanceInPercentageWithCurrencyEffect: 0.055
      },
      {
        date: '2026-01-03',
        netPerformanceWithCurrencyEffect: 60,
        netPerformanceInPercentageWithCurrencyEffect: 0.04
      }
    ]);

    expect(days[0].amount).toBe(15);
    expect(days[0].percentagePoints).toBeCloseTo(0.5);
    expect(days[1].amount).toBe(-5);
    expect(days[1].percentagePoints).toBeCloseTo(-1.5);
  });

  it('does not confuse capital deposits with profit', () => {
    expect(
      getPnlCalendarDays([
        {
          date: '2026-03-10',
          netPerformanceWithCurrencyEffect: 25,
          valueWithCurrencyEffect: 1000
        },
        {
          date: '2026-03-11',
          netPerformanceWithCurrencyEffect: 25,
          valueWithCurrencyEffect: 11000
        }
      ])[0].amount
    ).toBe(0);
  });

  it('does not invent values when performance fields are absent', () => {
    expect(
      getPnlCalendarDays([
        { date: '2026-01-01' },
        { date: '2026-01-02', netPerformanceWithCurrencyEffect: 10 },
        {
          date: '2026-01-03',
          netPerformanceWithCurrencyEffect: 15,
          netPerformanceInPercentageWithCurrencyEffect: 0.02
        }
      ])
    ).toEqual([{ amount: 5, date: '2026-01-03', percentagePoints: undefined }]);
  });

  it('aggregates only observed days and distinguishes missing from zero', () => {
    const days = [
      { amount: 10, date: '2026-01-02', percentagePoints: 0.5 },
      { amount: -10, date: '2026-01-05', percentagePoints: -0.25 }
    ];

    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-01-01',
        endDate: '2026-01-04'
      })
    ).toEqual({
      amount: 10,
      startDate: '2026-01-01',
      endDate: '2026-01-04',
      percentagePoints: 0.5
    });

    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-01-02',
        endDate: '2026-01-05'
      })
    ).toEqual({
      amount: 0,
      startDate: '2026-01-02',
      endDate: '2026-01-05',
      percentagePoints: 0.25
    });

    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-02-01',
        endDate: '2026-02-28'
      }).amount
    ).toBeUndefined();
  });

  it('preserves complete weeks across month boundaries while keeping monthly totals independent', () => {
    const days = [
      { date: '2026-09-30', amount: 200, percentagePoints: 2 },
      { date: '2026-10-01', amount: 10, percentagePoints: 0.1 },
      { date: '2026-10-04', amount: -2, percentagePoints: -0.02 },
      { date: '2026-10-05', amount: 3, percentagePoints: 0.03 },
      { date: '2026-10-31', amount: 5, percentagePoints: 0.05 },
      { date: '2026-11-01', amount: 100, percentagePoints: 1 }
    ];

    const septemberWeekStart = getMonday('2026-09-30');
    const octoberWeekStart = getMonday('2026-10-01');

    expect(septemberWeekStart).toBe(octoberWeekStart);

    const week = aggregatePnlCalendarWeek({
      days,
      weekStart: octoberWeekStart
    });

    expect(week).toEqual({
      amount: 208,
      percentagePoints: 2.08,
      startDate: '2026-09-28',
      endDate: '2026-10-04'
    });

    const octoberTotal = aggregatePnlCalendarDays({
      days,
      startDate: '2026-10-01',
      endDate: '2026-10-31'
    });

    expect(octoberTotal.amount).toBe(16);
  });

  it('requests the complete weekly grid without changing other calendar ranges', () => {
    const april = getPnlCalendarDataRange({
      referenceDate: new Date(2026, 3, 15),
      view: 'weekly',
      today: '2026-12-31'
    });

    const may = getPnlCalendarDataRange({
      referenceDate: new Date(2026, 4, 15),
      view: 'weekly',
      today: '2026-12-31'
    });

    expect(april).toEqual({
      startDate: '2026-03-30',
      endDate: '2026-05-03'
    });

    expect(may).toEqual({
      startDate: '2026-04-27',
      endDate: '2026-05-31'
    });

    expect(
      getPnlCalendarDataRange({
        referenceDate: new Date(2026, 3, 15),
        view: 'weekly',
        today: '2026-12-31',
        firstHistoricalDate: '2026-04-02'
      })
    ).toEqual({
      startDate: '2026-04-02',
      endDate: '2026-05-03'
    });

    expect(
      getPnlCalendarDataRange({
        referenceDate: new Date(2026, 3, 15),
        view: 'daily',
        today: '2026-12-31'
      })
    ).toEqual({
      startDate: '2026-04-01',
      endDate: '2026-04-30'
    });

    expect(
      getPnlCalendarDataRange({
        referenceDate: new Date(2026, 3, 15),
        view: 'monthly',
        today: '2027-12-31'
      })
    ).toEqual({
      startDate: '2026-01-01',
      endDate: '2026-12-31'
    });

    expect(
      getPnlCalendarDataRange({
        referenceDate: new Date(2026, 3, 15),
        view: 'last30',
        today: '2026-12-31'
      })
    ).toEqual({
      startDate: '2026-03-17',
      endDate: '2026-04-15'
    });
  });

  it('never approximates a financial return from the opening portfolio value', () => {
    const days = getPnlCalendarDays([
      {
        date: '2026-01-01',
        netPerformanceWithCurrencyEffect: 100,
        valueWithCurrencyEffect: 1000
      },
      {
        date: '2026-01-02',
        netPerformanceWithCurrencyEffect: 120,
        valueWithCurrencyEffect: 1200
      },
      {
        date: '2026-01-03',
        netPerformanceWithCurrencyEffect: 90,
        valueWithCurrencyEffect: 1150
      }
    ]);
    const period = aggregatePnlCalendarDays({
      days,
      startDate: '2026-01-02',
      endDate: '2026-01-03'
    });
    expect(period.amount).toBe(-10);
    expect('percentage' in period).toBe(false);
  });

  it('preserves zero monetary PnL with a deposit', () => {
    const days = getPnlCalendarDays([
      {
        date: '2026-03-10',
        netPerformanceWithCurrencyEffect: 25,
        valueWithCurrencyEffect: 1000
      },
      {
        date: '2026-03-11',
        netPerformanceWithCurrencyEffect: 25,
        valueWithCurrencyEffect: 11000
      }
    ]);
    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-03-11',
        endDate: '2026-03-11'
      }).amount
    ).toBe(0);
  });

  it('handles a rolling 30-day interval across years', () => {
    expect(addCalendarDays('2026-01-13', -29)).toBe('2025-12-15');
    expect(addCalendarDays('2026-10-13', -29)).toBe('2026-09-14');
  });

  it('handles Mondays, Sundays, leap days and calendar-year boundaries', () => {
    expect(getMonday('2026-01-01')).toBe('2025-12-29');
    expect(getMonday('2026-01-04')).toBe('2025-12-29');
    expect(getMonday('2026-01-05')).toBe('2026-01-05');
    expect(addCalendarDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addCalendarDays('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('never attributes a multi-day cumulative change to a single day', () => {
    const days = getPnlCalendarDays([
      { date: '2026-01-02', netPerformanceWithCurrencyEffect: 10 },
      { date: '2026-01-05', netPerformanceWithCurrencyEffect: 40 },
      { date: '2026-01-06', netPerformanceWithCurrencyEffect: 45 }
    ]);
    expect(days).toEqual([
      { amount: 5, date: '2026-01-06', percentagePoints: undefined }
    ]);
  });

  it('accepts contiguous dates across a leap day and a year boundary', () => {
    const days = getPnlCalendarDays([
      { date: '2024-02-28', netPerformanceWithCurrencyEffect: 1 },
      { date: '2024-02-29', netPerformanceWithCurrencyEffect: 3 },
      { date: '2024-03-01', netPerformanceWithCurrencyEffect: 6 },
      { date: '2024-12-31', netPerformanceWithCurrencyEffect: 20 },
      { date: '2025-01-01', netPerformanceWithCurrencyEffect: 24 }
    ]);
    expect(days.map(({ date, amount }) => ({ date, amount }))).toEqual([
      { date: '2024-02-29', amount: 2 },
      { date: '2024-03-01', amount: 3 },
      { date: '2025-01-01', amount: 4 }
    ]);
  });

  it('hides incomplete weekly and monthly monetary totals, rather than reporting partial sums', () => {
    const days = [
      { date: '2026-01-02', amount: 10 },
      { date: '2026-01-04', amount: 20 }
    ];
    const result = aggregatePnlCalendarDays({
      days,
      startDate: '2026-01-02',
      endDate: '2026-01-04',
      requireComplete: true,
      asOfDate: '2026-01-04'
    });
    expect(result.amount).toBeUndefined();
    // The legacy aggregate remains useful for explicitly partial sums.
    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-01-02',
        endDate: '2026-01-04'
      }).amount
    ).toBe(30);
  });

  it('preserves a real zero and does not require dates in the future', () => {
    const days = [
      { date: '2026-10-12', amount: 0 },
      { date: '2026-10-13', amount: 0 }
    ];
    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-10-12',
        endDate: '2026-10-31',
        requireComplete: true,
        asOfDate: '2026-10-13'
      }).amount
    ).toBe(0);
    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-10-14',
        endDate: '2026-10-31',
        requireComplete: true,
        asOfDate: '2026-10-13'
      }).amount
    ).toBeUndefined();
  });

  it('treats absent or undefined monetary observations as incomplete', () => {
    expect(
      aggregatePnlCalendarDays({
        days: [
          { date: '2026-01-01', amount: 2 },
          { date: '2026-01-02', percentagePoints: 0.1 }
        ],
        startDate: '2026-01-01',
        endDate: '2026-01-02',
        requireComplete: true,
        asOfDate: '2026-01-02'
      }).amount
    ).toBeUndefined();
  });

  it('uses the local calendar day instead of a UTC date', () => {
    const now = new Date(2026, 9, 13, 0, 15);
    expect(getLocalTodayKey(now)).toBe('2026-10-13');
  });

  it('does not mistake pre-inception dates for gaps, but rejects later missing days', () => {
    const days = [
      { date: '2026-01-15', amount: 0 },
      { date: '2026-01-16', amount: 4 },
      { date: '2026-01-17', amount: -1 }
    ];
    expect(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-01-01',
        endDate: '2026-01-17',
        requireComplete: true,
        asOfDate: '2026-01-17',
        firstHistoricalDate: '2026-01-15'
      }).amount
    ).toBe(3);
    expect(
      aggregatePnlCalendarDays({
        days: [...days, { date: '2026-01-19', amount: 2 }],
        startDate: '2026-01-01',
        endDate: '2026-01-19',
        requireComplete: true,
        asOfDate: '2026-01-19',
        firstHistoricalDate: '2026-01-15'
      }).amount
    ).toBeUndefined();
    // A missing day at the start is still a gap when earlier history exists.
    expect(
      aggregatePnlCalendarDays({
        days: [{ date: '2025-12-31', amount: 1 }, ...days],
        startDate: '2026-01-01',
        endDate: '2026-01-17',
        requireComplete: true,
        asOfDate: '2026-01-17'
      }).amount
    ).toBeUndefined();
  });

  it('does not report a complete total before any observed monetary day', () => {
    expect(
      aggregatePnlCalendarDays({
        days: [],
        startDate: '2026-01-01',
        endDate: '2026-01-31',
        requireComplete: true,
        asOfDate: '2026-01-31'
      }).amount
    ).toBeUndefined();
  });

  it('does not infer inception from the first PnL point alone', () => {
    expect(
      aggregatePnlCalendarDays({
        days: [{ date: '2026-01-15', amount: 10 }],
        startDate: '2026-01-01',
        endDate: '2026-01-15',
        requireComplete: true,
        asOfDate: '2026-01-15'
      }).amount
    ).toBeUndefined();
  });

  it('handles a synthetic first month with purchases on October 9 and 18', () => {
    // Entirely artificial chart: the first activity occurs on October 9.
    // The second purchase adds capital but does not generate profit itself.
    const chart = [
      {
        date: '2026-10-09',
        netPerformanceWithCurrencyEffect: 0,
        valueWithCurrencyEffect: 1000
      },
      ...Array.from({ length: 14 }, (_, index) => {
        const day = index + 10;
        const netPerformance =
          day === 18 ? -40 : day === 23 ? -45 : -5 * (day - 9);
        return {
          date: `2026-10-${String(day).padStart(2, '0')}`,
          netPerformanceWithCurrencyEffect: netPerformance,
          valueWithCurrencyEffect: (day >= 18 ? 2000 : 1000) + netPerformance
        };
      })
    ];
    const days = getPnlCalendarDays(chart);
    const month = aggregatePnlCalendarDays({
      days,
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      requireComplete: true,
      firstHistoricalDate: '2026-10-09',
      asOfDate: '2026-10-23'
    });

    expect(days[0]).toMatchObject({ date: '2026-10-10', amount: -5 });
    expect(days.find(({ date }) => date === '2026-10-18')?.amount).toBe(0);
    expect(month.amount).toBe(-45);
    expect(days.some(({ date }) => date < '2026-10-09')).toBe(false);
  });

  it('rejects a missing day after synthetic inception, even with two purchases', () => {
    const days = Array.from({ length: 14 }, (_, index) => ({
      date: `2026-10-${String(index + 10).padStart(2, '0')}`,
      amount: index === 8 ? 0 : -2
    }));
    const month = aggregatePnlCalendarDays({
      days: days.filter(({ date }) => date !== '2026-10-14'),
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      firstHistoricalDate: '2026-10-09',
      requireComplete: true,
      asOfDate: '2026-10-23'
    });
    expect(month.amount).toBeUndefined();
  });
});

describe('PnL chart points', () => {
  it('starts at the selected period and preserves zero and negative values', () => {
    const days = [
      { date: '2026-12-04', amount: 100 },
      { date: '2026-12-05', amount: 0.28 },
      { date: '2026-12-06', amount: -0.63 },
      { date: '2026-12-07', amount: 0 },
      { date: '2026-12-08', amount: 0.17 }
    ];
    const points = getPnlChartPoints({
      days,
      startDate: '2026-12-05',
      endDate: '2026-12-08'
    });
    expect(points.map(({ daily }) => daily)).toEqual([0.28, -0.63, 0, 0.17]);
    expect(points[0].cumulative).toBeCloseTo(0.28);
    expect(points[2].cumulative).toBeCloseTo(-0.35);
    expect(points[3].cumulative).toBeCloseTo(-0.18);
    expect(points[3].cumulative).toBe(
      aggregatePnlCalendarDays({
        days,
        startDate: '2026-12-05',
        endDate: '2026-12-08',
        requireComplete: true,
        asOfDate: '2026-12-08'
      }).amount
    );
  });

  it('does not present a partial cumulative sum after a missing day', () => {
    expect(
      getPnlChartPoints({
        days: [
          { date: '2026-12-05', amount: 5 },
          { date: '2026-12-07', amount: -2 },
          { date: '2026-12-08', amount: Number.NaN },
          { date: '2026-12-09', amount: 0 }
        ],
        startDate: '2026-12-05',
        endDate: '2026-12-09'
      })
    ).toEqual([
      { date: '2026-12-05', daily: 5, cumulative: 5 },
      { date: '2026-12-06', daily: null, cumulative: null },
      { date: '2026-12-07', daily: -2, cumulative: null },
      { date: '2026-12-08', daily: null, cumulative: null },
      { date: '2026-12-09', daily: 0, cumulative: null }
    ]);
  });

  it('keeps the first missing day unavailable instead of assuming zero', () => {
    expect(
      getPnlChartPoints({
        days: [{ date: '2026-01-01', amount: 1 }],
        startDate: '2025-12-31',
        endDate: '2026-01-01'
      })
    ).toEqual([
      { date: '2025-12-31', daily: null, cumulative: null },
      { date: '2026-01-01', daily: 1, cumulative: null }
    ]);
  });

  it('starts cumulative PnL at an explicitly certified opening only', () => {
    const points = getPnlChartPoints({
      startDate: '2026-11-17',
      endDate: '2026-11-21',
      certifiedOpeningDate: '2026-11-18',
      days: [
        { date: '2026-11-18', amount: 0 },
        { date: '2026-11-19', amount: 100 },
        { date: '2026-11-20', amount: 0 },
        { date: '2026-11-21', amount: 0 }
      ]
    });
    expect(points.map(({ daily }) => daily)).toEqual([null, 0, 100, 0, 0]);
    expect(points.map(({ cumulative }) => cumulative)).toEqual([
      null,
      0,
      100,
      100,
      100
    ]);
  });

  it('does not recover cumulative PnL after a gap at or after certified opening', () => {
    for (const days of [
      [{ date: '2026-11-19', amount: 100 }],
      [
        { date: '2026-11-18', amount: 0 },
        { date: '2026-11-20', amount: 100 }
      ]
    ]) {
      const points = getPnlChartPoints({
        startDate: '2026-11-17',
        endDate: '2026-11-20',
        certifiedOpeningDate: '2026-11-18',
        days
      });
      expect(points.at(-1)?.cumulative).toBeNull();
    }
  });

  it('does not trust an absent or invalid opening certificate', () => {
    for (const certifiedOpeningDate of [
      undefined,
      '2026-11-16',
      '2026-11-20',
      '2026-02-30',
      'not-a-date'
    ]) {
      const points = getPnlChartPoints({
        startDate: '2026-11-17',
        endDate: '2026-11-19',
        certifiedOpeningDate,
        days: [{ date: '2026-11-19', amount: 100 }]
      });
      expect(points.at(-1)?.cumulative).toBeNull();
    }
  });

  it('does not discard a real earlier daily observation for a contradictory certificate', () => {
    const points = getPnlChartPoints({
      startDate: '2026-11-17',
      endDate: '2026-11-19',
      certifiedOpeningDate: '2026-11-18',
      days: [
        { date: '2026-11-17', amount: 5 },
        { date: '2026-11-18', amount: 0 },
        { date: '2026-11-19', amount: 100 }
      ]
    });
    expect(points.map(({ cumulative }) => cumulative)).toEqual([5, 5, 105]);
  });

  it('returns an empty series for an empty interval', () => {
    expect(
      getPnlChartPoints({
        days: [],
        startDate: '2026-12-06',
        endDate: '2026-12-05'
      })
    ).toEqual([]);
  });
});

describe('Daily NAV inception completeness', () => {
  const period = {
    startDate: '2026-01-01',
    endDate: '2026-01-04',
    firstHistoricalDate: '2026-01-03',
    requireComplete: true,
    requireFirstHistoricalDay: true,
    asOfDate: '2026-01-04'
  };

  it('does not require pre-inception days but includes inception itself', () => {
    expect(
      aggregatePnlCalendarDays({
        ...period,
        days: [
          { date: '2026-01-03', amount: 0 },
          { date: '2026-01-04', amount: 3 }
        ]
      }).amount
    ).toBe(3);
  });

  it('rejects a missing inception observation in a NAV series', () => {
    expect(
      aggregatePnlCalendarDays({
        ...period,
        days: [{ date: '2026-01-04', amount: 3 }]
      }).amount
    ).toBeUndefined();
  });

  it('propagates the strict inception rule into complete weeks', () => {
    expect(
      aggregatePnlCalendarWeek({
        days: [{ date: '2026-01-04', amount: 3 }],
        weekStart: '2025-12-29',
        firstHistoricalDate: '2026-01-03',
        requireComplete: true,
        requireFirstHistoricalDay: true,
        asOfDate: '2026-01-04'
      }).amount
    ).toBeUndefined();
  });
});

describe('Independent PnL chart ranges', () => {
  const firstHistoricalDate = '2020-01-01';

  it.each([
    ['1m', '2026-03-31', '2026-02-28'],
    ['1m', '2024-03-31', '2024-02-29'],
    ['3m', '2026-03-31', '2025-12-31'],
    ['6m', '2026-08-31', '2026-02-28'],
    ['1y', '2024-02-29', '2023-02-28'],
    ['ytd', '2026-12-13', '2026-01-01'],
    ['max', '2026-12-13', '2020-01-01']
  ] as const)('resolves %s on %s', (range, today, startDate) => {
    expect(
      getIndependentPnlRange({ range, today, firstHistoricalDate })
    ).toEqual({ startDate, endDate: today });
  });

  it('clips preset ranges to known portfolio inception', () => {
    expect(
      getIndependentPnlRange({
        range: '1y',
        today: '2026-12-13',
        firstHistoricalDate: '2026-12-01'
      })
    ).toEqual({ startDate: '2026-12-01', endDate: '2026-12-13' });
  });

  it('requires an available historical start', () => {
    expect(
      getIndependentPnlRange({ range: 'max', today: '2026-12-13' })
    ).toBeNull();
    expect(
      getIndependentPnlRange({
        range: 'max',
        today: '2026-12-13',
        firstHistoricalDate: '2026-12-14'
      })
    ).toBeNull();
  });

  it.each([
    ['', '2026-12-13'],
    ['2026-02-30', '2026-12-13'],
    ['2026-12-10', '2026-12-09'],
    ['2019-12-31', '2026-12-13'],
    ['2026-12-01', '2026-12-14'],
    ['2026-12-01', '']
  ])('rejects custom dates %s to %s', (customStart, customEnd) => {
    expect(
      getIndependentPnlRange({
        range: 'custom',
        firstHistoricalDate,
        today: '2026-12-13',
        customStart,
        customEnd
      })
    ).toBeNull();
  });

  it('accepts a single-day custom range', () => {
    expect(
      getIndependentPnlRange({
        range: 'custom',
        firstHistoricalDate,
        today: '2026-12-13',
        customStart: '2026-12-13',
        customEnd: '2026-12-13'
      })
    ).toEqual({ startDate: '2026-12-13', endDate: '2026-12-13' });
  });
});
