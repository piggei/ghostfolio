import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';

import { EventEmitter2 } from '@nestjs/event-emitter';

import { UserService } from './user.service';

describe('User settings post-commit notification', () => {
  it('waits after persistence, but preserves the saved settings if notification fails', async () => {
    const settings = { baseCurrency: 'EUR' };
    const upsert = jest.fn().mockResolvedValue({ settings });
    const emitter = new EventEmitter2();
    const service = new UserService(
      null,
      null,
      emitter,
      null,
      { settings: { upsert } } as never,
      null,
      null,
      null,
      null
    );
    let release: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listener = jest.fn(async () => {
      await gate;
      throw new Error('synthetic notification failure');
    });
    emitter.on(PortfolioChangedEvent.getName(), listener);
    let settled = false;
    const pending = service.updateUserSetting({
      emitPortfolioChangedEvent: true,
      userId: 'user-1',
      userSettings: settings as never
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
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledTimes(1);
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
        userSettings: settings as never
      })
    ).rejects.toThrow('database write failed');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
