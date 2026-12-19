import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';

import { EventEmitter2 } from '@nestjs/event-emitter';

import { AccountBalanceService } from './account-balance.service';

describe('AccountBalanceService post-commit notification', () => {
  const row = {
    accountId: 'account',
    userId: 'owner',
    date: new Date(),
    value: 10
  };
  const where = {
    accountId_userId_date: {
      accountId: row.accountId,
      userId: row.userId,
      date: row.date
    }
  };

  function setup() {
    const emitter = new EventEmitter2();
    const remove = jest.fn().mockResolvedValue(row);
    const upsert = jest.fn().mockResolvedValue(row);
    const service = new AccountBalanceService(emitter, null, {
      accountBalance: {
        findUnique: jest.fn().mockResolvedValue(row),
        delete: remove,
        upsert
      }
    } as never);
    return { emitter, remove, upsert, service };
  }

  it('awaits deletion notification and uses the persisted owner of a compound key', async () => {
    const { emitter, remove, service } = setup();
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const listener = jest.fn((event: PortfolioChangedEvent) => {
      expect(event.getUserId()).toBe(row.userId);
      expect(remove).toHaveBeenCalledTimes(1);
      started();
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    emitter.on(PortfolioChangedEvent.getName(), listener);
    let returned = false;
    const operation = service.deleteAccountBalance(where).then((result) => {
      returned = true;
      return result;
    });
    await entered;
    expect(returned).toBe(false);
    release();
    await expect(operation).resolves.toBe(row);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not notify after a failed upsert', async () => {
    const { emitter, service, upsert } = setup();
    const listener = jest.fn();
    emitter.on(PortfolioChangedEvent.getName(), listener);
    upsert.mockRejectedValue(new Error('write failed'));
    await expect(
      service.createOrUpdateAccountBalance({
        accountId: row.accountId,
        userId: row.userId,
        balance: 10,
        date: '2026-01-01'
      })
    ).rejects.toThrow('write failed');
    expect(listener).not.toHaveBeenCalled();
  });
});
