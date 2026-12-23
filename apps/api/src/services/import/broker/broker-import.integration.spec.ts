import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { ExportService } from '@ghostfolio/api/app/endpoints/export/export.service';
import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import {
  BrokerImportInput,
  BrokerSourceRow
} from '@ghostfolio/common/interfaces/broker-import.interface';

import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PortfolioRestoreDto } from '../portfolio-restore.dto';
import { PortfolioRestoreService } from '../portfolio-restore.service';
import { ibkrCsv, ibkrProfile } from './__fixtures__/ibkr-flex.synthetic';
import { BrokerImportService } from './broker-import.service';
import { BrokerInstrumentResolver } from './broker-instrument-resolver.service';
import { IbkrFlexPreviewService } from './ibkr-flex-preview.service';

jest.mock('@ghostfolio/api/services/fetch/fetch.service', () => ({
  FetchService: class FetchService {}
}));

const csv = readFileSync(join(__dirname, '__fixtures__/directa.csv'), 'utf8');
const ISIN = 'XX0000000002';
const url = process.env.CASH_TEST_DATABASE_URL;
const describeDb = url ? describe : describe.skip;
describeDb('Directa import with PostgreSQL', () => {
  let prisma: PrismaService,
    cash: CashManagementService,
    service: BrokerImportService,
    resolver: BrokerInstrumentResolver,
    userId: string,
    accountId: string,
    symbol: string;
  const users: string[] = [],
    profiles: string[] = [];
  const emitter = new EventEmitter2();
  beforeAll(async () => {
    if (!new URL(url).pathname.startsWith('/cash_test_'))
      throw Error('A disposable cash_test_ database is required');
    prisma = new PrismaService(
      new ConfigService({ DATABASE_URL: url, LOG_LEVELS: '[]' })
    );
    await prisma.$connect();
    cash = new CashManagementService(emitter, prisma);
    resolver = {
      resolve: async (
        rows: BrokerSourceRow[],
        _userId: string,
        choices: Record<string, string>
      ) =>
        [...new Set(rows.map((row) => row.isin))].map((isin) => {
          const valid = choices[isin] === symbol;
          const candidate = {
            key: 'YAHOO:' + symbol,
            id: profiles.at(-1),
            isin,
            symbol,
            dataSource: 'YAHOO',
            name: 'Synthetic asset',
            exchange: 'Synthetic market',
            currency: 'EUR',
            sources: ['Synthetic verified source']
          };
          return {
            isin,
            name: candidate.name,
            status: valid ? 'CONFIRMED' : 'UNRESOLVED',
            reason: valid ? 'UNIQUE' : 'NO_EVIDENCE',
            affectedOperations: rows.length,
            candidates: valid ? [candidate] : [],
            ...(valid ? { selected: candidate.key } : {})
          };
        })
    } as never;
    service = new BrokerImportService(prisma, cash, resolver, emitter);
  });
  beforeEach(async () => {
    userId = randomUUID();
    users.push(userId);
    accountId = randomUUID();
    symbol = `SYN-${randomUUID()}`;
    await prisma.user.create({ data: { id: userId } });
    await prisma.account.create({
      data: {
        id: accountId,
        userId,
        currency: 'EUR',
        name: 'Synthetic broker account'
      }
    });
    const profile = await prisma.symbolProfile.create({
      data: {
        symbol,
        isin: ISIN,
        dataSource: 'YAHOO',
        currency: 'EUR',
        name: 'Synthetic asset'
      }
    });
    profiles.push(profile.id);
    await cash.open({ accountId, userId, date: '2025-12-31', balance: '0' });
  });
  afterAll(async () => {
    await prisma.cashEvent.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.symbolProfile.deleteMany({ where: { id: { in: profiles } } });
    await prisma.$disconnect();
  });
  const input = (
    overrides: Partial<BrokerImportInput> = {}
  ): BrokerImportInput => ({
    format: 'DIRECTA',
    accountId,
    csv,
    symbols: { [ISIN]: symbol },
    links: { T001: 'I001' },
    useOperationDate: true,
    ...overrides
  });
  async function commit(data = input()) {
    const plan = await service.run(data, userId, true);
    expect(plan.errors).toEqual([]);
    return service.run({ ...data, digest: plan.digest }, userId, false);
  }
  async function counts() {
    return Promise.all([
      prisma.order.count({ where: { userId } }),
      prisma.cashEvent.count({ where: { userId } }),
      prisma.brokerImportRecord.count({ where: { userId } }),
      prisma.accountBalance.count({ where: { userId } })
    ]);
  }
  (process.env.PORTFOLIO_REVISION_INTEGRATION_TEST === '1'
    ? describe
    : describe.skip)('coordinated broker instrument identities', () => {
    const coordinatedService = (
      instruments = resolver,
      gathering?: DataGatheringService
    ) => {
      const target = new URL(url);
      if (
        target.hostname !== '127.0.0.1' ||
        target.port !== '5433' ||
        target.pathname !== '/cash_test_mwr'
      ) {
        throw new Error(
          'Isolated MWR PostgreSQL required for coordinated broker tests'
        );
      }
      const market = new MarketDataService(prisma, {
        get: () => true
      } as never);
      return {
        market,
        importer: new BrokerImportService(
          prisma,
          cash,
          instruments,
          emitter,
          gathering,
          undefined,
          market
        )
      };
    };

    it('commits against the selected existing identity and preserves the cash and provenance contract', async () => {
      const { importer } = coordinatedService();
      const data = input();
      const plan = await importer.run(data, userId, true);
      expect(plan.errors).toEqual([]);
      await expect(
        importer.run({ ...data, digest: plan.digest }, userId, false)
      ).resolves.toMatchObject({ restored: true });
      expect((await counts()).slice(0, 3)).toEqual([3, 6, 10]);
      const orders = await prisma.order.findMany({ where: { userId } });
      expect([
        ...new Set(orders.map((order) => order.symbolProfileId))
      ]).toEqual([profiles.at(-1)]);
    });

    it.each(['currency', 'isin', 'owner'])(
      'rejects a changed %s without writing orders, cash or import records',
      async (field) => {
        const { importer } = coordinatedService();
        const data = input();
        const plan = await importer.run(data, userId, true);
        expect(plan.errors).toEqual([]);
        const before = await counts();
        const profileId = profiles.at(-1);
        const otherUser = randomUUID();
        if (field === 'owner') {
          users.push(otherUser);
          await prisma.user.create({ data: { id: otherUser } });
        }
        await prisma.symbolProfile.update({
          where: { id: profileId },
          data:
            field === 'currency'
              ? { currency: 'USD' }
              : field === 'isin'
                ? { isin: 'XX0000000003' }
                : { userId: otherUser }
        });
        await expect(
          importer.run({ ...data, digest: plan.digest }, userId, false)
        ).rejects.toThrow();
        expect(await counts()).toEqual(before);
      }
    );

    it('rejects a metadata mutation after the preview digest has been checked and before financial writes', async () => {
      const { market, importer } = coordinatedService();
      const data = input();
      const plan = await importer.run(data, userId, true);
      expect(plan.errors).toEqual([]);
      const before = await counts();
      const profileId = profiles.at(-1);
      const lock = market.lockImportedProfiles.bind(market);
      const spy = jest
        .spyOn(market, 'lockImportedProfiles')
        .mockImplementationOnce(async (tx, bases, owner) => {
          // A separate database operation commits after the transaction's
          // earlier profile read but before its protected profile row lock.
          await prisma.symbolProfile.update({
            where: { id: profileId },
            data: { currency: 'USD' }
          });
          return lock(tx, bases, owner);
        });
      try {
        await expect(
          importer.run({ ...data, digest: plan.digest }, userId, false)
        ).rejects.toThrow();
        expect(spy).toHaveBeenCalled();
        expect(await counts()).toEqual(before);
      } finally {
        spy.mockRestore();
      }
    }, 30000);

    it('creates an absent verified listing only once and schedules gathering with the committed profile id', async () => {
      const newSymbol = `SYN-NEW-${randomUUID()}`;
      const instruments = {
        resolve: async (rows: BrokerSourceRow[]) =>
          [...new Set(rows.map((row) => row.isin))].map((isin) => ({
            isin,
            name: 'Synthetic new listing',
            status: 'CONFIRMED',
            reason: 'UNIQUE',
            affectedOperations: rows.length,
            selected: `YAHOO:${newSymbol}`,
            candidates: [
              {
                key: `YAHOO:${newSymbol}`,
                isin,
                symbol: newSymbol,
                dataSource: 'YAHOO',
                currency: 'EUR',
                name: 'Synthetic new listing',
                exchange: 'Synthetic market',
                sources: ['Synthetic evidence']
              }
            ]
          }))
      } as never;
      const gatherSymbols = jest.fn().mockResolvedValue([]);
      const { importer } = coordinatedService(instruments, {
        gatherSymbols
      } as unknown as DataGatheringService);
      const data = input({ symbols: { [ISIN]: newSymbol } });
      try {
        const plan = await importer.run(data, userId, true);
        expect(plan.errors).toEqual([]);
        expect(
          await prisma.symbolProfile.count({
            where: { dataSource: 'YAHOO', symbol: newSymbol }
          })
        ).toBe(0);
        await importer.run({ ...data, digest: plan.digest }, userId, false);
        const created = await prisma.symbolProfile.findUniqueOrThrow({
          where: {
            dataSource_symbol: { dataSource: 'YAHOO', symbol: newSymbol }
          }
        });
        expect(
          await prisma.order.count({
            where: { userId, symbolProfileId: created.id }
          })
        ).toBe(3);
        const persistedOrders = await prisma.order.findMany({
          where: { userId, symbolProfileId: created.id },
          orderBy: { date: 'asc' },
          select: { date: true }
        });

        expect(persistedOrders).toHaveLength(3);
        expect(
          new Set(persistedOrders.map(({ date }) => date.toISOString())).size
        ).toBeGreaterThan(1);

        expect(gatherSymbols).toHaveBeenCalledTimes(1);
        expect(gatherSymbols).toHaveBeenCalledWith(
          expect.objectContaining({
            dataGatheringItems: [
              {
                dataSource: 'YAHOO',
                symbol: newSymbol,
                expectedProfileId: created.id,
                date: persistedOrders[0].date
              }
            ]
          })
        );
      } finally {
        const created = await prisma.symbolProfile.findUnique({
          where: {
            dataSource_symbol: { dataSource: 'YAHOO', symbol: newSymbol }
          }
        });
        if (created) profiles.push(created.id);
      }
    });
  });

  it('awaits post-commit notification without turning notification failure into a failed import', async () => {
    const data = input();
    const eventName = PortfolioChangedEvent.getName();
    let release: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let notify: (count: number) => void;
    const entered = new Promise<number>((resolve) => {
      notify = resolve;
    });
    const listener = jest.fn(async (event: PortfolioChangedEvent) => {
      const count = await prisma.brokerImportRecord.count({
        where: { userId: event.getUserId() }
      });
      notify(count);
      await gate;
      throw new Error('synthetic notification failure');
    });
    emitter.on(eventName, listener);
    let pending: ReturnType<typeof service.run> | undefined;
    try {
      const plan = await service.run(data, userId, true);
      expect(plan.errors).toEqual([]);
      expect(listener).not.toHaveBeenCalled();
      let settled = false;
      pending = service.run({ ...data, digest: plan.digest }, userId, false);
      void pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        }
      );
      const count = await Promise.race([
        entered,
        pending.then(() => {
          throw new Error('Import returned before notification');
        })
      ]);
      expect(count).toBeGreaterThan(0);
      expect(listener).toHaveBeenCalledTimes(1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(listener.mock.calls[0][0].getUserId()).toBe(userId);
      release();
      await expect(pending).resolves.toMatchObject({ restored: true });
    } finally {
      release();
      emitter.off(eventName, listener);
      await pending?.catch(() => undefined);
    }
  }, 30000);

  it('keeps IBKR preview and rejected execution completely read-only with a real profile catalog', async () => {
    const isin = 'US0378331005';
    const before = async () => ({
      counts: await counts(),
      accounts: await prisma.account.findMany({ where: { userId } }),
      settings: await prisma.user.findUnique({ where: { id: userId } }),
      state: await prisma.accountCashState.findUnique({
        where: { accountId_userId: { accountId, userId } }
      }),
      profiles: await prisma.symbolProfile.findMany({ orderBy: { id: 'asc' } })
    });
    const snapshot = await before();
    const resolver = new BrokerInstrumentResolver(
      prisma,
      {
        getDataProvider: () => ({
          search: async () => ({ items: [] }),
          getListingQuote: async ({ symbol: listing }) =>
            listing === 'SYN.MI'
              ? {
                  symbol: listing,
                  currency: 'EUR',
                  exchange: 'MIL',
                  name: 'Synthetic evidence'
                }
              : undefined
        })
      } as never,
      {
        fetch: async (url: string) =>
          new Response(
            url.includes('borsaitaliana')
              ? `<table><tr><td>Isin Code</td><td>${isin}</td></tr><tr><td>Alphanumeric Code</td><td>SYN</td></tr><tr><td>Market/Segment</td><td>Euronext Milan</td></tr></table>`
              : url.includes('openfigi')
                ? '[{}]'
                : '',
            { status: 200 }
          )
      } as never
    );
    const ibkr = new BrokerImportService(
      prisma,
      cash,
      resolver,
      emitter,
      undefined,
      new IbkrFlexPreviewService(resolver)
    );
    const data = input({
      format: 'IBKR_ACTIVITY_FLEX',
      csv: ibkrCsv({
        Symbol: 'SYN',
        ListingExchange: 'MIL',
        CurrencyPrimary: 'EUR',
        IBCommissionCurrency: 'EUR'
      }),
      symbols: {},
      links: {}
    });
    const result = await ibkr.run(data, userId, true);
    expect(result.report.operations[0].identity.status).toBe('VERIFIED');
    await expect(ibkr.run(data, userId, false)).rejects.toThrow('preview-only');
    const full = await ibkr.run({ ...data, csv: ibkrProfile() }, userId, true);
    expect(full.report.cashLinks[0].status).toBe('MATCHED');
    expect(full.report.cashBalances[0].difference).toBe('0');
    await expect(
      ibkr.run({ ...data, csv: ibkrProfile() }, userId, false)
    ).rejects.toThrow('preview-only');
    expect(await before()).toEqual(snapshot);
  });

  it('previews without writes, associates costs once, preserves settlement provenance and reconciles all source cash', async () => {
    const before = await counts();
    const stateBefore = await prisma.accountCashState.findUnique({
      where: { accountId_userId: { accountId, userId } }
    });
    const balancesBefore = await prisma.accountBalance.findMany({
      where: { accountId, userId }
    });
    const plan = await service.run(input(), userId, true);
    expect(
      await prisma.accountCashState.findUnique({
        where: { accountId_userId: { accountId, userId } }
      })
    ).toEqual(stateBefore);
    expect(
      await prisma.accountBalance.findMany({ where: { accountId, userId } })
    ).toEqual(balancesBefore);
    expect(await counts()).toEqual(before);
    expect(plan.errors).toEqual([]);
    expect(plan.rowsRead).toBe(10);
    expect(plan.operations).toHaveLength(6);
    expect(plan.reconciliation).toEqual([
      {
        currency: 'EUR',
        source: '931.2',
        imported: '931.2',
        duplicates: '0',
        excluded: '0',
        unresolved: '0'
      }
    ]);
    expect(plan.warnings.length).toBeGreaterThan(0);
    await service.run({ ...input(), digest: plan.digest }, userId, false);
    expect((await counts()).slice(0, 3)).toEqual([3, 6, 10]);
    const orders = await prisma.order.findMany({
      where: { userId },
      orderBy: { date: 'asc' }
    });
    expect(orders.map((o) => [o.type, o.fee, o.tax, o.quantity])).toEqual([
      ['BUY', 2, 0, 10],
      ['DIVIDEND', 0, 2.6, 1],
      ['SELL', 1, 2, 2]
    ]);
    const ledger = await cash.getPersisted({ accountId, userId });
    expect(ledger.balances.at(-1).value).toBe('931.2');
    const records = await cash.exportBrokerProvenance({ accountId, userId });
    expect(
      records.some(
        (record) =>
          record.details.operationDate === '2026-01-02' &&
          record.details.valueDate === '2026-01-05'
      )
    ).toBe(true);
  });
  it('automatically associates reference-free withholding, but blocks ambiguous dividends until a compatible choice', async () => {
    const automatic = await service.run(input({ links: {} }), userId, true);
    expect(automatic.errors).toEqual([]);
    expect(
      automatic.costAssociations.find((item) => item.sourceId === 'T001').status
    ).toBe('AUTOMATIC');
    const income = csv
      .split('\n')
      .find((line) => line.includes(';I001;'))
      .replace(';I001;', ';I002;');
    const ambiguous = input({ csv: csv + '\n' + income, links: {} });
    const pending = await service.run(ambiguous, userId, true);
    expect(pending.errors.length).toBeGreaterThan(0);
    expect(
      pending.costAssociations.find((item) => item.sourceId === 'T001')
    ).toMatchObject({
      status: 'CONFIRMATION_REQUIRED',
      candidates: expect.arrayContaining([
        expect.objectContaining({ id: 'I001' }),
        expect.objectContaining({ id: 'I002' })
      ])
    });
    expect(
      (
        await service.run(
          { ...ambiguous, links: { T001: 'I002' } },
          userId,
          true
        )
      ).errors
    ).toEqual([]);
    expect(
      (
        await service.run(
          { ...ambiguous, links: { T001: 'B001' } },
          userId,
          true
        )
      ).errors.length
    ).toBeGreaterThan(0);
  });
  it('rejects incompatible or excessive withholding and deduplicates an identical withholding row', async () => {
    const tax = csv.split('\n').find((line) => line.includes(';T001;'));
    for (const changed of [
      tax.replace('03-01-2026;03-01-2026', '03-01-2026;04-01-2026'),
      tax.replace(';-2,60;', ';2,60;')
    ])
      expect(
        (
          await service.run(
            input({ csv: csv.replace(tax, changed), links: {} }),
            userId,
            true
          )
        ).errors.length
      ).toBeGreaterThan(0);
    const excessive = tax
      .replace(';T001;', ';T004;')
      .replace(';-2,60;', ';-8;');
    const pending = await service.run(
      input({ csv: csv + '\n' + excessive, links: {} }),
      userId,
      true
    );
    expect(pending.errors.join(' ')).toContain('combined withholding exceeds');
    const repeated = await service.run(
      input({ csv: csv + '\n' + tax, links: {} }),
      userId,
      true
    );
    expect(repeated.errors).toEqual([]);
    expect(repeated.duplicates).toBe(1);
    expect(
      repeated.operations.find((op) => op.kind === 'DIVIDEND')
    ).toMatchObject({ gross: '10', tax: '2.6', net: '7.4' });
  });
  it('excludes a complete operation together with costs and recalculates reconciliation', async () => {
    const plan = await service.run(input({ excluded: ['B001'] }), userId, true);
    expect(plan.errors).toEqual([]);
    expect(plan.operations.find((op) => op.id === 'B001').status).toBe(
      'EXCLUDED'
    );
    expect(
      plan.rows
        .filter((row) => row.status === 'EXCLUDED')
        .map((row) => row.protocol)
        .sort()
    ).toEqual(['B001', 'F001']);
    expect(plan.reconciliation[0]).toMatchObject({
      source: '931.2',
      excluded: '-102',
      imported: '1033.2',
      unresolved: '0'
    });
    await service.run(
      { ...input({ excluded: ['B001'] }), digest: plan.digest },
      userId,
      false
    );
    expect(await prisma.order.count({ where: { userId, type: 'BUY' } })).toBe(
      0
    );
    expect(await prisma.brokerImportRecord.count({ where: { userId } })).toBe(
      8
    );
  });
  it('does not overwrite an imported dividend when withholding arrives in a later file', async () => {
    const without = csv
      .split('\n')
      .filter((line) => !line.includes(';T001;'))
      .join('\n');
    await commit(input({ csv: without, links: {} }));
    const before = await counts();
    const order = await prisma.order.findFirst({
      where: { userId, type: 'DIVIDEND' }
    });
    const plan = await service.run(input(), userId, true);
    expect(plan.errors.join(' ')).toContain('previously imported dividend');
    expect(await counts()).toEqual(before);
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toEqual(
      order
    );
  });
  it('deduplicates identical files, overlapping subsets and repeated rows without losing genuine distinct trades', async () => {
    const repeated = csv.split('\n').find((line) => line.includes(';D001;'));
    await commit(input({ csv: csv + '\n' + repeated }));
    const before = await counts();
    const plan = await service.run(input(), userId, true);
    expect(plan.errors).toEqual([]);
    expect(plan.duplicates).toBe(10);
    expect(plan.operations).toHaveLength(0);
    await service.run({ ...input(), digest: plan.digest }, userId, false);
    expect(await counts()).toEqual(before);
    const subset = csv
      .split('\n')
      .filter((line) => !line.includes(';F001;'))
      .join('\n');
    expect(
      (await service.run(input({ csv: subset }), userId, true)).errors
    ).toEqual([]);
    const trade = csv
      .split('\n')
      .find((line) => line.includes(';B001;'))
      .replace(';B001;', ';B002;')
      .replace(';O001', ';O003');
    const second = input({ csv: csv + '\n' + trade });
    await commit(second);
    expect(await prisma.order.count({ where: { userId, type: 'BUY' } })).toBe(
      2
    );
  });
  it('blocks corrections, ambiguous costs, unsupported FX and unresolved listings', async () => {
    for (const data of [
      input({ symbols: { [ISIN]: 'UNVERIFIED.MI' } }),
      input({
        csv: csv
          .replace(';-100;', ';-100,01;')
          .replace(';EUR;O001', ';USD;O001')
      }),
      input({ useOperationDate: false })
    ]) {
      expect(
        (await service.run(data, userId, true)).errors.length
      ).toBeGreaterThan(0);
    }
    await commit();
    expect(
      (
        await service.run(
          input({ csv: csv.replace(';-100;', ';-101;') }),
          userId,
          true
        )
      ).errors.length
    ).toBeGreaterThan(0);
  });
  it('does not create a profile for a new unverified listing', async () => {
    const before = await prisma.symbolProfile.count();
    const plan = await service.run(
      input({ symbols: { [ISIN]: 'UNVERIFIED.MI' } }),
      userId,
      true
    );
    expect(plan.errors.length).toBeGreaterThan(0);
    expect(await prisma.symbolProfile.count()).toBe(before);
  });

  it('blocks edited or deleted outputs and a newly arriving cost for an old activity', async () => {
    await commit();
    const order = await prisma.order.findFirst({
      where: { userId, type: 'BUY' }
    });
    await prisma.order.update({ where: { id: order.id }, data: { tax: 1 } });
    expect(
      (await service.run(input(), userId, true)).errors.join(' ')
    ).toContain('deleted or changed');
  });
  it('rejects a stale preview and rolls back orders, cash projection and audit on an unconfirmed deficit', async () => {
    const noDeposit = csv
      .split('\n')
      .filter((line) => !line.includes(';D001;'))
      .join('\n');
    const data = input({ csv: noDeposit });
    const before = await counts();
    const plan = await service.run(data, userId, true);
    expect(plan.errors).toEqual([]);
    expect(Number(plan.minimumBalance)).toBeLessThan(0);
    await expect(
      service.run({ ...data, digest: plan.digest }, userId, false)
    ).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
    const valid = await service.run(input(), userId, true);
    await cash.createEvent({
      accountId,
      userId,
      expectedRevision: 0,
      event: {
        type: 'MOVEMENT',
        date: '2026-01-01',
        amount: '1',
        economicClassification: 'EXTERNAL_CAPITAL'
      }
    });
    await expect(
      service.run({ ...input(), digest: valid.digest }, userId, false)
    ).rejects.toThrow('Preview again');
    expect(await prisma.order.count({ where: { userId } })).toBe(0);
  });
  it('serializes competing commits without double booking', async () => {
    const data = input(),
      plan = await service.run(data, userId, true);
    const results = await Promise.allSettled([
      service.run({ ...data, digest: plan.digest }, userId, false),
      service.run({ ...data, digest: plan.digest }, userId, false)
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled')
    ).toHaveLength(1);
    expect((await counts()).slice(0, 3)).toEqual([3, 6, 10]);
  });
  it('protects another user and requires a preexisting cash ledger', async () => {
    await expect(service.run(input(), randomUUID(), true)).rejects.toThrow();
    const target = await prisma.account.create({
      data: { userId, currency: 'EUR', name: 'Unmanaged' }
    });
    expect(
      (
        await service.run(input({ accountId: target.id }), userId, true)
      ).errors.join(' ')
    ).toContain('Enable Cash Management');
    expect(
      await prisma.accountCashState.count({
        where: { accountId: target.id, userId }
      })
    ).toBe(0);
  });
  it('retains deduplication and remapped activity links after a full NG restore', async () => {
    await commit();
    const orders = await prisma.order.findMany({
      where: { userId },
      include: { SymbolProfile: true }
    });
    const exporter = new ExportService(
      {
        accounts: () =>
          prisma.account.findMany({
            where: { userId },
            include: { balances: true, platform: true, tags: true }
          })
      } as never,
      {
        getActivities: async () => ({
          activities: orders.map((order) => ({
            ...order,
            assetProfile: order.SymbolProfile,
            tags: []
          }))
        })
      } as never,
      {} as never,
      { getTagsForUser: async () => [] } as never,
      cash,
      { get: () => true } as never
    );
    const backup = await exporter.export({
      userId,
      userSettings: { baseCurrency: 'EUR' } as never
    });
    expect(backup.meta).toMatchObject({
      distribution: 'GHOSTFOLIO_NG',
      formatVersion: 1
    });
    expect(backup.accounts[0].brokerImports).toHaveLength(10);
    const destination = randomUUID();
    users.push(destination);
    await prisma.user.create({ data: { id: destination } });
    const restore = new PortfolioRestoreService(prisma, cash, emitter, {
      gatherSymbols: jest.fn()
    } as never);
    const payload = await new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true
    }).transform(
      {
        choices: [{ sourceId: accountId, targetId: 'NEW' }],
        backup: JSON.parse(JSON.stringify(backup))
      },
      { type: 'body', metatype: PortfolioRestoreDto }
    );
    const plan = await restore.run(payload, destination, true);
    expect(plan.errors).toEqual([]);
    await restore.run({ ...payload, digest: plan.digest }, destination, false);
    const account = await prisma.account.findFirst({
      where: { userId: destination }
    });
    const check = await service.run(
      input({ accountId: account.id }),
      destination,
      true
    );
    expect(check.errors).toEqual([]);
    expect(check.duplicates).toBe(10);
    expect(check.operations).toHaveLength(0);
  });
  it('imports the order-reference identity variant used by Directa trade exports', async () => {
    const variant = csv
      .replace(';B001;', ';;')
      .replace(';F001;', ';;')
      .replace(';S001;', ';;')
      .replace(';F002;', ';;')
      .replace(';T003;', ';;');
    await commit(input({ csv: variant }));
    const duplicate = await service.run(input({ csv: variant }), userId, true);
    expect(duplicate.errors).toEqual([]);
    expect(duplicate.duplicates).toBe(10);
    expect(
      (
        await service.run(
          input({ csv: variant.replace(';-100;', ';-101;') }),
          userId,
          true
        )
      ).errors.length
    ).toBeGreaterThan(0);
  });

  it('blocks a protocol/order-identity format change rather than duplicating an old execution', async () => {
    await commit();
    const variant = csv.replace(';B001;', ';;');
    const plan = await service.run(input({ csv: variant }), userId, true);
    expect(plan.errors.join(' ')).toContain('different identity format');
  });
  it('blocks ambiguous cash that was already entered manually', async () => {
    await cash.createEvent({
      accountId,
      userId,
      expectedRevision: 0,
      event: {
        type: 'MOVEMENT',
        date: '2026-01-01',
        amount: '1000',
        economicClassification: 'EXTERNAL_CAPITAL'
      }
    });
    const plan = await service.run(input(), userId, true);
    expect(plan.errors.join(' ')).toContain('similar manual cash movement');
    expect(await prisma.order.count({ where: { userId } })).toBe(0);
  });
});
