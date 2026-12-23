import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';

import { Prisma } from '@prisma/client';

import { ExchangeRateDataService } from './exchange-rate-data.service';

describe('NG causal historical FX series', () => {
  const day = (s: string) => new Date(`${s}T00:00:00Z`);
  const row = (
    symbol: string,
    date: string,
    marketPrice: number,
    isCarriedForward = false
  ) => ({
    symbol,
    date: day(date),
    marketPrice,
    isCarriedForward,
    state: 'CLOSE',
    dataSource: 'YAHOO'
  });
  function setup(rows: ReturnType<typeof row>[]) {
    const filter = (where: any) =>
      rows
        .filter(
          (r) =>
            r.symbol === where.symbol &&
            r.dataSource === where.dataSource &&
            r.state === where.state &&
            r.isCarriedForward === where.isCarriedForward &&
            r.marketPrice > where.marketPrice.gt &&
            (!where.date.gte || r.date >= where.date.gte) &&
            r.date < where.date.lt
        )
        .sort((a, b) => a.date.getTime() - b.date.getTime());
    const marketData = {
      findMany: jest.fn(async ({ where, orderBy }) => {
        const result = filter(where);
        return orderBy?.date === 'desc' ? result.reverse() : result;
      })
    };
    const transaction = { marketData } as unknown as Prisma.TransactionClient;
    const service = new ExchangeRateDataService(
      { getDataSourceForExchangeRates: () => 'YAHOO' } as never,
      {} as never,
      {} as never,
      {} as never,
      { get: () => true } as never
    );
    const run = (start: string, end: string, from = 'USD', to = 'CHF') =>
      service.getExchangeRatesByCurrency({
        currencies: [from],
        targetCurrency: to,
        startDate: day(start),
        endDate: day(end),
        transaction
      });
    return { run, marketData, service, transaction };
  }
  it('uses the preceding original close, not future or synthetic data', async () => {
    const { run, marketData } = setup([
      row('USDCHF', '2025-01-03', 0.9),
      row('USDCHF', '2025-01-04', 1.5, true),
      row('USDCHF', '2025-01-06', 1)
    ]);
    expect(await run('2025-01-04', '2025-01-06')).toEqual({
      USDCHF: {
        '2025-01-04': 0.9,
        '2025-01-05': 0.9,
        '2025-01-06': 1
      }
    });
    expect(marketData.findMany).toHaveBeenCalledTimes(2);
    expect(await run('2025-01-04', '2025-01-05')).toEqual({
      USDCHF: {
        '2025-01-04': 0.9,
        '2025-01-05': 0.9
      }
    });
  });
  it('does not fill dates before the first valid close', async () => {
    const { run } = setup([
      row('USDCHF', '2025-01-04', 0),
      row('USDCHF', '2025-01-06', 1)
    ]);
    expect(await run('2025-01-04', '2025-01-06')).toEqual({
      USDCHF: { '2025-01-06': 1 }
    });
  });
  it('triangulates independently dated legs', async () => {
    const { run } = setup([
      row(`${DEFAULT_CURRENCY}CHF`, '2025-01-03', 2),
      row(`${DEFAULT_CURRENCY}GBP`, '2025-01-04', 3)
    ]);
    expect(await run('2025-01-04', '2025-01-05', 'CHF', 'GBP')).toEqual({
      CHFGBP: {
        '2025-01-04': 1.5,
        '2025-01-05': 1.5
      }
    });
  });
  it('preserves identity without querying the database', async () => {
    const { run, marketData } = setup([]);
    expect(await run('2025-01-04', '2025-01-04', 'CHF', 'CHF')).toEqual({
      CHFCHF: { '2025-01-04': 1 }
    });
    expect(marketData.findMany).not.toHaveBeenCalled();
  });
  it('uses the same causal rate for historical point and series conversions', async () => {
    const { run, service, transaction } = setup([
      row('USDCHF', '2025-01-03', 0.9),
      row('USDCHF', '2025-01-04', 1.5, true),
      row('USDCHF', '2025-01-06', 1)
    ]);
    const rates = await run('2025-01-04', '2025-01-06');
    for (const date of ['2025-01-04', '2025-01-05', '2025-01-06']) {
      await expect(
        service.toCurrencyAtDateRequired(
          100,
          'USD',
          'CHF',
          day(date),
          transaction
        )
      ).resolves.toBe(100 * rates.USDCHF[date]);
    }
  });
  it('rejects a historical point with only a later close', async () => {
    const { service, transaction } = setup([row('USDCHF', '2025-01-06', 1)]);
    await expect(
      service.toCurrencyAtDate(
        100,
        'USD',
        'CHF',
        day('2025-01-05'),
        transaction
      )
    ).resolves.toBeUndefined();
    await expect(
      service.toCurrencyAtDateRequired(
        100,
        'USD',
        'CHF',
        day('2025-01-05'),
        transaction
      )
    ).rejects.toThrow('Required FX conversion unavailable');
  });
  it('triangulates historical point conversions with independently dated closes', async () => {
    const { service, transaction } = setup([
      row(`${DEFAULT_CURRENCY}CHF`, '2025-01-03', 2),
      row(`${DEFAULT_CURRENCY}GBP`, '2025-01-04', 3)
    ]);
    await expect(
      service.toCurrencyAtDateRequired(
        100,
        'CHF',
        'GBP',
        day('2025-01-05'),
        transaction
      )
    ).resolves.toBe(150);
  });
  it('expires original closes after seven calendar days and resumes on a new close', async () => {
    const { run } = setup([
      row('USDCHF', '2025-01-01', 0.9),
      row('USDCHF', '2025-01-08', 1.5, true),
      row('USDCHF', '2025-01-10', 1)
    ]);
    expect(await run('2025-01-08', '2025-01-10')).toEqual({
      USDCHF: { '2025-01-08': 0.9, '2025-01-10': 1 }
    });
    expect(await run('2025-01-09', '2025-01-09')).toEqual({ USDCHF: {} });
  });
  it('uses valid triangulation when the direct close expires', async () => {
    const { run } = setup([
      row('CHFGBP', '2025-01-01', 9),
      row(`${DEFAULT_CURRENCY}CHF`, '2025-01-08', 2),
      row(`${DEFAULT_CURRENCY}GBP`, '2025-01-08', 3)
    ]);
    expect(await run('2025-01-09', '2025-01-09', 'CHF', 'GBP')).toEqual({
      CHFGBP: { '2025-01-09': 1.5 }
    });
  });
  it('rejects triangulation with an expired leg', async () => {
    const { run } = setup([
      row(`${DEFAULT_CURRENCY}CHF`, '2025-01-01', 2),
      row(`${DEFAULT_CURRENCY}GBP`, '2025-01-08', 3)
    ]);
    expect(await run('2025-01-09', '2025-01-09', 'CHF', 'GBP')).toEqual({
      CHFGBP: {}
    });
  });
  it('does not propagate market rates into future days', async () => {
    jest.useFakeTimers().setSystemTime(new Date(2025, 0, 8, 12));
    try {
      const { run, service, transaction } = setup([
        row('USDCHF', '2025-01-07', 0.9)
      ]);
      expect(await run('2025-01-08', '2025-01-10')).toEqual({
        USDCHF: { '2025-01-08': 0.9 }
      });
      await expect(
        service.toCurrencyAtDateRequired(
          100,
          'USD',
          'CHF',
          day('2025-01-09'),
          transaction
        )
      ).rejects.toThrow('Required FX conversion unavailable');
    } finally {
      jest.useRealTimers();
    }
  });
  it('preserves UTC accounting dates across a daylight saving transition', async () => {
    const { run, service, transaction } = setup([
      row('USDCHF', '2025-03-08', 0.9)
    ]);
    expect(await run('2025-03-09', '2025-03-10')).toEqual({
      USDCHF: { '2025-03-09': 0.9, '2025-03-10': 0.9 }
    });
    await expect(
      service.toCurrencyAtDateRequired(
        100,
        'USD',
        'CHF',
        day('2025-03-09'),
        transaction
      )
    ).resolves.toBe(90);
  });

  it('selects an older valid seed when a newer close is infinite', async () => {
    const { run } = setup([
      row('USDCHF', '2025-01-03', 0.9),
      row('USDCHF', '2025-01-04', Infinity)
    ]);

    expect(await run('2025-01-05', '2025-01-06')).toEqual({
      USDCHF: {
        '2025-01-05': 0.9,
        '2025-01-06': 0.9
      }
    });
  });

  it('does not replace a valid rate with an infinite observation', async () => {
    const { run } = setup([
      row('USDCHF', '2025-01-03', 0.9),
      row('USDCHF', '2025-01-04', Infinity),
      row('USDCHF', '2025-01-06', 1)
    ]);

    expect(await run('2025-01-03', '2025-01-06')).toEqual({
      USDCHF: {
        '2025-01-03': 0.9,
        '2025-01-04': 0.9,
        '2025-01-05': 0.9,
        '2025-01-06': 1
      }
    });
  });
});
