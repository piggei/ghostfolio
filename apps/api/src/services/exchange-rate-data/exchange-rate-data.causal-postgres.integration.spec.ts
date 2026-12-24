import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';

import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { ExchangeRateDataService } from './exchange-rate-data.service';

// This integration suite requires an explicitly configured disposable database.
const describeDb =
  process.env.CAUSAL_FX_TEST_DATABASE_URL !== undefined
    ? describe
    : describe.skip;

describeDb('NG causal FX real PostgreSQL', () => {
  let prisma: PrismaService;
  let service: ExchangeRateDataService;
  const day = (s: string) => new Date(`${s}T00:00:00Z`);
  const row = (
    symbol: string,
    date: string,
    marketPrice: number,
    isCarriedForward = false,
    state: 'CLOSE' | 'INTRADAY' = 'CLOSE'
  ) => ({
    symbol,
    date: day(date),
    marketPrice,
    isCarriedForward,
    state,
    dataSource: 'YAHOO' as const
  });
  beforeAll(async () => {
    const databaseUrl = process.env.CAUSAL_FX_TEST_DATABASE_URL;
    const url = new URL(databaseUrl ?? '');
    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5433' ||
      url.username !== 'ng3107' ||
      url.pathname !== '/cash_test_fx_causal_ng3108' ||
      url.search ||
      url.hash
    ) {
      throw new Error('Dedicated causal FX database required');
    }
    prisma = new PrismaService(
      new ConfigService({ DATABASE_URL: databaseUrl, LOG_LEVELS: '[]' })
    );
    await prisma.$connect();
    expect(await prisma.marketData.count()).toBe(0);
    service = new ExchangeRateDataService(
      { getDataSourceForExchangeRates: () => 'YAHOO' } as never,
      {} as never,
      prisma,
      {} as never,
      { get: () => true } as never
    );
  });
  afterAll(async () => {
    if (prisma) await prisma.$disconnect();
  });
  async function rollback(fn: (tx: Prisma.TransactionClient) => Promise<void>) {
    const marker = new Error('intentional fixture rollback');
    try {
      await prisma.$transaction(async (tx) => {
        await fn(tx);
        throw marker;
      });
      throw new Error('Transaction unexpectedly committed');
    } catch (error) {
      if (error !== marker) throw error;
    }
    expect(await prisma.marketData.count()).toBe(0);
  }
  const run = (
    tx: Prisma.TransactionClient,
    start: string,
    end: string,
    from = 'USD',
    to = 'CHF'
  ) =>
    service.getExchangeRatesByCurrency({
      currencies: [from],
      targetCurrency: to,
      startDate: day(start),
      endDate: day(end),
      transaction: tx
    });
  it('filters persisted synthetic, intraday and invalid observations and expires the seed', async () => {
    await rollback(async (tx) => {
      await tx.marketData.createMany({
        data: [
          row('USDCHF', '2025-01-01', 0.9),
          row('USDCHF', '2025-01-03', 1.5, true),
          row('USDCHF', '2025-01-04', 1.6, false, 'INTRADAY'),
          row('USDCHF', '2025-01-05', 0),
          row('USDCHF', '2025-01-06', -1),
          row('USDCHF', '2025-01-10', 1)
        ]
      });
      await tx.$executeRaw`UPDATE "MarketData" SET "marketPrice" = 'NaN'::double precision WHERE "symbol" = 'USDCHF' AND "date" = '2025-01-05'::timestamp`;
      await tx.$executeRaw`UPDATE "MarketData" SET "marketPrice" = 'Infinity'::double precision WHERE "symbol" = 'USDCHF' AND "date" = '2025-01-06'::timestamp`;
      expect(await run(tx, '2025-01-04', '2025-01-10')).toEqual({
        USDCHF: {
          '2025-01-04': 0.9,
          '2025-01-05': 0.9,
          '2025-01-06': 0.9,
          '2025-01-07': 0.9,
          '2025-01-08': 0.9,
          '2025-01-10': 1
        }
      });
      await expect(
        service.toCurrencyAtDateRequired(
          100,
          'USD',
          'CHF',
          day('2025-01-08'),
          tx
        )
      ).resolves.toBe(90);
      await expect(
        service.toCurrencyAtDateRequired(
          100,
          'USD',
          'CHF',
          day('2025-01-09'),
          tx
        )
      ).rejects.toThrow('Required FX conversion unavailable');
      expect(await prisma.marketData.count()).toBe(0);
    });
  });
  it('triangulates independently dated real closes and rejects a stale leg', async () => {
    await rollback(async (tx) => {
      await tx.marketData.createMany({
        data: [
          row(`${DEFAULT_CURRENCY}CHF`, '2025-01-03', 2),
          row(`${DEFAULT_CURRENCY}GBP`, '2025-01-04', 3)
        ]
      });
      expect(await run(tx, '2025-01-05', '2025-01-05', 'CHF', 'GBP')).toEqual({
        CHFGBP: { '2025-01-05': 1.5 }
      });
      expect(await run(tx, '2025-01-11', '2025-01-11', 'CHF', 'GBP')).toEqual({
        CHFGBP: {}
      });
    });
  });
  it('never backfills from a later persisted close', async () => {
    await rollback(async (tx) => {
      await tx.marketData.create({ data: row('USDCHF', '2025-01-06', 1) });
      expect(await run(tx, '2025-01-04', '2025-01-05')).toEqual({ USDCHF: {} });
    });
  });
  it('uses the requested timezone in Jest', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
      process.env.TEST_TZ
    );
  });
  it('uses the older finite seed behind persisted NaN and Infinity', async () => {
    await rollback(async (tx) => {
      await tx.marketData.createMany({
        data: [
          row('USDCHF', '2025-01-01', 0.9),
          row('USDCHF', '2025-01-02', 1),
          row('USDCHF', '2025-01-03', 1)
        ]
      });
      await tx.$executeRaw`UPDATE "MarketData" SET "marketPrice" = 'NaN'::double precision WHERE "symbol" = 'USDCHF' AND "date" = '2025-01-02'::timestamp`;
      await tx.$executeRaw`UPDATE "MarketData" SET "marketPrice" = 'Infinity'::double precision WHERE "symbol" = 'USDCHF' AND "date" = '2025-01-03'::timestamp`;
      expect(await run(tx, '2025-01-04', '2025-01-09')).toEqual({
        USDCHF: {
          '2025-01-04': 0.9,
          '2025-01-05': 0.9,
          '2025-01-06': 0.9,
          '2025-01-07': 0.9,
          '2025-01-08': 0.9
        }
      });
    });
  });
  it('converts denominations through causal root closes without renewing their age', async () => {
    await rollback(async (tx) => {
      await tx.marketData.createMany({
        data: [
          row('GBPCHF', '2025-01-01', 1.2),
          row('CHFGBP', '2025-01-01', 0.8)
        ]
      });
      expect(await run(tx, '2025-01-08', '2025-01-09', 'GBp', 'CHF')).toEqual({
        GBpCHF: { '2025-01-08': 0.012 }
      });
      expect(await run(tx, '2025-01-08', '2025-01-09', 'CHF', 'GBp')).toEqual({
        CHFGBp: { '2025-01-08': 80 }
      });
      expect(await run(tx, '2025-01-08', '2025-01-09', 'GBp', 'GBP')).toEqual({
        GBpGBP: { '2025-01-08': 0.01, '2025-01-09': 0.01 }
      });
      await expect(
        service.toCurrencyAtDateRequired(
          100,
          'GBp',
          'CHF',
          day('2025-01-08'),
          tx
        )
      ).resolves.toBeCloseTo(1.2);
    });
  });
  it('keeps two real Prisma reads for short and multi-year direct series', async () => {
    await rollback(async (tx) => {
      const data = Array.from({ length: 1827 }, (_, i) => ({
        ...row('USDCHF', '2020-01-01', 0.9),
        date: new Date(Date.UTC(2020, 0, 1 + i))
      }));
      await tx.marketData.createMany({ data });
      const reads = jest.spyOn(tx.marketData, 'findMany');
      try {
        const short = await run(tx, '2020-01-02', '2020-01-03');
        expect(reads).toHaveBeenCalledTimes(2);
        reads.mockClear();
        const long = await run(tx, '2020-01-02', '2024-12-31');
        expect(reads).toHaveBeenCalledTimes(2);
        expect(Object.keys(long.USDCHF)).toHaveLength(1826);
        for (const [date, rate] of Object.entries(short.USDCHF)) {
          expect(long.USDCHF[date]).toBe(rate);
        }
      } finally {
        reads.mockRestore();
      }
    });
  });
});
