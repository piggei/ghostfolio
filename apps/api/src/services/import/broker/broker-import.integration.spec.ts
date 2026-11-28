import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { ExportService } from '@ghostfolio/api/app/endpoints/export/export.service';
import { JustEtfProvider } from '@ghostfolio/api/services/data-provider/isin-resolver/providers/justetf/justetf.provider';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { BrokerImportInput } from '@ghostfolio/common/interfaces/broker-import.interface';

import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PortfolioRestoreDto } from '../portfolio-restore.dto';
import { PortfolioRestoreService } from '../portfolio-restore.service';
import { BrokerImportService } from './broker-import.service';

const csv = readFileSync(join(__dirname, '__fixtures__/directa.csv'), 'utf8');
const ISIN = 'XX0000000002';
const url = process.env.CASH_TEST_DATABASE_URL;
const describeDb = url ? describe : describe.skip;
describeDb('Directa import with PostgreSQL', () => {
  let prisma: PrismaService,
    cash: CashManagementService,
    service: BrokerImportService,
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
    service = new BrokerImportService(
      prisma,
      cash,
      { getAssetProfiles: jest.fn() } as never,
      emitter
    );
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
      input({ links: {} }),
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
    const verify = jest
      .spyOn(JustEtfProvider.prototype, 'verifyListing')
      .mockResolvedValue({ status: 'NOT_MATCHED' });
    try {
      const before = await prisma.symbolProfile.count({
        where: { symbol: 'UNVERIFIED.MI', dataSource: 'YAHOO' }
      });
      const plan = await service.run(
        input({ symbols: { [ISIN]: 'UNVERIFIED.MI' } }),
        userId,
        true
      );
      expect(plan.errors.length).toBeGreaterThan(0);
      expect(verify).toHaveBeenCalled();
      expect(
        await prisma.symbolProfile.count({
          where: { symbol: 'UNVERIFIED.MI', dataSource: 'YAHOO' }
        })
      ).toBe(before);
    } finally {
      verify.mockRestore();
    }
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
