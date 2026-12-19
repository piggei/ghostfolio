import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'node:crypto';

import { AccountService } from './account.service';

jest.mock('@ghostfolio/api/services/fetch/fetch.service', () => ({
  FetchService: class FetchService {}
}));
const url = process.env.CASH_TEST_DATABASE_URL;
const describeDb = url ? describe : describe.skip;
describeDb('Account form cash preferences with PostgreSQL', () => {
  let prisma: PrismaService,
    service: AccountService,
    cash: CashManagementService,
    userId: string;
  const emitter = new EventEmitter2();
  beforeAll(async () => {
    const parsed = new URL(url);
    if (
      parsed.hostname !== '127.0.0.1' ||
      parsed.port !== '5433' ||
      !parsed.pathname.startsWith('/cash_test_')
    )
      throw Error(
        'A local disposable cash_test_ database on port 5433 is required'
      );
    prisma = new PrismaService(
      new ConfigService({ DATABASE_URL: url, LOG_LEVELS: '[]' })
    );
    await prisma.$connect();
    cash = new CashManagementService(emitter, prisma);
    service = new AccountService(null, emitter, null, prisma, null, cash);
  });
  beforeEach(async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, provider: 'ANONYMOUS' } });
  });
  afterEach(async () => {
    await prisma.user.delete({ where: { id: userId } });
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });
  const data = () => ({
    name: 'Synthetic account',
    currency: 'USD',
    user: { connect: { id: userId } }
  });
  const createManaged = () =>
    service.createAccount({
      userId,
      data: data(),
      cashPreferences: {
        expectedRevision: 0,
        defaultUpdateCash: true,
        includeCashInPortfolio: true
      }
    });
  const update = (
    id: string,
    changes: Parameters<AccountService['updateAccount']>[0]['cashPreferences'],
    name = 'Changed'
  ) =>
    service.updateAccount({
      userId,
      where: { id_userId: { id, userId } },
      data: { name, currency: 'USD' },
      cashPreferences: changes
    });
  const financialRows = async (id: string) => ({
    events: await prisma.cashEvent.findMany({
      where: { accountId: id },
      orderBy: { id: 'asc' }
    }),
    balances: await prisma.accountBalance.findMany({
      where: { accountId: id },
      orderBy: { id: 'asc' }
    })
  });
  it('creates an account and its selected preferences atomically, exposing both flags and revision', async () => {
    const account = await service.createAccount({
      userId,
      data: data(),
      cashPreferences: {
        expectedRevision: 0,
        defaultUpdateCash: true,
        includeCashInPortfolio: false
      }
    });
    expect(
      (await service.account({ id_userId: { id: account.id, userId } }))
        .cashManagement
    ).toMatchObject({
      defaultUpdateCash: true,
      includeCashInPortfolio: false,
      revision: 1
    });
    expect(
      await prisma.cashEvent.count({ where: { accountId: account.id } })
    ).toBe(0);
    expect((await service.getAccounts(userId))[0].cashManagement.revision).toBe(
      1
    );
  });
  it('leaves default creation and name-only edits unmanaged when preferences are omitted', async () => {
    const account = await service.createAccount({ userId, data: data() });
    await update(account.id, undefined);
    expect(
      await prisma.accountCashState.count({ where: { accountId: account.id } })
    ).toBe(0);
    expect(
      (await service.account({ id_userId: { id: account.id, userId } })).name
    ).toBe('Changed');
  });
  it('preserves explicit initial balances and changes only the requested preference on edit', async () => {
    const account = await service.createAccount({
      userId,
      data: data(),
      balance: 37,
      cashPreferences: { expectedRevision: 0, defaultUpdateCash: true }
    });
    const before = await financialRows(account.id);
    await update(account.id, {
      expectedRevision: 1,
      includeCashInPortfolio: false
    });
    const result = await service.account({
      id_userId: { id: account.id, userId }
    });
    expect(result.balance).toBe(37);
    expect(result.cashManagement).toMatchObject({
      defaultUpdateCash: true,
      includeCashInPortfolio: false,
      revision: 2
    });
    expect(await financialRows(account.id)).toEqual(before);
  });
  it('keeps preferences unchanged during a name-only edit of an existing managed account', async () => {
    const account = await createManaged();
    await update(account.id, undefined);
    expect(
      (await service.account({ id_userId: { id: account.id, userId } }))
        .cashManagement
    ).toMatchObject({
      defaultUpdateCash: true,
      includeCashInPortfolio: true,
      revision: 1
    });
  });
  it('rolls back metadata and sends no event when the cash revision is stale', async () => {
    const account = await createManaged();
    const notification = jest.spyOn(emitter, 'emitAsync');
    notification.mockClear();
    await expect(
      update(account.id, { expectedRevision: 0, defaultUpdateCash: false })
    ).rejects.toThrow('cash history changed');
    const result = await service.account({
      id_userId: { id: account.id, userId }
    });
    expect(result.name).toBe('Synthetic account');
    expect(result.cashManagement).toMatchObject({
      defaultUpdateCash: true,
      revision: 1
    });
    expect(notification).not.toHaveBeenCalled();
    notification.mockRestore();
  });
  it('rolls back the new account and its balance if preference creation fails', async () => {
    await expect(
      service.createAccount({
        userId,
        data: data(),
        balance: 50,
        cashPreferences: { expectedRevision: 1, includeCashInPortfolio: false }
      })
    ).rejects.toThrow('cash history changed');
    expect(await prisma.account.count({ where: { userId } })).toBe(0);
    expect(await prisma.accountBalance.count({ where: { userId } })).toBe(0);
    expect(await prisma.accountCashState.count({ where: { userId } })).toBe(0);
  });
  it('serializes competing form and cash-journal updates without losing a preference', async () => {
    const account = await createManaged();
    const results = await Promise.allSettled([
      update(account.id, {
        expectedRevision: 1,
        includeCashInPortfolio: false
      }),
      cash.updatePreferences({
        accountId: account.id,
        userId,
        expectedRevision: 1,
        defaultUpdateCash: false
      })
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled')
    ).toHaveLength(1);
    const result = await service.account({
      id_userId: { id: account.id, userId }
    });
    expect(result.cashManagement.revision).toBe(2);
    expect(
      result.cashManagement.defaultUpdateCash ||
        result.cashManagement.includeCashInPortfolio
    ).toBe(true);
    expect(result.name).toBe(
      results[0].status === 'fulfilled' ? 'Changed' : 'Synthetic account'
    );
  });
  it('retains the managed-currency guard when changing preferences', async () => {
    const account = await createManaged();
    await expect(
      service.updateAccount({
        userId,
        where: { id_userId: { id: account.id, userId } },
        data: { name: 'Invalid', currency: 'EUR' },
        cashPreferences: { expectedRevision: 1, defaultUpdateCash: false }
      })
    ).rejects.toThrow('currency of a managed cash account');
    expect(
      (await service.account({ id_userId: { id: account.id, userId } }))
        .currency
    ).toBe('USD');
  });
});
