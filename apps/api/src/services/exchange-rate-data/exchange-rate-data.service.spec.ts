import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';

import { DataSource, Prisma } from '@prisma/client';

import { ExchangeRateDataService } from './exchange-rate-data.service';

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
        .spyOn(service, 'toCurrency')
        .mockReturnValue(90);

      try {
        expect(
          await service.toCurrencyAtDate(
            100,
            'EUR',
            'USD',
            new Date('2026-12-16T00:00:00.000Z')
          )
        ).toBe(90);

        expect(currentConversion).toHaveBeenCalledWith(100, 'EUR', 'USD');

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
