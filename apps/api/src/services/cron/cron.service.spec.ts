import { CronService } from './cron.service';

describe('Pending split adjustment recovery', () => {
  const build = ({
    enabled = true,
    gatheringEnabled = true,
    ng = true
  } = {}) => {
    const schedulePendingSplitAdjustments = jest.fn().mockResolvedValue([]);
    const cron = new CronService(
      {
        get: (key: string) => (key === 'GHOSTFOLIO_NG' ? ng : enabled)
      } as never,
      { schedulePendingSplitAdjustments } as never,
      { getByKey: jest.fn().mockResolvedValue(gatheringEnabled) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    return { cron, schedulePendingSplitAdjustments };
  };

  it('invokes bounded recovery when NG coordination and data gathering are enabled', async () => {
    const { cron, schedulePendingSplitAdjustments } = build();
    await cron.recoverPendingSplitAdjustments();
    expect(schedulePendingSplitAdjustments).toHaveBeenCalledTimes(1);
  });

  it('does not recover when the coordination flag, NG, or data gathering is disabled', async () => {
    for (const flags of [
      { enabled: false },
      { ng: false },
      { gatheringEnabled: false }
    ]) {
      const { cron, schedulePendingSplitAdjustments } = build(flags);
      await cron.recoverPendingSplitAdjustments();
      expect(schedulePendingSplitAdjustments).not.toHaveBeenCalled();
    }
  });
});
