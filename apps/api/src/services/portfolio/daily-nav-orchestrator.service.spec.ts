import { DailyCashClassificationReader } from '@ghostfolio/api/app/account-balance/daily-cash-classification-reader.service';
import { DailyCashPersistedReader } from '@ghostfolio/api/app/account-balance/daily-cash-persisted-reader.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import { DataSource, Prisma } from '@prisma/client';

import { DailyNavOrchestratorService } from './daily-nav-orchestrator.service';

describe('DailyNavOrchestratorService', () => {
  let service: DailyNavOrchestratorService;
  let transaction: Record<string, unknown>;

  let getActivities: jest.Mock;
  let readClassification: jest.Mock;
  let readCash: jest.Mock;
  let getRange: jest.Mock;
  let getDataSource: jest.Mock;
  let prismaTransaction: jest.Mock;

  const startDate = '2026-10-02';
  const endDate = '2026-10-03';

  const classificationInput = {
    userId: 'user-id',
    startDate: '2026-10-01',
    endDate,
    accounts: [],
    orders: [],
    events: []
  };

  beforeEach(() => {
    transaction = {};

    getActivities = jest.fn().mockResolvedValue({
      activities: [],
      count: 0
    });

    readClassification = jest.fn().mockResolvedValue(classificationInput);

    readCash = jest.fn().mockResolvedValue({
      userId: 'user-id',
      startDate: '2026-10-01',
      endDate,
      accounts: [
        {
          accountId: 'cash-gbp',
          currency: 'GBP',
          source: 'managed',
          included: true,
          revision: 0,
          balances: []
        }
      ]
    });

    getRange = jest.fn().mockResolvedValue([]);
    getDataSource = jest.fn().mockReturnValue(DataSource.YAHOO);

    prismaTransaction = jest.fn(
      async (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        callback(transaction as Prisma.TransactionClient)
    );

    service = new DailyNavOrchestratorService(
      {
        getActivitiesForSecuritiesPortfolioCalculator: getActivities
      } as unknown as ActivitiesService,
      {
        read: readClassification
      } as unknown as DailyCashClassificationReader,
      {
        getDataSourceForExchangeRates: getDataSource
      } as unknown as DataProviderService,
      {
        getRange
      } as unknown as MarketDataService,
      {
        read: readCash
      } as unknown as DailyCashPersistedReader,
      {
        $transaction: prismaTransaction
      } as unknown as PrismaService
    );
  });

  describe('calculateFinancialPerformance', () => {
    const request = {
      userId: 'user-id',
      startDate,
      endDate,
      baseCurrency: 'EUR'
    };

    function configureCash({
      openingDate = '2026-10-01',
      openingBalance = '1000',
      closingBalance = '1000'
    } = {}) {
      readClassification.mockResolvedValue({
        ...classificationInput,
        accounts: [
          {
            id: 'managed-account',
            userId: 'user-id',
            currency: 'EUR',
            excluded: false,
            cashState: {
              currency: 'EUR',
              openingDate,
              openingBalance,
              revision: 1,
              includeCashInPortfolio: true
            }
          }
        ]
      });

      readCash.mockResolvedValue({
        userId: 'user-id',
        startDate: '2026-10-01',
        endDate,
        accounts: [
          {
            accountId: 'managed-account',
            currency: 'EUR',
            source: 'managed',
            included: true,
            revision: 1,
            balances: [
              {
                date: '2026-10-01',
                status: 'available',
                balance: openingDate <= '2026-10-01' ? openingBalance : '0'
              },
              {
                date: startDate,
                status: 'available',
                balance: openingBalance
              },
              {
                date: endDate,
                status: 'available',
                balance: closingBalance
              }
            ]
          }
        ]
      });
    }

    function configureEvent(
      economicClassification: 'EXTERNAL_CAPITAL' | null,
      type: 'MOVEMENT' | 'CHECKPOINT' = 'MOVEMENT'
    ) {
      const current = readClassification.getMockImplementation();

      readClassification.mockImplementation(async () => ({
        ...(await current()),
        events: [
          {
            id: 'cash-event',
            userId: 'user-id',
            accountId: 'managed-account',
            date: endDate,
            sequence: 1,
            type,
            value: type === 'CHECKPOINT' ? '1500' : '500',
            fee: '0',
            economicClassification,
            orderId: null,
            transferId: null,
            transferCounterpartyAccountId: null,
            transferCounterpartyMode: null,
            transferCounterpartyAmount: null,
            transferCounterpartyCurrency: null
          }
        ]
      }));
    }

    it('preserves native currency observations', async () => {
      configureCash();

      const result = await service.calculateFinancialPerformance({
        ...request,
        includeCurrencyData: true
      });

      expect(result.currencyData).toEqual({
        certification: [
          { date: startDate, status: 'VERIFIED' },
          { date: endDate, status: 'VERIFIED' }
        ],
        referenceDate: '2026-10-01',
        referenceRates: { EUR: '1' },
        days: [
          {
            date: '2026-10-01',
            securities: [],
            cash: [{ currency: 'EUR', amount: '1000' }],
            externalFlows: null
          },
          {
            date: startDate,
            securities: [],
            cash: [{ currency: 'EUR', amount: '1000' }],
            externalFlows: [],
            fxAdjustment: '0'
          },
          {
            date: endDate,
            securities: [],
            cash: [{ currency: 'EUR', amount: '1000' }],
            externalFlows: [],
            fxAdjustment: '0'
          }
        ]
      });

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
      expect(readCash).toHaveBeenCalledTimes(1);
      expect(readClassification).toHaveBeenCalledTimes(1);
      expect(getActivities).toHaveBeenCalledTimes(1);
    });

    it('does not expose currency data by default', async () => {
      configureCash();

      const result = await service.calculateFinancialPerformance(request);

      expect(result).not.toHaveProperty('currencyData');
    });

    it('preserves the original financial result when currency data is requested', async () => {
      configureCash();

      const original = await service.calculateFinancialPerformance(request);

      const extended = await service.calculateFinancialPerformance({
        ...request,
        includeCurrencyData: true
      });

      const { currencyData, ...financial } = extended;

      expect(currencyData).toBeDefined();
      expect(financial).toEqual(original);
    });

    it('preserves unclassified native flows as unavailable', async () => {
      configureCash();
      configureEvent(null);

      const result = await service.calculateFinancialPerformance({
        ...request,
        includeCurrencyData: true
      });

      const unavailable = result.externalFlows.filter(
        ({ externalNetFlows }) => externalNetFlows === null
      );

      expect(unavailable.length).toBeGreaterThan(0);

      for (const { date } of unavailable) {
        expect(
          result.currencyData?.days.find((day) => day.date === date)
            ?.externalFlows
        ).toBeNull();
      }
    });

    it('keeps unresolved reconciliation unavailable in native currencies', async () => {
      configureCash();
      configureEvent(null, 'CHECKPOINT');

      const result = await service.calculateFinancialPerformance({
        ...request,
        includeCurrencyData: true
      });

      const unavailable = result.externalFlows.filter(
        ({ externalNetFlows }) => externalNetFlows === null
      );

      expect(unavailable.length).toBeGreaterThan(0);

      for (const { date } of unavailable) {
        expect(
          result.currencyData?.days.find((day) => day.date === date)
            ?.externalFlows
        ).toBeNull();
      }
    });

    it('does not expose a nonzero opening as a verified external flow', async () => {
      configureCash({
        openingDate: startDate,
        openingBalance: '1000'
      });

      const result = await service.calculateFinancialPerformance({
        ...request,
        includeCurrencyData: true
      });

      expect(
        result.currencyData?.days.find(({ date }) => date === startDate)
          ?.externalFlows
      ).toBeNull();
    });

    it('exposes the opening NAV and verified zero flows', async () => {
      configureCash();

      const result = await service.calculateFinancialPerformance(request);

      expect(result.baselineNav).toEqual({
        date: '2026-10-01',
        status: 'available',
        nav: '1000'
      });

      expect(result.externalFlows).toEqual([
        { date: startDate, externalNetFlows: '0' },
        { date: endDate, externalNetFlows: '0' }
      ]);

      expect(result.accounts).toEqual([
        {
          accountId: 'managed-account',
          source: 'managed',
          included: true
        }
      ]);

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
    });

    it('exposes a verified external contribution', async () => {
      configureCash({ closingBalance: '1500' });
      configureEvent('EXTERNAL_CAPITAL');

      const result = await service.calculateFinancialPerformance(request);

      expect(result.externalFlows).toEqual([
        { date: startDate, externalNetFlows: '0' },
        { date: endDate, externalNetFlows: '500' }
      ]);

      expect(result.performance.days[1].pnl).toEqual({
        status: 'available',
        dailyPnl: '0'
      });
    });

    it('rejects unclassified manual capital movements', async () => {
      configureCash({ closingBalance: '1500' });
      configureEvent(null);

      const result = await service.calculateFinancialPerformance(request);

      expect(result.externalFlows[1]).toEqual({
        date: endDate,
        externalNetFlows: null
      });
    });

    it('rejects unresolved reconciliation flows', async () => {
      configureCash({ closingBalance: '1500' });
      configureEvent(null, 'CHECKPOINT');

      const result = await service.calculateFinancialPerformance(request);

      expect(result.externalFlows[1]).toEqual({
        date: endDate,
        externalNetFlows: null
      });
    });

    it('does not certify a nonzero opening inside the interval', async () => {
      configureCash({ openingDate: startDate });

      const result = await service.calculateFinancialPerformance(request);

      expect(result.externalFlows[0]).toEqual({
        date: startDate,
        externalNetFlows: null
      });
    });

    it('allows a zero opening inside the interval', async () => {
      configureCash({
        openingDate: startDate,
        openingBalance: '0',
        closingBalance: '0'
      });

      const result = await service.calculateFinancialPerformance(request);

      expect(result.externalFlows).toEqual([
        { date: startDate, externalNetFlows: '0' },
        { date: endDate, externalNetFlows: '0' }
      ]);
    });

    it('preserves the existing public performance contract', async () => {
      configureCash();

      const result = await service.calculateDailyPerformance(request);

      expect(Object.keys(result).sort()).toEqual([
        'baseCurrency',
        'days',
        'endDate',
        'maxAgeDays',
        'startDate',
        'userId'
      ]);

      expect(result.days).toHaveLength(2);

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('account scoped financial acquisition', () => {
    const request = {
      userId: 'user-id',
      startDate,
      endDate,
      baseCurrency: 'EUR'
    };

    function account(id: string) {
      return {
        id,
        userId: 'user-id',
        currency: 'EUR',
        excluded: false,
        cashState: {
          currency: 'EUR',
          openingDate: '2026-10-01',
          openingBalance: '1000',
          revision: 1,
          includeCashInPortfolio: true
        }
      };
    }

    it.each(
      [['account-one'], ['account-one', 'account-two']].map((ids) => ({ ids }))
    )('propagates the selected accounts to every reader', async ({ ids }) => {
      readClassification.mockResolvedValue({
        ...classificationInput,
        accountIds: ids,
        accounts: [account('account-one'), account('account-two')]
      });

      await service.acquireSnapshot({
        ...request,
        accountIds: ids
      });

      expect(getActivities).toHaveBeenCalledWith({
        userId: 'user-id',
        userCurrency: 'EUR',
        filters: ids.map((id) => ({
          type: 'ACCOUNT',
          id
        })),
        transaction
      });

      expect(readClassification).toHaveBeenCalledWith({
        userId: 'user-id',
        startDate: '2026-10-01',
        endDate,
        accountIds: ids,
        transaction
      });

      expect(readCash).toHaveBeenCalledWith({
        userId: 'user-id',
        startDate: '2026-10-01',
        endDate,
        baseCurrency: 'EUR',
        accountIds: ids,
        transaction
      });

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
    });

    it.each(
      [[], [''], ['   '], ['account-one', 'account-one']].map((ids) => ({
        ids
      }))
    )('rejects invalid account scopes before acquisition', async ({ ids }) => {
      await expect(
        service.acquireSnapshot({
          ...request,
          accountIds: ids
        })
      ).rejects.toThrow('Invalid account scope');

      expect(prismaTransaction).not.toHaveBeenCalled();
    });

    it('rejects accounts outside the user inventory', async () => {
      readClassification.mockResolvedValue({
        ...classificationInput,
        accounts: [account('account-one')]
      });

      await expect(
        service.acquireSnapshot({
          ...request,
          accountIds: ['unknown-account']
        })
      ).rejects.toThrow('Unknown scoped account');
    });
  });

  describe('acquireSnapshot', () => {
    it('acquires all inputs using one RepeatableRead transaction', async () => {
      const result = await service.acquireSnapshot({
        userId: 'user-id',
        startDate,
        endDate,
        baseCurrency: 'EUR'
      });

      expect(prismaTransaction).toHaveBeenCalledTimes(1);

      expect(prismaTransaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 5000,
        timeout: 15000
      });

      expect(getActivities).toHaveBeenCalledWith({
        userId: 'user-id',
        userCurrency: 'EUR',
        transaction
      });

      expect(readClassification).toHaveBeenCalledWith({
        userId: 'user-id',
        startDate: '2026-10-01',
        endDate,
        transaction
      });

      expect(readCash).toHaveBeenCalledWith({
        userId: 'user-id',
        startDate: '2026-10-01',
        endDate,
        baseCurrency: 'EUR',
        transaction
      });

      expect(getRange).toHaveBeenCalledTimes(1);

      const marketQuery = getRange.mock.calls[0][0];

      expect(marketQuery.transaction).toBe(transaction);

      expect(marketQuery.assetProfileIdentifiers).toEqual(
        expect.arrayContaining([
          { dataSource: DataSource.YAHOO, symbol: 'EURGBP' },
          { dataSource: DataSource.YAHOO, symbol: 'EURUSD' },
          { dataSource: DataSource.YAHOO, symbol: 'GBPEUR' },
          { dataSource: DataSource.YAHOO, symbol: 'GBPUSD' },
          { dataSource: DataSource.YAHOO, symbol: 'USDEUR' },
          { dataSource: DataSource.YAHOO, symbol: 'USDGBP' }
        ])
      );

      expect(marketQuery.dateQuery).toEqual({
        gte: new Date('2026-09-24T00:00:00.000Z'),
        lt: new Date('2026-10-04T00:00:00.000Z')
      });

      expect(result).toMatchObject({
        userId: 'user-id',
        startDate,
        endDate,
        baselineDate: '2026-10-01',
        baseCurrency: 'EUR',
        maxAgeDays: 7,
        cash: {
          accounts: [{ currency: 'GBP' }]
        },
        marketData: []
      });

      expect(result.classifications).toHaveLength(2);
    });

    it('includes currencies from cash states, orders and transfer counterparties', async () => {
      readClassification.mockResolvedValue({
        ...classificationInput,
        accounts: [
          {
            id: 'classification-account',
            userId: 'user-id',
            currency: null,
            excluded: false,
            cashState: {
              currency: 'JPY',
              openingDate: '2026-10-01',
              openingBalance: '100',
              revision: 1,
              includeCashInPortfolio: true
            }
          }
        ],
        orders: [
          {
            id: 'order-id',
            userId: 'user-id',
            accountId: 'classification-account',
            accountUserId: 'user-id',
            date: startDate,
            currency: 'CHF',
            symbolCurrency: 'USD',
            type: 'BUY',
            quantity: '1',
            unitPrice: '100',
            fee: '0',
            tax: '0',
            cashEventId: 'event-id'
          }
        ],
        events: [
          {
            id: 'event-id',
            userId: 'user-id',
            accountId: 'classification-account',
            date: startDate,
            sequence: 1,
            type: 'MOVEMENT',
            value: '100',
            fee: '0',
            economicClassification: null,
            orderId: null,
            transferId: null,
            transferCounterpartyAccountId: null,
            transferCounterpartyMode: null,
            transferCounterpartyAmount: null,
            transferCounterpartyCurrency: 'CAD'
          }
        ]
      });

      await service.acquireSnapshot({
        userId: 'user-id',
        startDate,
        endDate,
        baseCurrency: 'EUR'
      });

      const identifiers = getRange.mock.calls[0][0].assetProfileIdentifiers;
      const symbols = identifiers.map(({ symbol }) => symbol);

      expect(symbols).toEqual(
        expect.arrayContaining([
          'EURJPY',
          'JPYUSD',
          'USDJPY',
          'EURCHF',
          'CHFUSD',
          'USDCHF',
          'EURCAD',
          'CADUSD',
          'USDCAD'
        ])
      );
    });

    it('uses the requested historical freshness threshold', async () => {
      await service.acquireSnapshot({
        userId: 'user-id',
        startDate,
        endDate,
        baseCurrency: 'EUR',
        maxAgeDays: 14
      });

      expect(getRange).toHaveBeenCalledWith(
        expect.objectContaining({
          dateQuery: {
            gte: new Date('2026-09-17T00:00:00.000Z'),
            lt: new Date('2026-10-04T00:00:00.000Z')
          },
          transaction
        })
      );
    });

    it('does not query market data when no foreign currency is present', async () => {
      readCash.mockResolvedValue({
        userId: 'user-id',
        startDate: '2026-10-01',
        endDate,
        accounts: []
      });

      await service.acquireSnapshot({
        userId: 'user-id',
        startDate,
        endDate,
        baseCurrency: 'EUR'
      });

      expect(getRange).not.toHaveBeenCalled();
    });

    it('rejects invalid dates before opening a transaction', async () => {
      await expect(
        service.acquireSnapshot({
          userId: 'user-id',
          startDate: '2026-02-30',
          endDate,
          baseCurrency: 'EUR'
        })
      ).rejects.toThrow(RangeError);

      expect(prismaTransaction).not.toHaveBeenCalled();
    });

    it('rejects reversed date ranges before opening a transaction', async () => {
      await expect(
        service.acquireSnapshot({
          userId: 'user-id',
          startDate: endDate,
          endDate: startDate,
          baseCurrency: 'EUR'
        })
      ).rejects.toThrow('startDate must not follow endDate');

      expect(prismaTransaction).not.toHaveBeenCalled();
    });

    it('rejects invalid freshness thresholds before opening a transaction', async () => {
      await expect(
        service.acquireSnapshot({
          userId: 'user-id',
          startDate,
          endDate,
          baseCurrency: 'EUR',
          maxAgeDays: -1
        })
      ).rejects.toThrow('maxAgeDays must be a non-negative integer');

      expect(prismaTransaction).not.toHaveBeenCalled();
    });
  });

  describe('Financial session equivalence', () => {
    const request = {
      userId: 'user-id',
      startDate: '2025-12-30',
      endDate: '2026-01-03',
      baseCurrency: 'EUR',
      includeCurrencyData: true
    };

    const intervals = [
      ['2025-12-30', '2025-12-31'],
      ['2026-01-01', '2026-01-03']
    ] as const;

    function configure(currency = 'EUR') {
      const dates = [
        '2025-12-29',
        '2025-12-30',
        '2025-12-31',
        '2026-01-01',
        '2026-01-02',
        '2026-01-03'
      ];

      const balances = ['1000', '1010', '1020', '1030', '1040', '1050'];

      readClassification.mockImplementation(async ({ startDate, endDate }) => ({
        userId: 'user-id',
        startDate,
        endDate,
        accounts: [
          {
            id: 'managed-account',
            userId: 'user-id',
            currency,
            excluded: false,
            cashState: {
              currency,
              openingDate: '2025-12-29',
              openingBalance: '1000',
              revision: 1,
              includeCashInPortfolio: true
            }
          }
        ],
        orders: [],
        events: []
      }));

      readCash.mockImplementation(async ({ startDate, endDate }) => ({
        userId: 'user-id',
        startDate,
        endDate,
        accounts: [
          {
            accountId: 'managed-account',
            currency,
            source: 'managed',
            included: true,
            revision: 1,
            balances: dates
              .map((date, index) => ({
                date,
                status: 'available',
                balance: balances[index]
              }))
              .filter(({ date }) => date >= startDate && date <= endDate)
          }
        ]
      }));

      getRange.mockImplementation(async ({ dateQuery }) => {
        if (currency === 'EUR') {
          return [];
        }

        return dates
          .map((date, index) => ({
            date: new Date(`${date}T00:00:00.000Z`),
            dataSource: DataSource.YAHOO,
            symbol: 'GBPEUR',
            marketPrice: 1.1 + index * 0.02,
            state: 'CLOSE',
            isCarriedForward: false
          }))
          .filter(({ date }) => date >= dateQuery.gte && date < dateQuery.lt);
      });
    }

    it.each(['EUR', 'GBP'])(
      'matches independent acquisitions in %s',
      async (currency) => {
        configure(currency);

        const independent = [];

        for (const [startDate, endDate] of intervals) {
          independent.push(
            await service.calculateFinancialPerformance({
              ...request,
              startDate,
              endDate
            })
          );
        }

        expect(prismaTransaction).toHaveBeenCalledTimes(2);

        prismaTransaction.mockClear();

        const session = await service.createFinancialSession(request);

        const shared = intervals.map(([startDate, endDate]) =>
          session.calculate(startDate, endDate)
        );

        expect(prismaTransaction).toHaveBeenCalledTimes(1);

        expect(shared).toEqual(independent);

        for (const result of shared) {
          expect(result.baselineNav.status).toBe('available');

          expect(
            result.performance.days.every(
              ({ nav }) => nav.status === 'available'
            )
          ).toBe(true);
        }
      }
    );

    it.each([
      ['contribution', 'MOVEMENT', 'EXTERNAL_CAPITAL', '500'],
      ['withdrawal', 'MOVEMENT', 'EXTERNAL_CAPITAL', '-300'],
      ['unclassified', 'MOVEMENT', null, '500'],
      ['reconciliation', 'CHECKPOINT', null, '1500']
    ] as const)(
      'matches independent acquisitions with accounting event %s',
      async (scenario, type, economicClassification, value) => {
        configure();

        const original = readClassification.getMockImplementation()!;

        const event = {
          id: 'boundary-event',
          userId: 'user-id',
          accountId: 'managed-account',
          date: '2025-12-31',
          sequence: 1,
          type,
          value,
          fee: '0',
          economicClassification,
          orderId: null,
          transferId: null,
          transferCounterpartyAccountId: null,
          transferCounterpartyMode: null,
          transferCounterpartyAmount: null,
          transferCounterpartyCurrency: null
        };

        readClassification.mockImplementation(async (input) => ({
          ...(await original(input)),
          events:
            event.date >= input.startDate && event.date <= input.endDate
              ? [event]
              : []
        }));

        const independent = [];

        for (const [startDate, endDate] of intervals) {
          independent.push(
            await service.calculateFinancialPerformance({
              ...request,
              startDate,
              endDate
            })
          );
        }

        expect(prismaTransaction).toHaveBeenCalledTimes(2);

        prismaTransaction.mockClear();

        const session = await service.createFinancialSession(request);

        const shared = intervals.map(([startDate, endDate]) =>
          session.calculate(startDate, endDate)
        );

        expect(shared).toEqual(independent);

        expect(prismaTransaction).toHaveBeenCalledTimes(1);

        const boundaryFlow = shared[0].externalFlows.find(
          ({ date }) => date === event.date
        );

        expect(boundaryFlow).toBeDefined();

        expect(boundaryFlow?.externalNetFlows).toBe(
          scenario === 'contribution'
            ? '500'
            : scenario === 'withdrawal'
              ? '-300'
              : null
        );

        expect(
          shared[1].externalFlows.every(
            ({ externalNetFlows }) => externalNetFlows === '0'
          )
        ).toBe(true);
      }
    );

    it('preserves missing FX observations in independent intervals', async () => {
      configure('GBP');

      const original = getRange.getMockImplementation()!;

      getRange.mockImplementation(async (input) => {
        const observations = await original(input);

        return observations.filter(
          ({ date }: { date: Date }) =>
            !date.toISOString().startsWith('2025-12-31')
        );
      });

      const restrictedRequest = {
        ...request,
        maxAgeDays: 0
      };

      const independent = [];

      for (const [startDate, endDate] of intervals) {
        independent.push(
          await service.calculateFinancialPerformance({
            ...restrictedRequest,
            startDate,
            endDate
          })
        );
      }

      prismaTransaction.mockClear();

      const session = await service.createFinancialSession(restrictedRequest);

      const shared = intervals.map(([startDate, endDate]) =>
        session.calculate(startDate, endDate)
      );

      expect(shared).toEqual(independent);

      expect(shared[1].baselineNav.status).toBe('unavailable');

      expect(shared[1].currencyData?.referenceRates.GBP).toBeNull();

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
    });

    it('matches the complete independent acquisition', async () => {
      configure();

      const independent = await service.calculateFinancialPerformance(request);

      prismaTransaction.mockClear();

      const session = await service.createFinancialSession(request);

      expect(session.calculate(request.startDate, request.endDate)).toEqual(
        independent
      );

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
    });

    it('preserves independent currency reference dates', async () => {
      configure('GBP');

      const session = await service.createFinancialSession(request);

      const first = session.calculate('2025-12-30', '2025-12-31');

      const second = session.calculate('2026-01-01', '2026-01-03');

      expect(first.currencyData?.referenceDate).toBe('2025-12-29');

      expect(second.currencyData?.referenceDate).toBe('2025-12-31');

      expect(first.currencyData?.referenceRates.GBP).toBeTruthy();

      expect(second.currencyData?.referenceRates.GBP).toBeTruthy();

      expect(first.currencyData?.referenceRates.GBP).not.toEqual(
        second.currencyData?.referenceRates.GBP
      );

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
    });

    it('does not contaminate repeated interval calculations', async () => {
      configure('GBP');

      const session = await service.createFinancialSession(request);

      const first = session.calculate('2025-12-30', '2025-12-31');

      const serialized = JSON.stringify(first);

      session.calculate('2026-01-01', '2026-01-03');

      session.calculate(request.startDate, request.endDate);

      expect(session.calculate('2025-12-30', '2025-12-31')).toEqual(first);

      expect(JSON.stringify(first)).toBe(serialized);

      expect(prismaTransaction).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['2025-12-29', '2025-12-31'],
      ['2026-01-01', '2026-01-04'],
      ['2026-01-03', '2026-01-01']
    ])(
      'rejects invalid session interval %s to %s',
      async (startDate, endDate) => {
        configure();

        const session = await service.createFinancialSession(request);

        expect(() => session.calculate(startDate, endDate)).toThrow(RangeError);

        expect(prismaTransaction).toHaveBeenCalledTimes(1);
      }
    );
  });
});
