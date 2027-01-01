import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';

import { DataService } from './data.service';

describe('DataService market data calendar dates', () => {
  let service: DataService;
  let get: jest.Mock;

  beforeEach(() => {
    get = jest.fn();
    TestBed.configureTestingModule({
      providers: [DataService, { provide: HttpClient, useValue: { get } }]
    });
    service = TestBed.inject(DataService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function expectLocalCalendarDate(
    date: Date,
    year: number,
    month: number,
    day: number
  ) {
    expect(date).toBeInstanceOf(Date);
    expect(date.getFullYear()).toBe(year);
    expect(date.getMonth()).toBe(month - 1);
    expect(date.getDate()).toBe(day);
    expect(date.getHours()).toBe(0);
    expect(date.getMinutes()).toBe(0);
  }

  it.each([
    ['2026-03-08T00:00:00.000Z', 2026, 3, 8],
    ['2026-03-29T00:00:00.000Z', 2026, 3, 29],
    ['2026-10-25T00:00:00.000Z', 2026, 10, 25],
    ['2026-11-01T00:00:00.000Z', 2026, 11, 1],
    ['2028-02-29T00:00:00.000Z', 2028, 2, 29]
  ] as const)(
    'preserves the local calendar day for quotes and splits on %s',
    async (iso, year, month, day) => {
      get.mockReturnValue(
        of({
          marketData: [{ date: iso, marketPrice: 125 }],
          splits: [{ date: iso, ratio: 2 }]
        })
      );

      const result = await firstValueFrom(
        service.fetchMarketDataBySymbol({
          dataSource: 'YAHOO',
          symbol: 'TEST'
        })
      );

      expect(result.marketData).toEqual([
        { date: new Date(year, month - 1, day), marketPrice: 125 }
      ]);
      expect(result.splits).toEqual([
        { date: new Date(year, month - 1, day), ratio: 2 }
      ]);
      expectLocalCalendarDate(result.marketData[0].date, year, month, day);
      expectLocalCalendarDate(result.splits[0].date, year, month, day);
      expect(get).toHaveBeenCalledWith('/api/v1/asset-profiles/YAHOO/TEST');
    }
  );

  it('accepts a response without splits', async () => {
    get.mockReturnValue(
      of({
        marketData: [{ date: '2026-01-01T00:00:00.000Z', marketPrice: 125 }]
      })
    );

    const result = await firstValueFrom(
      service.fetchMarketDataBySymbol({
        dataSource: 'YAHOO',
        symbol: 'TEST'
      })
    );

    expect(result.splits).toBeUndefined();
    expectLocalCalendarDate(result.marketData[0].date, 2026, 1, 1);
  });
});
