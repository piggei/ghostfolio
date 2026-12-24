import { mergeUserSettings } from '@ghostfolio/api/services/user/user-settings.helper';
import { UserSettings } from '@ghostfolio/common/interfaces';
import { permissions } from '@ghostfolio/common/permissions';
import {
  ImpersonationContext,
  RequestWithUser
} from '@ghostfolio/common/types';

import { UserController } from './user.controller';

jest.mock(
  '@ghostfolio/api/services/configuration/configuration.service',
  () => ({ ConfigurationService: class {} })
);
jest.mock('@ghostfolio/api/services/property/property.service', () => ({
  PropertyService: class {}
}));
jest.mock('@ghostfolio/api/services/user/user.service', () => ({
  UserService: class {}
}));

describe('User controller Spookyfolio settings', () => {
  const context = { isActive: false } as ImpersonationContext;

  function setup({
    ng = true,
    allowed = true,
    previous = {} as UserSettings
  } = {}) {
    const request = {
      user: {
        id: 'owner',
        role: 'USER',
        permissions: allowed ? [permissions.updateUserSettings] : [],
        settings: { settings: previous }
      }
    } as unknown as RequestWithUser;
    const updateUserSetting = jest.fn(({ data }) =>
      Promise.resolve(mergeUserSettings(previous, data))
    );
    const controller = new UserController(
      { get: (key: string) => key === 'GHOSTFOLIO_NG' && ng } as never,
      undefined,
      undefined,
      request,
      { updateUserSetting } as never
    );
    return { controller, updateUserSetting };
  }

  it.each(['showPnl', 'showTargets'] as const)(
    'preserves the other preference and unrelated settings when updating %s',
    async (key) => {
      const previous: UserSettings = {
        locale: 'it-IT',
        spookyfolio: { showPnl: false, showTargets: false }
      };
      const { controller, updateUserSetting } = setup({ previous });
      const saved = await controller.updateUserSetting(
        { spookyfolio: { [key]: true } },
        context
      );
      expect(saved).toEqual({
        locale: 'it-IT',
        spookyfolio: { showPnl: false, showTargets: false, [key]: true }
      });
      expect(previous.spookyfolio).toEqual({
        showPnl: false,
        showTargets: false
      });
      expect(updateUserSetting).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'owner',
          emitPortfolioChangedEvent: false
        })
      );
    }
  );

  it('stores explicit false values for a previously unconfigured user', async () => {
    const { controller } = setup();
    expect(
      await controller.updateUserSetting(
        { spookyfolio: { showPnl: false, showTargets: false } },
        context
      )
    ).toEqual({ spookyfolio: { showPnl: false, showTargets: false } });
  });

  it('preserves preferences on unrelated settings updates even outside NG', async () => {
    const previous: UserSettings = {
      spookyfolio: { showPnl: false, showTargets: true }
    };
    const { controller } = setup({ ng: false, previous });
    expect(
      await controller.updateUserSetting({ locale: 'en-US' }, context)
    ).toEqual({ ...previous, locale: 'en-US' });
  });

  it.each([
    { ng: false, allowed: true, isActive: false, status: 400 },
    { ng: true, allowed: false, isActive: false, status: 403 },
    { ng: true, allowed: true, isActive: true, status: 403 }
  ])(
    'rejects unauthorized updates: %p',
    async ({ ng, allowed, isActive, status }) => {
      const { controller, updateUserSetting } = setup({ ng, allowed });
      await expect(
        controller.updateUserSetting({ spookyfolio: { showPnl: false } }, {
          isActive
        } as ImpersonationContext)
      ).rejects.toMatchObject({ status });
      expect(updateUserSetting).not.toHaveBeenCalled();
    }
  );
});
