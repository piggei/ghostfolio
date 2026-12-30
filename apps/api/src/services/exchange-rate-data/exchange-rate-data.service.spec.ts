import { parseRequiredDate } from '@ghostfolio/api/helper/date.test-utils';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';
import { getStartOfUtcDateOfYesterday } from '@ghostfolio/common/helper';

import { Logger } from '@nestjs/common';
import { DataSource, Prisma } from '@prisma/client';

import { ExchangeRateDataService } from './exchange-rate-data.service';
import {
  createPortfolioResponseFxCapture,
  validatePortfolioResponseFxCapture
} from './interfaces/portfolio-response-fx-capture.interface';

describe('ExchangeRateDataService transaction support', () => {
  let service: ExchangeRateDataService;
  let get: jest.Mock;
  let getRange: jest.Mock;

  const transaction = {} as Prisma.TransactionClient;
  const date = new Date('2024-01-15T00:00:00.000Z');
  const startDate = new Date(2024, 0, 1);
  const endDate = new Date(2024, 0, 1, 23, 59, 59, 999);
  const marketStartDate = new Date('2024-01-01T00:00:00.000Z');
  const marketEndDate = new Date('2024-01-02T00:00:00.000Z');

  beforeEach(() => {
    get = jest.fn();
    getRange = jest.fn();

    service = new ExchangeRateDataService(
      {
        getDataSourceForExchangeRates: jest
          .fn()
          .mockReturnValue(DataSource.YAHOO)
      } as never,
      { get, getRange } as never,
      {} as never,
      {} as never
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('toCurrencyAtDate', () => {
    it('uses the transaction for a direct conversion', async () => {
      get.mockResolvedValue({ marketPrice: 0.9 });

      const result = await service.toCurrencyAtDate(
        100,
        'EUR',
        'USD',
        date,
        transaction
      );

      expect(result).toBe(90);
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith({
        dataSource: DataSource.YAHOO,
        symbol: 'EURUSD',
        date: new Date(2024, 0, 15),
        transaction
      });
    });

    it('uses the same transaction for both legs of a triangulated conversion', async () => {
      get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ marketPrice: 0.8 })
        .mockResolvedValueOnce({ marketPrice: 1.25 });

      const result = await service.toCurrencyAtDate(
        100,
        'CHF',
        'GBP',
        date,
        transaction
      );

      expect(result).toBe(156.25);
      expect(get).toHaveBeenCalledTimes(3);

      expect(get).toHaveBeenNthCalledWith(1, {
        dataSource: DataSource.YAHOO,
        symbol: 'CHFGBP',
        date: new Date(2024, 0, 15),
        transaction
      });

      expect(get).toHaveBeenNthCalledWith(2, {
        dataSource: DataSource.YAHOO,
        symbol: `${DEFAULT_CURRENCY}CHF`,
        date: new Date(2024, 0, 15),
        transaction
      });

      expect(get).toHaveBeenNthCalledWith(3, {
        dataSource: DataSource.YAHOO,
        symbol: `${DEFAULT_CURRENCY}GBP`,
        date: new Date(2024, 0, 15),
        transaction
      });
    });

    it('preserves autonomous direct conversion without a transaction', async () => {
      get.mockResolvedValue({ marketPrice: 0.9 });

      const result = await service.toCurrencyAtDate(100, 'EUR', 'USD', date);

      expect(result).toBe(90);
      expect(get).toHaveBeenCalledWith({
        dataSource: DataSource.YAHOO,
        symbol: 'EURUSD',
        date: new Date(2024, 0, 15),
        transaction: undefined
      });
    });

    it('returns undefined when neither direct nor triangulated rates are available', async () => {
      get.mockResolvedValue(null);

      const result = await service.toCurrencyAtDate(
        100,
        'CHF',
        'GBP',
        date,
        transaction
      );

      expect(result).toBeUndefined();
      expect(get).toHaveBeenCalledTimes(3);
      expect(get).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ transaction })
      );
      expect(get).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ transaction })
      );
    });

    it('uses the current rate for a UTC-midnight accounting date', async () => {
      jest.useFakeTimers().setSystemTime(new Date(2026, 11, 16, 0, 1));

      const currentConversion = jest
        .spyOn(service as any, 'resolveCurrentExchangeRate')
        .mockReturnValue(0.9);

      try {
        expect(
          await service.toCurrencyAtDate(
            100,
            'EUR',
            'USD',
            new Date('2026-12-16T00:00:00.000Z')
          )
        ).toBe(90);

        expect(currentConversion).toHaveBeenCalledWith('EUR', 'USD');

        expect(get).not.toHaveBeenCalled();
      } finally {
        currentConversion.mockRestore();
      }
    });

    it.each(['2026-03-08', '2026-03-29', '2026-10-25', '2026-11-01'])(
      'preserves the historical accounting day %s',
      async (day) => {
        jest.useFakeTimers().setSystemTime(new Date(2026, 11, 16, 12));

        get.mockResolvedValue({ marketPrice: 0.9 });

        const original = new Date(`${day}T00:00:00.000Z`);

        expect(
          await service.toCurrencyAtDate(
            100,
            'EUR',
            'USD',
            original,
            transaction
          )
        ).toBe(90);

        const [year, month, date] = day.split('-').map(Number);

        expect(get).toHaveBeenCalledWith({
          dataSource: DataSource.YAHOO,
          symbol: 'EURUSD',
          date: new Date(year, month - 1, date),
          transaction
        });

        expect(original.toISOString()).toBe(`${day}T00:00:00.000Z`);
      }
    );
  });

  describe('getExchangeRatesByCurrency', () => {
    it('uses the transaction for a direct historical conversion', async () => {
      jest.useFakeTimers().setSystemTime(endDate);
      getRange.mockResolvedValue([{ date: marketStartDate, marketPrice: 0.9 }]);

      const result = await service.getExchangeRatesByCurrency({
        currencies: ['EUR'],
        startDate,
        endDate,
        targetCurrency: 'USD',
        transaction
      });

      expect(result.EURUSD['2024-01-01']).toBe(0.9);
      expect(getRange).toHaveBeenCalledTimes(1);
      expect(getRange).toHaveBeenCalledWith({
        assetProfileIdentifiers: [
          {
            dataSource: DataSource.YAHOO,
            symbol: 'EURUSD'
          }
        ],
        dateQuery: {
          gte: marketStartDate,
          lt: marketEndDate
        },
        transaction
      });
    });

    it('uses the same transaction for both legs of a historical triangulated conversion', async () => {
      jest.useFakeTimers().setSystemTime(endDate);
      getRange
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ date: marketStartDate, marketPrice: 0.8 }])
        .mockResolvedValueOnce([{ date: marketStartDate, marketPrice: 1.25 }]);

      const result = await service.getExchangeRatesByCurrency({
        currencies: ['CHF'],
        startDate,
        endDate,
        targetCurrency: 'GBP',
        transaction
      });

      expect(result.CHFGBP['2024-01-01']).toBe(1.5625);
      expect(getRange).toHaveBeenCalledTimes(3);

      for (const [call] of getRange.mock.calls) {
        expect(call.transaction).toBe(transaction);
      }

      expect(
        getRange.mock.calls.map(
          ([call]) => call.assetProfileIdentifiers[0].symbol
        )
      ).toEqual(['CHFGBP', `${DEFAULT_CURRENCY}CHF`, `${DEFAULT_CURRENCY}GBP`]);
    });

    it('preserves autonomous historical conversion without a transaction', async () => {
      jest.useFakeTimers().setSystemTime(endDate);
      getRange.mockResolvedValue([{ date: marketStartDate, marketPrice: 0.9 }]);

      const result = await service.getExchangeRatesByCurrency({
        currencies: ['EUR'],
        startDate,
        endDate,
        targetCurrency: 'USD'
      });

      expect(result.EURUSD['2024-01-01']).toBe(0.9);
      expect(getRange).toHaveBeenCalledWith(
        expect.objectContaining({
          transaction: undefined
        })
      );
    });
  });
});

describe('ExchangeRateDataService refresh publication', () => {
  type Quotes = Record<string, { marketPrice: number }>;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((complete) => {
      resolve = complete;
    });
    return { promise, resolve };
  }

  const quote = (eur: number, chf?: number): Quotes => ({
    'YAHOO-USDEUR': { marketPrice: eur },
    ...(chf === undefined ? {} : { 'YAHOO-USDCHF': { marketPrice: chf } })
  });

  let service: ExchangeRateDataService;
  let accounts: jest.Mock;
  let getQuotes: jest.Mock;

  beforeEach(() => {
    accounts = jest.fn().mockResolvedValue([{ currency: 'EUR' }]);
    getQuotes = jest.fn().mockResolvedValue(quote(0.5));
    service = new ExchangeRateDataService(
      {
        getDataSourceForExchangeRates: jest
          .fn()
          .mockReturnValue(DataSource.YAHOO),
        getHistorical: jest.fn().mockResolvedValue({}),
        getQuotes
      } as never,
      {} as never,
      {
        account: { findMany: accounts },
        symbolProfile: { findMany: jest.fn().mockResolvedValue([]) }
      } as never,
      { getByKey: jest.fn().mockResolvedValue([]) } as never,
      { get: (name: string) => name === 'GHOSTFOLIO_NG' } as never
    );
  });

  it('publishes the currency universe and both FX directions on its first successful initialization', async () => {
    await service.initialize();

    expect(service.hasCurrencyPair('USD', 'EUR')).toBe(true);
    expect(service.toFinancialCurrency(100, 'USD', 'EUR')).toBe(50);
    expect(service.toFinancialCurrency(100, 'EUR', 'USD')).toBe(200);
  });

  it.each([1, 3])(
    'recovers without manual initialization after %i initial failures',
    async (failures) => {
      const failure = new Error('Temporary currency discovery failure');

      for (let attempt = 0; attempt < failures; attempt += 1) {
        accounts.mockRejectedValueOnce(failure);
      }

      await expect(service.initialize()).rejects.toBe(failure);

      for (let attempt = 1; attempt < failures; attempt += 1) {
        await expect(service.loadCurrencies()).rejects.toBe(failure);
      }

      expect(service.getCurrencies()).toEqual([DEFAULT_CURRENCY]);
      expect(service.toFinancialCurrency(0, 'USD', 'EUR')).toBe(0);
      expect(service.toFinancialCurrency(100, 'USD', 'USD')).toBe(100);
      expect(() => service.toFinancialCurrency(100, 'USD', 'EUR')).toThrow(
        'Exchange rates are not ready'
      );
      await expect(
        service.toFinancialCurrencyAtDate(100, 'USD', 'EUR', new Date())
      ).rejects.toMatchObject({
        status: 503,
        response: { reason: 'FX_NOT_READY' }
      });
      expect(() =>
        service.toFinancialCurrency(100, 'USD', 'EUR', {
          allowMissingRate: true
        })
      ).toThrow('Exchange rates are not ready');

      await service.loadCurrencies();

      expect(accounts).toHaveBeenCalledTimes(failures + 1);
      expect(service.toFinancialCurrency(100, 'USD', 'EUR')).toBe(50);
      expect(() => service.toFinancialCurrency(100, 'USD', 'CHF')).toThrow(
        'Required FX conversion unavailable'
      );
      expect(
        service.toFinancialCurrency(100, 'USD', 'CHF', {
          allowMissingRate: true
        })
      ).toBeUndefined();
    }
  );

  it('coalesces concurrent recovery refreshes and keeps the initial state unpublished while loading', async () => {
    const failure = new Error('Temporary FX failure');
    getQuotes.mockRejectedValueOnce(failure);
    await expect(service.initialize()).rejects.toBe(failure);

    const entered = deferred<void>();
    const pending = deferred<Quotes>();
    getQuotes.mockImplementationOnce(() => {
      entered.resolve(undefined);
      return pending.promise;
    });

    const refresh = service.loadCurrencies();
    expect(service.loadCurrencies()).toBe(refresh);
    await entered.promise;
    expect(service.getCurrencies()).toEqual([DEFAULT_CURRENCY]);
    expect(service.hasCurrencyPair('USD', 'EUR')).toBe(false);

    pending.resolve(quote(0.5));
    await refresh;
    expect(getQuotes).toHaveBeenCalledTimes(2);
    expect(service.toFinancialCurrency(100, 'USD', 'EUR')).toBe(50);
  });

  it('treats a published empty currency pair list as initialized', async () => {
    // Limit discovery to the base currency to exercise the empty-pair state.
    jest
      .spyOn(
        service as never as { prepareCurrencies(): Promise<string[]> },
        'prepareCurrencies'
      )
      .mockResolvedValue([DEFAULT_CURRENCY]);

    await service.initialize();
    await service.loadCurrencies();

    expect(service.getCurrencies()).toEqual([DEFAULT_CURRENCY]);
    expect(getQuotes).not.toHaveBeenCalled();
    expect(() => service.toFinancialCurrency(100, 'USD', 'EUR')).toThrow(
      'Required FX conversion unavailable'
    );
  });

  it('keeps the published map when a periodic refresh rejects', async () => {
    await service.initialize();
    const failure = new Error('Temporary quote failure');
    getQuotes.mockRejectedValueOnce(failure);

    await expect(service.loadCurrencies()).rejects.toBe(failure);
    expect(service.toFinancialCurrency(100, 'USD', 'EUR')).toBe(50);
  });

  it('keeps the previous complete state visible until reinitialization finishes', async () => {
    await service.initialize();
    const entered = deferred<void>();
    const pending = deferred<Quotes>();
    accounts.mockResolvedValue([{ currency: 'EUR' }, { currency: 'CHF' }]);
    getQuotes.mockImplementationOnce(() => {
      entered.resolve(undefined);
      return pending.promise;
    });

    const refresh = service.initialize();
    await entered.promise;
    expect(service.getCurrencies()).not.toContain('CHF');
    expect(service.hasCurrencyPair('USD', 'CHF')).toBe(false);
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
    expect(service.toCurrency(100, 'EUR', 'USD')).toBe(200);

    pending.resolve(quote(0.25, 2));
    await refresh;
    expect(service.getCurrencies()).toContain('CHF');
    expect(service.hasCurrencyPair('USD', 'CHF')).toBe(true);
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(25);
    expect(service.toCurrency(100, 'EUR', 'USD')).toBe(400);
    expect(service.toCurrency(100, 'USD', 'CHF')).toBe(200);
  });

  it('coalesces overlapping periodic refreshes without exposing partial results', async () => {
    await service.initialize();
    const entered = deferred<void>();
    const pending = deferred<Quotes>();
    getQuotes.mockImplementationOnce(() => {
      entered.resolve(undefined);
      return pending.promise;
    });

    const first = service.loadCurrencies();
    const second = service.loadCurrencies();
    expect(first).toBe(second);
    await entered.promise;
    expect(getQuotes).toHaveBeenCalledTimes(2);
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);

    pending.resolve(quote(0.25));
    await Promise.all([first, second]);
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(25);
    expect(service.toCurrency(100, 'EUR', 'USD')).toBe(400);
    expect(getQuotes).toHaveBeenCalledTimes(2);
  });

  it('serializes periodic refreshes and initialization without losing a new currency', async () => {
    await service.initialize();
    const oldEntered = deferred<void>();
    const oldQuotes = deferred<Quotes>();
    const newEntered = deferred<void>();
    const newQuotes = deferred<Quotes>();
    getQuotes
      .mockImplementationOnce(() => {
        oldEntered.resolve(undefined);
        return oldQuotes.promise;
      })
      .mockImplementationOnce(() => {
        newEntered.resolve(undefined);
        return newQuotes.promise;
      })
      .mockResolvedValueOnce(quote(0.125, 4));

    const oldRefresh = service.loadCurrencies();
    await oldEntered.promise;
    accounts.mockResolvedValue([{ currency: 'EUR' }, { currency: 'CHF' }]);
    const initialize = service.initialize();
    const nextRefresh = service.loadCurrencies();
    expect(getQuotes).toHaveBeenCalledTimes(2);
    expect(accounts).toHaveBeenCalledTimes(1);

    oldQuotes.resolve(quote(0.25));
    await oldRefresh;
    await newEntered.promise;
    expect(service.getCurrencies()).not.toContain('CHF');
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(25);
    expect(getQuotes).toHaveBeenCalledTimes(3);

    newQuotes.resolve(quote(0.5, 2));
    await Promise.all([initialize, nextRefresh]);
    expect(getQuotes).toHaveBeenCalledTimes(4);
    expect(getQuotes.mock.calls[3][0].items).toContainEqual({
      dataSource: DataSource.YAHOO,
      symbol: 'USDCHF'
    });
    expect(service.getCurrencies()).toContain('CHF');
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(12.5);
    expect(service.toCurrency(100, 'USD', 'CHF')).toBe(400);
  });

  it('preserves the published state on failure and allows a subsequent refresh', async () => {
    await service.initialize();
    const failure = new Error('synthetic quote failure');
    accounts.mockResolvedValue([{ currency: 'EUR' }, { currency: 'CHF' }]);
    getQuotes.mockRejectedValueOnce(failure).mockResolvedValueOnce(quote(0.25));

    const rejected = service.initialize();
    const nextRefresh = service.loadCurrencies();
    await expect(rejected).rejects.toBe(failure);
    await nextRefresh;
    expect(service.getCurrencies()).not.toContain('CHF');
    expect(service.hasCurrencyPair('USD', 'CHF')).toBe(false);
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(25);
    expect(getQuotes.mock.calls[2][0].items).not.toContainEqual({
      dataSource: DataSource.YAHOO,
      symbol: 'USDCHF'
    });

    getQuotes.mockResolvedValueOnce(quote(0.5, 2));
    await service.initialize();
    expect(service.hasCurrencyPair('USD', 'CHF')).toBe(true);
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
  });

  it('preserves the existing periodic fallback for an omitted quote', async () => {
    await service.initialize();
    getQuotes.mockResolvedValueOnce({});
    await service.loadCurrencies();
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
    expect(service.toCurrency(100, 'EUR', 'USD')).toBe(200);
  });
});

describe('Revision-scoped current FX for snapshot computation', () => {
  const scope = { userId: 'snapshot-fx', userCurrency: 'EUR', ttlMs: 60000 };
  const revision = (character: string, currencies = ['EUR', 'USD']) => [
    { currencies, hasGlobal: true, revision: character.repeat(64) }
  ];
  const quotes = (rate: number) => ({
    'YAHOO-USDEUR': { marketPrice: rate }
  });
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((complete) => {
      resolve = complete;
    });
    return { promise, resolve };
  }
  let service: ExchangeRateDataService;
  let query: jest.Mock;
  let getHistorical: jest.Mock;
  let getQuotes: jest.Mock;
  const convert = () =>
    service.withSynchronizedSnapshotRates(scope, async () =>
      service.toCurrency(100, 'USD', 'EUR')
    );

  beforeEach(() => {
    query = jest.fn().mockResolvedValue(revision('a'));
    getHistorical = jest.fn().mockResolvedValue({});
    getQuotes = jest.fn().mockResolvedValue(quotes(0.5));
    service = new ExchangeRateDataService(
      {
        getDataSourceForExchangeRates: () => DataSource.YAHOO,
        getHistorical,
        getQuotes
      } as never,
      {} as never,
      {
        $queryRaw: query,
        account: {
          findMany: jest.fn().mockResolvedValue([{ currency: 'EUR' }])
        },
        symbolProfile: { findMany: jest.fn().mockResolvedValue([]) }
      } as never,
      { getByKey: jest.fn().mockResolvedValue([]) } as never
    );
  });

  it('coalesces reads for one FX revision, then refreshes on a changed revision', async () => {
    const entered = deferred<void>();
    const pending = deferred<ReturnType<typeof quotes>>();
    getQuotes.mockImplementationOnce(() => {
      entered.resolve(undefined);
      return pending.promise;
    });
    const first = convert();
    await entered.promise;
    const second = convert();
    pending.resolve(quotes(0.5));
    await expect(Promise.all([first, second])).resolves.toEqual([50, 50]);
    expect(getQuotes).toHaveBeenCalledTimes(1);
    expect(getQuotes).toHaveBeenCalledWith(
      expect.objectContaining({
        useCache: false,
        persistResults: false
      })
    );
    expect(getHistorical).toHaveBeenCalledWith(
      expect.objectContaining({ throwOnError: true })
    );
    await expect(convert()).resolves.toBe(50);
    expect(getQuotes).toHaveBeenCalledTimes(1);
    query.mockResolvedValue(revision('b'));
    getQuotes.mockResolvedValue(quotes(0.25));
    await expect(convert()).resolves.toBe(25);
    expect(getQuotes).toHaveBeenCalledTimes(2);
  });

  it('does not replace a running calculation map with a newer capture or cron refresh', async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    await service.initialize();
    const running = service.withSynchronizedSnapshotRates(scope, async () => {
      const before = service.toCurrency(100, 'USD', 'EUR');
      entered.resolve(undefined);
      await release.promise;
      return [before, service.toCurrency(100, 'USD', 'EUR')];
    });
    await entered.promise;
    try {
      query.mockResolvedValue(revision('b'));
      getQuotes.mockResolvedValue(quotes(0.25));
      await expect(convert()).resolves.toBe(25);
      await service.loadCurrencies();
      expect(service.toCurrency(100, 'USD', 'EUR')).toBe(25);
    } finally {
      release.resolve(undefined);
    }
    await expect(running).resolves.toEqual([50, 50]);
  });

  it('discards the acquisition if its FX revision changes during loading', async () => {
    query
      .mockResolvedValueOnce(revision('a'))
      .mockResolvedValueOnce(revision('b'));
    query.mockResolvedValue(revision('b'));
    const operation = jest.fn().mockResolvedValue('not publishable');
    await expect(
      service.withSynchronizedSnapshotRates(scope, operation)
    ).resolves.toBeUndefined();
    expect(operation).not.toHaveBeenCalled();
    getQuotes.mockResolvedValue(quotes(0.25));
    await expect(convert()).resolves.toBe(25);
    expect(getQuotes).toHaveBeenCalledTimes(2);
  });

  it('rejects a database failure and does not fall back to a process-wide rate', async () => {
    await service.initialize();
    const operation = jest.fn();
    getHistorical.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(
      service.withSynchronizedSnapshotRates(scope, operation)
    ).rejects.toThrow('database unavailable');
    expect(operation).not.toHaveBeenCalled();
    expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
    getQuotes.mockResolvedValueOnce({});
    await expect(convert()).rejects.toThrow(
      'Snapshot FX rate unavailable for USDEUR'
    );
    getQuotes.mockResolvedValue(quotes(0.25));
    await expect(convert()).resolves.toBe(25);
  });

  it('expires the local capture even if its persistent revision is unchanged', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      await expect(convert()).resolves.toBe(50);
      now.mockReturnValue(61001);
      getQuotes.mockResolvedValue(quotes(0.25));
      await expect(convert()).resolves.toBe(25);
      expect(getQuotes).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('uses the fixed derived currency factor when only the persisted root close is available', async () => {
    query.mockResolvedValue(revision('a', ['GBP', 'GBp', 'USD']));
    const yesterday = getStartOfUtcDateOfYesterday().toISOString().slice(0, 10);
    getHistorical.mockResolvedValue({
      'YAHOO-USDGBP': { [yesterday]: { marketPrice: 0.8 } }
    });
    getQuotes.mockResolvedValue({});
    const amount = await service.withSynchronizedSnapshotRates(
      scope,
      async () => [
        service.toCurrency(100, 'USD', 'GBp'),
        service.toCurrency(1, 'GBP', 'GBp')
      ]
    );
    expect(amount).toEqual([8000, 100]);
  });

  it('does not fetch FX for a single-currency portfolio and retains same-currency arithmetic', async () => {
    query.mockResolvedValue(revision('a', ['EUR']));
    const amount = await service.withSynchronizedSnapshotRates(
      scope,
      async () => {
        return service.toCurrency(100, 'EUR', 'EUR');
      }
    );
    expect(amount).toBe(100);
    expect(getHistorical).not.toHaveBeenCalled();
    expect(getQuotes).not.toHaveBeenCalled();
  });

  it('transports an immutable current FX map to another instance without acquiring new quotes', async () => {
    const captured = await service.withPortfolioResponseRates(
      scope,
      async () => {
        expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
        expect(
          await service.toCurrencyAtDate(100, 'USD', 'EUR', new Date())
        ).toBe(50);
        return service.getPortfolioResponseFxCapture();
      }
    );
    expect(captured).toBeDefined();
    expect(service.getPortfolioResponseFxCapture()).toBeUndefined();
    const workerQuotes = jest.fn().mockResolvedValue(quotes(0.25));
    const worker = new ExchangeRateDataService(
      {
        getDataSourceForExchangeRates: () => DataSource.YAHOO,
        getHistorical,
        getQuotes: workerQuotes
      } as never,
      {} as never,
      { $queryRaw: query } as never,
      {} as never
    );
    await expect(
      worker.withCapturedPortfolioResponseRates(
        scope,
        JSON.parse(JSON.stringify(captured)),
        async () => {
          expect(worker.getPortfolioResponseFxCapture().id).toBe(captured.id);
          expect(
            Object.isFrozen(
              worker.getPortfolioResponseFxCapture().exchangeRates
            )
          ).toBe(true);
          expect(await worker.isPortfolioResponseFxCurrent()).toBe(true);
          return worker.toCurrency(100, 'USD', 'EUR');
        }
      )
    ).resolves.toBe(50);
    expect(workerQuotes).not.toHaveBeenCalled();
    expect(worker.getPortfolioResponseFxCapture()).toBeUndefined();
  });

  it('rejects a pre-causal capture with an otherwise unchanged revision', async () => {
    const capture = await service.withPortfolioResponseRates(scope, async () =>
      service.getPortfolioResponseFxCapture()
    );
    const old = createPortfolioResponseFxCapture({
      ...capture,
      dependencyKey: JSON.stringify(JSON.parse(capture.dependencyKey).slice(1))
    });
    const operation = jest.fn().mockResolvedValue(1);
    await expect(
      service.withCapturedPortfolioResponseRates(scope, old, operation)
    ).resolves.toBeUndefined();
    expect(operation).not.toHaveBeenCalled();
    await expect(
      service.withCapturedPortfolioResponseRates(scope, capture, operation)
    ).resolves.toBe(1);
  });

  it('uses the same warm capture without provider calls, but distinguishes a later spot quote at the same DB revision', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const capture = () =>
      service.withPortfolioResponseRates(scope, async () =>
        service.getPortfolioResponseFxCapture()
      );
    try {
      const first = await capture();
      expect(await capture()).toEqual(first);
      expect(getQuotes).toHaveBeenCalledTimes(1);
      now.mockReturnValue(61001);
      getQuotes.mockResolvedValue(quotes(0.25));
      const second = await capture();
      expect(second.dependencyKey).toBe(first.dependencyKey);
      expect(second.id).not.toBe(first.id);
      expect(second.exchangeRates.USDEUR).toBe(0.25);
      expect(getQuotes).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('refuses a transported capture after a dependency revision changes or for another owner', async () => {
    const capture = await service.withPortfolioResponseRates(scope, async () =>
      service.getPortfolioResponseFxCapture()
    );
    const operation = jest.fn().mockResolvedValue(1);
    await expect(
      service.withCapturedPortfolioResponseRates(
        { ...scope, userId: 'another-owner' },
        capture,
        operation
      )
    ).rejects.toThrow('scope mismatch');
    await expect(
      service.withCapturedPortfolioResponseRates(
        { ...scope, userCurrency: 'CHF' },
        capture,
        operation
      )
    ).rejects.toThrow('scope mismatch');
    query.mockResolvedValue(revision('b'));
    await expect(
      service.withCapturedPortfolioResponseRates(scope, capture, operation)
    ).resolves.toBeUndefined();
    expect(operation).not.toHaveBeenCalled();
    expect(getQuotes).toHaveBeenCalledTimes(1);
  });

  it('reuses nested request contexts and refuses nested recalculation in another scope', async () => {
    await service.withPortfolioResponseRates(scope, async () => {
      const capture = service.getPortfolioResponseFxCapture();
      await service.withPortfolioResponseRates(scope, async () => {
        expect(service.getPortfolioResponseFxCapture()).toBe(capture);
        expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
      });
      await service.withSynchronizedSnapshotRates(scope, async () => {
        expect(service.getPortfolioResponseFxCapture()).toBe(capture);
        expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
      });
      await expect(
        service.withPortfolioResponseRates(
          { ...scope, userId: 'other' },
          async () => 1
        )
      ).rejects.toThrow('scope mismatch');
      await expect(
        service.withSynchronizedSnapshotRates(
          { ...scope, userCurrency: 'GBP' },
          async () => 1
        )
      ).rejects.toThrow('scope mismatch');
      expect(getQuotes).toHaveBeenCalledTimes(1);
    });
    expect(service.getPortfolioResponseFxCapture()).toBeUndefined();
  });

  it('isolates overlapping guarded requests and detects a changed FX revision in the older request', async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const first = service.withPortfolioResponseRates(scope, async () => {
      const capture = service.getPortfolioResponseFxCapture();
      entered.resolve(undefined);
      await release.promise;
      expect(service.getPortfolioResponseFxCapture()).toBe(capture);
      return [
        service.toCurrency(100, 'USD', 'EUR'),
        await service.isPortfolioResponseFxCurrent()
      ];
    });
    await entered.promise;
    try {
      query.mockResolvedValue(revision('b'));
      getQuotes.mockResolvedValue(quotes(0.25));
      await expect(
        service.withPortfolioResponseRates(
          { ...scope, userId: 'other' },
          async () => [
            service.getPortfolioResponseFxCapture().userId,
            service.toCurrency(100, 'USD', 'EUR'),
            await service.isPortfolioResponseFxCurrent()
          ]
        )
      ).resolves.toEqual(['other', 25, true]);
    } finally {
      release.resolve(undefined);
    }
    await expect(first).resolves.toEqual([50, false]);
  });

  it('marks a response unusable if a missing current conversion is caught by a caller', async () => {
    await service.withPortfolioResponseRates(scope, async () => {
      expect(() => service.toCurrency(100, 'USD', 'CHF')).toThrow(
        'Snapshot FX rate unavailable'
      );
      expect(await service.isPortfolioResponseFxCurrent()).toBe(false);
    });
    await service.withPortfolioResponseRates(scope, async () => {
      expect(service.toCurrency(100, 'USD', 'EUR')).toBe(50);
      expect(await service.isPortfolioResponseFxCurrent()).toBe(true);
    });
  });

  it('rejects invalid captures and retains an order-independent content identity', () => {
    const input = {
      dependencyKey: 'fixture',
      userId: scope.userId,
      userCurrency: scope.userCurrency,
      derivedCurrencyFactors: {},
      exchangeRates: { USDEUR: 0.5, EURUSD: 2 }
    };
    const first = createPortfolioResponseFxCapture(input);
    const second = createPortfolioResponseFxCapture({
      ...input,
      exchangeRates: { EURUSD: 2, USDEUR: 0.5 }
    });
    expect(first.id).toBe(second.id);
    expect(
      validatePortfolioResponseFxCapture(JSON.parse(JSON.stringify(first)))
    ).toEqual(first);
    expect(() =>
      validatePortfolioResponseFxCapture({
        ...first,
        exchangeRates: { ...first.exchangeRates, USDEUR: 0.25 }
      })
    ).toThrow('capture identity');
    for (const rate of [0, -1, NaN, Infinity, null, '0.5']) {
      expect(() =>
        createPortfolioResponseFxCapture({
          ...input,
          exchangeRates: { USDEUR: rate } as never
        })
      ).toThrow('Invalid portfolio response FX rate');
    }
    expect(
      createPortfolioResponseFxCapture({ ...input, userId: 'other' }).id
    ).not.toBe(first.id);
  });
});

describe('ExchangeRateDataService', () => {
  let dataProviderService: DataProviderService;
  let marketDataService: MarketDataService;
  let service: ExchangeRateDataService;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    dataProviderService = new DataProviderService(
      new ConfigurationService(),
      [],
      {} as MarketDataService,
      {} as PrismaService,
      {} as PropertyService,
      {} as RedisCacheService
    );
    marketDataService = new MarketDataService({} as PrismaService);

    jest
      .spyOn(dataProviderService, 'getDataSourceForExchangeRates')
      .mockReturnValue(DataSource.YAHOO);
    jest.spyOn(marketDataService, 'get').mockResolvedValue(null);
    jest.spyOn(marketDataService, 'getRange').mockResolvedValue([]);

    service = new ExchangeRateDataService(
      dataProviderService,
      marketDataService,
      {} as PrismaService,
      {} as PropertyService
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('getExchangeRatesByCurrency', () => {
    it('returns an empty object without backfilling 1 when no exchange rates exist for a currency pair', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(parseRequiredDate('2025-06-10').getTime());

      const result = await service.getExchangeRatesByCurrency({
        currencies: ['USD'],
        endDate: parseRequiredDate('2025-06-10'),
        startDate: parseRequiredDate('2025-06-08'),
        targetCurrency: 'IDR'
      });

      expect(result).toEqual({ USDIDR: {} });
    });

    it('backfills missing dates using an available rate when at least one date has a rate', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(parseRequiredDate('2025-06-10').getTime());

      jest.spyOn(marketDataService, 'getRange').mockResolvedValueOnce([
        {
          createdAt: parseRequiredDate('2025-06-09'),
          dataSource: DataSource.YAHOO,
          date: parseRequiredDate('2025-06-09'),
          id: '1',
          isCarriedForward: false,
          marketPrice: 16200,
          state: 'CLOSE',
          symbol: 'USDIDR'
        }
      ]);

      const result = await service.getExchangeRatesByCurrency({
        currencies: ['USD'],
        endDate: parseRequiredDate('2025-06-10'),
        startDate: parseRequiredDate('2025-06-08'),
        targetCurrency: 'IDR'
      });

      expect(result).toEqual({
        USDIDR: {
          '2025-06-08': 16200,
          '2025-06-09': 16200,
          '2025-06-10': 16200
        }
      });
    });
  });

  describe('toCurrency', () => {
    it('returns undefined when no exchange rate is available', () => {
      const result = service.toCurrency(100, 'USD', 'IDR');

      expect(result).toBeUndefined();
    });

    it('returns 0 when the value is 0', () => {
      const result = service.toCurrency(0, 'USD', 'IDR');

      expect(result).toBe(0);
    });

    it('returns the original value when currencies match', () => {
      const result = service.toCurrency(100, 'USD', 'USD');

      expect(result).toBe(100);
    });
  });

  describe('toCurrencyAtDate', () => {
    it('returns undefined for today when no exchange rate is available', async () => {
      const result = await service.toCurrencyAtDate(
        100,
        'USD',
        'IDR',
        new Date()
      );

      expect(result).toBeUndefined();
    });
  });
});

describe('NG required financial FX conversions', () => {
  let service: ExchangeRateDataService;
  let get: jest.Mock;
  let findMany: jest.Mock;

  const date = new Date('2024-01-15T00:00:00.000Z');

  beforeEach(() => {
    get = jest.fn().mockResolvedValue(null);
    findMany = jest.fn().mockResolvedValue([]);

    service = new ExchangeRateDataService(
      {
        getDataSourceForExchangeRates: () => DataSource.YAHOO
      } as never,
      { get } as never,
      {
        marketData: {
          findMany: (args: { orderBy?: { date?: string } }) =>
            args.orderBy?.date === 'desc' ? Promise.resolve([]) : findMany(args)
        }
      } as never,
      {} as never,
      {
        get: (key: string) => key === 'GHOSTFOLIO_NG'
      } as never
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('preserves same-currency amounts', () => {
    expect(service.toFinancialCurrency(100, 'EUR', 'EUR')).toBe(100);
  });

  it('does not require FX for a zero amount', async () => {
    expect(service.toFinancialCurrency(0, 'CHF', 'GBP')).toBe(0);

    await expect(
      service.toFinancialCurrencyAtDate(0, 'CHF', 'GBP', date)
    ).resolves.toBe(0);

    expect(get).not.toHaveBeenCalled();
  });

  it('reports the current FX load as temporarily unavailable before publication', () => {
    expect(() => service.toFinancialCurrency(100, 'CHF', 'GBP')).toThrow(
      'Exchange rates are not ready'
    );
  });

  it('rejects a missing historical FX rate', async () => {
    await expect(
      service.toFinancialCurrencyAtDate(100, 'CHF', 'GBP', date)
    ).rejects.toThrow('Required FX conversion unavailable');
  });

  it.each([NaN, Infinity, -Infinity])(
    'rejects a non-finite monetary amount (%s)',
    async (value) => {
      expect(() => service.toFinancialCurrency(value, 'EUR', 'EUR')).toThrow(
        'Required FX conversion unavailable'
      );

      await expect(
        service.toFinancialCurrencyAtDate(value, 'EUR', 'EUR', date)
      ).rejects.toThrow('Required FX conversion unavailable');
    }
  );

  it('preserves a valid historical conversion', async () => {
    findMany.mockResolvedValue([{ date, marketPrice: 0.9 }]);

    await expect(
      service.toFinancialCurrencyAtDate(100, 'EUR', 'USD', date)
    ).resolves.toBe(90);
  });

  it.each([0, -1, NaN, Infinity])(
    'rejects an invalid historical rate (%s)',
    async (rate) => {
      findMany.mockResolvedValue([{ date, marketPrice: rate }]);

      await expect(
        service.toFinancialCurrencyAtDate(100, 'CHF', 'GBP', date)
      ).rejects.toThrow('Required FX conversion unavailable');
    }
  );

  it('rejects two negative triangulation components', async () => {
    findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ date, marketPrice: -0.8 }])
      .mockResolvedValueOnce([{ date, marketPrice: -1.25 }]);

    await expect(
      service.toFinancialCurrencyAtDate(100, 'CHF', 'GBP', date)
    ).rejects.toThrow('Required FX conversion unavailable');
  });

  it('returns undefined when a standard-mode synchronous conversion has no rate', () => {
    const standard = new ExchangeRateDataService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { get: () => false } as never
    );

    expect(standard.toFinancialCurrency(100, 'CHF', 'GBP')).toBeUndefined();
  });
});
