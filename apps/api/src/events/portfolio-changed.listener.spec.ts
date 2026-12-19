import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { PortfolioChangedEvent } from './portfolio-changed.event';
import { PortfolioChangedListener } from './portfolio-changed.listener';

describe('PortfolioChangedListener cache invalidation', () => {
  let listener: PortfolioChangedListener;
  let remove: jest.Mock;
  let user: jest.Mock;
  let addJobToQueue: jest.Mock;
  let getCurrentKey: jest.Mock;
  let logError: jest.SpyInstance;

  const change = (userId = 'user-a') =>
    listener.handlePortfolioChangedEvent(new PortfolioChangedEvent({ userId }));

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    remove = jest.fn().mockResolvedValue(undefined);
    user = jest.fn().mockResolvedValue({ settings: { settings: {} } });
    addJobToQueue = jest.fn().mockResolvedValue(undefined);
    getCurrentKey = jest.fn().mockResolvedValue('snapshot');
    listener = new PortfolioChangedListener(
      { buildFiltersFromUserSettings: jest.fn().mockReturnValue([]) } as never,
      { addJobToQueue } as never,
      {
        removePortfolioSnapshotsByUserId: remove,
        compactPortfolioSnapshotRevisions: jest
          .fn()
          .mockResolvedValue(undefined),
        getCurrentPortfolioSnapshotKey: getCurrentKey
      } as never,
      { user } as never
    );
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('starts scoped invalidation immediately and delays only recomputation', async () => {
    user.mockResolvedValueOnce({
      settings: { settings: { baseCurrency: 'USD' } }
    });
    change();
    expect(remove).toHaveBeenCalledWith({ userId: 'user-a' });
    expect(addJobToQueue).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(4999);
    expect(addJobToQueue).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(addJobToQueue).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(getCurrentKey).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-a', userCurrency: 'USD' })
    );
    expect(addJobToQueue).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userCurrency: 'USD' }),
        opts: expect.objectContaining({ jobId: 'snapshot' })
      })
    );
  });

  it('invalidates every rapid change while coalescing background work', async () => {
    change();
    await jest.advanceTimersByTimeAsync(4000);
    change();
    expect(remove).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(4999);
    expect(addJobToQueue).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(addJobToQueue).toHaveBeenCalledTimes(1);
  });

  it('keeps invalidation and debounce independent for different users', async () => {
    change('user-a');
    await jest.advanceTimersByTimeAsync(1000);
    change('user-b');
    expect(remove.mock.calls).toEqual([
      [{ userId: 'user-a' }],
      [{ userId: 'user-b' }]
    ]);
    await jest.advanceTimersByTimeAsync(4000);
    expect(user).toHaveBeenCalledWith({ id: 'user-a' });
    expect(user).not.toHaveBeenCalledWith({ id: 'user-b' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(user).toHaveBeenCalledWith({ id: 'user-b' });
    expect(addJobToQueue).toHaveBeenCalledTimes(2);
  });

  it('waits for pending invalidation before enqueueing a replacement', async () => {
    let complete!: () => void;
    remove.mockReturnValue(
      new Promise<void>((resolve) => {
        complete = resolve;
      })
    );
    change();
    await jest.advanceTimersByTimeAsync(5000);
    expect(addJobToQueue).not.toHaveBeenCalled();
    complete();
    await jest.advanceTimersByTimeAsync(0);
    expect(addJobToQueue).toHaveBeenCalledTimes(1);
  });

  it('awaits invalidation through emitAsync without awaiting background refresh', async () => {
    const emitter = new EventEmitter2();
    emitter.on(PortfolioChangedEvent.getName(), (event) =>
      listener.handlePortfolioChangedEvent(event)
    );
    let complete!: () => void;
    remove.mockReturnValue(
      new Promise<void>((resolve) => {
        complete = resolve;
      })
    );
    const settled = jest.fn();
    const notification = emitter
      .emitAsync(
        PortfolioChangedEvent.getName(),
        new PortfolioChangedEvent({ userId: 'user-a' })
      )
      .then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    complete();
    await notification;
    expect(settled).toHaveBeenCalledWith([true]);
    expect(addJobToQueue).not.toHaveBeenCalled();
  });

  it('reports invalidation failures and does not enqueue a replacement', async () => {
    remove.mockRejectedValue(new Error('isolated cache unavailable'));
    change();
    await jest.advanceTimersByTimeAsync(5000);
    expect(logError).toHaveBeenCalled();
    expect(addJobToQueue).not.toHaveBeenCalled();
  });
});
