import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';

import { EventEmitter2 } from '@nestjs/event-emitter';

import { UserService } from './user.service';

describe('User settings post-commit notification', () => {
  it('waits after persistence, but preserves the saved settings if notification fails', async () => {
    const settings = { baseCurrency: 'EUR' };
    const upsert = jest.fn().mockResolvedValue({ settings });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'user-1' }]),
      settings: {
        findUnique: jest.fn().mockResolvedValue({ settings }),
        upsert
      }
    };
    let committed = false;
    const transaction = jest.fn(
      async (
        run: (client: typeof tx) => Promise<{ settings: typeof settings }>
      ) => {
        committed = false;
        const result = await run(tx);
        committed = true;
        return result;
      }
    );
    const emitter = new EventEmitter2();
    const service = new UserService(
      null,
      null,
      emitter,
      null,
      { $transaction: transaction } as never,
      null,
      null,
      null,
      null
    );
    let release: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let committedAtNotification = false;
    const listener = jest.fn(async () => {
      committedAtNotification = committed;
      await gate;
      throw new Error('synthetic notification failure');
    });
    emitter.on(PortfolioChangedEvent.getName(), listener);
    let settled = false;
    const pending = service.updateUserSetting({
      emitPortfolioChangedEvent: true,
      userId: 'user-1',
      data: settings
    });
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(tx.settings.findUnique).toHaveBeenCalledWith({
        where: { userId: 'user-1' }
      });
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(committed).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(committedAtNotification).toBe(true);
      expect(settled).toBe(false);
    } finally {
      release();
      await pending.catch(() => undefined);
    }
    await expect(pending).resolves.toEqual(settings);
    upsert.mockRejectedValueOnce(new Error('database write failed'));
    await expect(
      service.updateUserSetting({
        emitPortfolioChangedEvent: true,
        userId: 'user-1',
        data: settings
      })
    ).rejects.toThrow('database write failed');
    expect(committed).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
