import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT } from '@ghostfolio/common/config';

import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  HistoricalMarketData,
  MarketDataService,
  SplitWriteBasis
} from './market-data.service';

describe('MarketDataService historical bulk upsert', () => {
  let marketDataService: MarketDataService;
  let statements: Prisma.Sql[];

  const executeRaw = jest.fn(
    (strings: TemplateStringsArray, ...values: Prisma.Sql[]) => {
      statements.push(Prisma.sql(strings, ...values));

      return Promise.resolve(1);
    }
  );

  const transaction = jest.fn(
    async (
      callback: (client: { $executeRaw: typeof executeRaw }) => Promise<void>
    ) => {
      await callback({ $executeRaw: executeRaw });
    }
  );

  function createData(count: number): HistoricalMarketData[] {
    return Array.from({ length: count }, (_, index) => ({
      dataSource: 'YAHOO',
      date: new Date(Date.UTC(2010, 0, index + 1)),
      isCarriedForward: index % 2 === 0,
      marketPrice: 1.123456789 + index,
      state: 'CLOSE',
      symbol: 'GF_TEST'
    }));
  }

  beforeEach(() => {
    jest.clearAllMocks();

    statements = [];

    marketDataService = new MarketDataService({
      $transaction: transaction
    } as unknown as PrismaService);
  });

  it('does not open a transaction for an empty input', async () => {
    await marketDataService.upsertHistoricalData({ data: [] });

    expect(transaction).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it.each([
    [1, 1],
    [199, 1],
    [200, 1],
    [201, 2],
    [400, 2],
    [401, 3],
    [3652, 19]
  ])(
    'persists %i observations in %i statements',
    async (count, expectedStatements) => {
      const data = createData(count);

      await marketDataService.upsertHistoricalData({ data });

      expect(transaction).toHaveBeenCalledTimes(1);

      expect(executeRaw).toHaveBeenCalledTimes(expectedStatements);

      expect(statements).toHaveLength(expectedStatements);

      const values = statements.flatMap((statement) => statement.values);

      expect(values).toHaveLength(count * 7);

      for (const statement of statements) {
        expect(statement.values.length).toBeLessThanOrEqual(200 * 7);

        expect(statement.values.length % 7).toBe(0);
      }

      for (let index = 0; index < count; index++) {
        const observation = data[index];
        const offset = index * 7;

        expect(values[offset + 1]).toBe(observation.dataSource);

        expect(values[offset + 2]).toBe(observation.symbol);
        expect(values[offset + 3]).toEqual(observation.date);
        expect(values[offset + 4]).toBe(observation.marketPrice);
        expect(values[offset + 5]).toBe(observation.isCarriedForward);
        expect(values[offset + 6]).toBe(observation.state);
      }

      const identifiers = values.filter((_, index) => index % 7 === 0);

      expect(new Set(identifiers).size).toBe(count);

      for (const identifier of identifiers) {
        expect(typeof identifier).toBe('string');

        expect(String(identifier)).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        );
      }
    }
  );

  it('rejects duplicate keys within a batch', async () => {
    const data = createData(2);

    data[1] = {
      ...data[0],
      marketPrice: 999
    };

    await expect(
      marketDataService.upsertHistoricalData({ data })
    ).rejects.toThrow('Duplicate historical market data observation');

    expect(transaction).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it('rejects duplicate keys across batches', async () => {
    const data = createData(201);

    data[200] = {
      ...data[0],
      marketPrice: 999
    };

    await expect(
      marketDataService.upsertHistoricalData({ data })
    ).rejects.toThrow('Duplicate historical market data observation');

    expect(transaction).not.toHaveBeenCalled();
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it('accepts distinct symbols and data sources on the same date', async () => {
    const [observation] = createData(1);

    await marketDataService.upsertHistoricalData({
      data: [
        observation,
        { ...observation, symbol: 'GF_OTHER' },
        { ...observation, dataSource: 'MANUAL' }
      ]
    });

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(statements[0].values).toHaveLength(21);
  });

  it('binds symbols as parameters and updates only mutable fields', async () => {
    const [observation] = createData(1);

    const symbol = "GF_'quoted';--";

    await marketDataService.upsertHistoricalData({
      data: [{ ...observation, symbol }]
    });

    const statement = statements[0];

    expect(statement.values).toContain(symbol);
    expect(statement.text).not.toContain(symbol);

    expect(statement.text).toContain(
      'ON CONFLICT ("dataSource", "symbol", "date")'
    );

    const updateClause = statement.text.split('DO UPDATE SET')[1];

    expect(updateClause).toBeDefined();

    expect(updateClause.replace(/\s+/g, ' ').trim()).toBe(
      '"marketPrice" = EXCLUDED."marketPrice", ' +
        '"isCarriedForward" = EXCLUDED."isCarriedForward", ' +
        '"state" = EXCLUDED."state"'
    );
  });

  it('propagates a failed batch and does not execute subsequent batches', async () => {
    const error = new Error('Second batch failed');

    executeRaw.mockImplementationOnce(() => Promise.resolve(1));
    executeRaw.mockRejectedValueOnce(error);

    await expect(
      marketDataService.upsertHistoricalData({
        data: createData(401)
      })
    ).rejects.toBe(error);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });

  describe('NG historical write coordination', () => {
    const basis: SplitWriteBasis = {
      dataSource: 'YAHOO',
      symbol: 'GF_TEST',
      profileId: 'profile-a',
      generation: 'split-a',
      seriesGeneration: 'series-a',
      pending: false
    };

    function coordinated(current: SplitWriteBasis[], enabled = true) {
      const queryRaw = jest.fn().mockResolvedValue([{ locked: true }]);
      const client = {
        $queryRaw: queryRaw,
        $executeRaw: executeRaw
      };
      const coordinatedTransaction = jest.fn(
        async (write: (tx: typeof client) => Promise<void>) => {
          await write(client);
        }
      );
      const service = new MarketDataService({
        $transaction: coordinatedTransaction
      } as unknown as PrismaService);

      jest
        .spyOn(service, 'isSplitCoordinationEnabled', 'get')
        .mockReturnValue(enabled);

      const capture = jest
        .spyOn(service, 'captureSplitWriteFence')
        .mockResolvedValue(current);

      return { service, client, coordinatedTransaction, queryRaw, capture };
    }

    it('does not open a transaction for an empty coordinated input', async () => {
      const { service, coordinatedTransaction, capture } = coordinated([basis]);

      await service.upsertHistoricalData({ data: [] });

      expect(coordinatedTransaction).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
    });

    it('requires the original acquisition fence without recapturing it', async () => {
      const { service, coordinatedTransaction, capture } = coordinated([basis]);

      await expect(
        service.upsertHistoricalData({ data: createData(201) })
      ).rejects.toBeInstanceOf(ConflictException);

      expect(coordinatedTransaction).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
      expect(executeRaw).not.toHaveBeenCalled();
    });

    it('locks and validates the original basis before executing all batches', async () => {
      const { service, client, coordinatedTransaction, queryRaw, capture } =
        coordinated([basis]);

      await service.upsertHistoricalData({
        data: createData(401),
        writeFence: [basis]
      });

      expect(coordinatedTransaction).toHaveBeenCalledTimes(1);
      expect(coordinatedTransaction).toHaveBeenCalledWith(
        expect.any(Function),
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          timeout: DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_TIMEOUT
        }
      );
      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledWith(
        [{ dataSource: basis.dataSource, symbol: basis.symbol }],
        client
      );
      expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        capture.mock.invocationCallOrder[0]
      );
      expect(capture.mock.invocationCallOrder[0]).toBeLessThan(
        executeRaw.mock.invocationCallOrder[0]
      );
      expect(executeRaw).toHaveBeenCalledTimes(3);
    });

    it.each([
      { profileId: null },
      { profileId: 'replacement' },
      { generation: 'new-split' },
      { seriesGeneration: 'new-series' },
      { pending: true }
    ])(
      'rejects a superseded basis %p without executing SQL',
      async (changed) => {
        const { service } = coordinated([{ ...basis, ...changed }]);

        await expect(
          service.upsertHistoricalData({
            data: createData(201),
            writeFence: [basis]
          })
        ).rejects.toBeInstanceOf(ConflictException);

        expect(executeRaw).not.toHaveBeenCalled();
      }
    );

    it('rejects an originally pending basis even after it becomes ready', async () => {
      const { service } = coordinated([basis]);

      await expect(
        service.upsertHistoricalData({
          data: createData(1),
          writeFence: [{ ...basis, pending: true }]
        })
      ).rejects.toBeInstanceOf(ConflictException);

      expect(executeRaw).not.toHaveBeenCalled();
    });

    it('honors an explicit fence even when coordination is disabled', async () => {
      const { service, queryRaw } = coordinated([basis], false);

      await service.upsertHistoricalData({
        data: createData(1),
        writeFence: [basis]
      });

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(executeRaw).toHaveBeenCalledTimes(1);
    });

    it('locks the root dependency of a derived currency', async () => {
      const derived = { ...basis, symbol: 'USDGBp' };
      const root = { ...basis, symbol: 'USDGBP' };
      const { service, capture, client } = coordinated([derived, root]);

      await service.upsertHistoricalData({
        data: createData(201).map((row) => ({
          ...row,
          symbol: derived.symbol
        })),
        writeFence: [derived, root],
        includeDerivedDependencies: true
      });

      expect(capture).toHaveBeenCalledWith(
        [
          { dataSource: 'YAHOO', symbol: derived.symbol },
          { dataSource: 'YAHOO', symbol: root.symbol }
        ],
        client
      );
      expect(executeRaw).toHaveBeenCalledTimes(2);
    });

    it.each(['missing', 'superseded'])(
      'rejects a derived currency with a %s root basis',
      async (kind) => {
        const derived = { ...basis, symbol: 'USDGBp' };
        const root = { ...basis, symbol: 'USDGBP' };

        const current = [
          derived,
          {
            ...root,
            seriesGeneration:
              kind === 'superseded' ? 'rotated' : root.seriesGeneration
          }
        ];

        const { service } = coordinated(current);

        await expect(
          service.upsertHistoricalData({
            data: createData(201).map((row) => ({
              ...row,
              symbol: derived.symbol
            })),
            writeFence: kind === 'missing' ? [derived] : [derived, root],
            includeDerivedDependencies: true
          })
        ).rejects.toBeInstanceOf(ConflictException);

        expect(executeRaw).not.toHaveBeenCalled();
      }
    );

    it('propagates a failed coordinated batch without executing later batches', async () => {
      const { service, coordinatedTransaction } = coordinated([basis]);
      const failure = new Error('Second coordinated batch failed');

      executeRaw.mockResolvedValueOnce(1);
      executeRaw.mockRejectedValueOnce(failure);

      await expect(
        service.upsertHistoricalData({
          data: createData(401),
          writeFence: [basis]
        })
      ).rejects.toBe(failure);

      expect(coordinatedTransaction).toHaveBeenCalledTimes(1);
      expect(executeRaw).toHaveBeenCalledTimes(2);
    });
  });
});
