import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import { UpdateUserSettingDto } from '@ghostfolio/common/dtos';
import { UserSettings } from '@ghostfolio/common/interfaces';
import { permissions } from '@ghostfolio/common/permissions';
import type {
  ImpersonationContext,
  RequestWithUser
} from '@ghostfolio/common/types';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { StatusCodes } from 'http-status-codes';

import { UserController } from './user.controller';

describe('UserController benchmark comparison settings', () => {
  const updateUserSetting = jest.fn();
  let ngEnabled = false;

  function createController({
    settings = {},
    role = 'USER',
    grantedPermissions = [permissions.updateUserSettings]
  }: {
    settings?: UserSettings;
    role?: string;
    grantedPermissions?: string[];
  } = {}) {
    const request = {
      user: {
        id: 'benchmark-test-user',
        role,
        permissions: grantedPermissions,
        settings: { settings }
      }
    } as unknown as RequestWithUser;

    const userService = {
      updateUserSetting
    } as unknown as UserService;

    return new UserController(
      { get: () => ngEnabled } as unknown as ConfigurationService,
      {} as JwtService,
      {} as PropertyService,
      request,
      userService
    );
  }

  async function update(
    controller: UserController,
    data: UpdateUserSettingDto,
    isActive = false
  ) {
    return controller.updateUserSetting(data, {
      isActive
    } as ImpersonationContext);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    ngEnabled = false;
    updateUserSetting.mockResolvedValue({});
  });

  it.each(['ACTIVITY_MATCHED_ROI', 'ACTIVITY_MATCHED_ROAI'] as const)(
    'preserves %s without experimental features',
    async (mode) => {
      const controller = createController();

      await update(controller, { benchmarkComparisonMode: mode });

      expect(updateUserSetting).toHaveBeenCalledWith({
        emitPortfolioChangedEvent: false,
        userId: 'benchmark-test-user',
        userSettings: {
          benchmarkComparisonMode: mode
        }
      });
    }
  );

  it('preserves financial and AI settings when a legacy client disables experimental features', async () => {
    const settings: UserSettings = {
      benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROI',
      performanceCalculationType: PerformanceCalculationType.TWR,
      isGhostfolioAiEnabled: true
    };
    const controller = createController({
      settings: { ...settings, isExperimentalFeatures: true }
    });

    await update(controller, { isExperimentalFeatures: false });

    expect(updateUserSetting).toHaveBeenCalledWith({
      emitPortfolioChangedEvent: false,
      userId: 'benchmark-test-user',
      userSettings: settings
    });
  });

  it('retains the selected mode without the legacy flag', async () => {
    const controller = createController();
    await update(controller, {
      benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROAI'
    });

    expect(updateUserSetting).toHaveBeenCalledWith({
      emitPortfolioChangedEvent: false,
      userId: 'benchmark-test-user',
      userSettings: {
        benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROAI'
      }
    });
  });

  it('preserves financial preferences when hiding dashboard components', async () => {
    const settings: UserSettings = {
      benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROAI',
      performanceCalculationType: PerformanceCalculationType.ROAI,
      isGhostfolioAiEnabled: true
    };
    const controller = createController({ settings });

    await update(controller, {
      hideOverviewHoldings: true,
      hidePnlCalendar: true
    });

    expect(updateUserSetting).toHaveBeenCalledWith({
      emitPortfolioChangedEvent: false,
      userId: 'benchmark-test-user',
      userSettings: {
        ...settings,
        hideOverviewHoldings: true,
        hidePnlCalendar: true
      }
    });
  });

  it.each(['hideOverviewHoldings', 'hidePnlCalendar'] as const)(
    'restores the visible default when disabling %s',
    async (key) => {
      const otherKey =
        key === 'hideOverviewHoldings'
          ? 'hidePnlCalendar'
          : 'hideOverviewHoldings';

      const controller = createController({
        settings: {
          hideOverviewHoldings: true,
          hidePnlCalendar: true
        }
      });

      await update(controller, { [key]: false });

      expect(updateUserSetting).toHaveBeenCalledWith({
        emitPortfolioChangedEvent: false,
        userId: 'benchmark-test-user',
        userSettings: { [otherKey]: true }
      });
    }
  );

  it('allows personal dashboard preferences during impersonation', async () => {
    const controller = createController();

    await update(controller, { hidePnlCalendar: true }, true);

    expect(updateUserSetting).toHaveBeenCalledWith({
      emitPortfolioChangedEvent: false,
      userId: 'benchmark-test-user',
      userSettings: { hidePnlCalendar: true }
    });
  });

  it('rejects dashboard preference updates without permission', async () => {
    const controller = createController({ grantedPermissions: [] });

    await expect(
      update(controller, { hidePnlCalendar: true })
    ).rejects.toMatchObject({ status: StatusCodes.FORBIDDEN });

    expect(updateUserSetting).not.toHaveBeenCalled();
  });

  it('rejects updates without permission', async () => {
    const controller = createController({
      grantedPermissions: []
    });

    await expect(
      update(controller, {
        benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROI'
      })
    ).rejects.toMatchObject({
      status: StatusCodes.FORBIDDEN
    });

    expect(updateUserSetting).not.toHaveBeenCalled();
  });

  it('does not grant the DEMO exception to benchmark comparison mode', async () => {
    const controller = createController({
      role: 'DEMO',
      grantedPermissions: []
    });

    await expect(
      update(controller, {
        benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROAI'
      })
    ).rejects.toBeInstanceOf(HttpException);

    expect(updateUserSetting).not.toHaveBeenCalled();
  });

  it('allows the authenticated user to change the mode during impersonation', async () => {
    const controller = createController({
      settings: { isExperimentalFeatures: true }
    });

    await update(
      controller,
      { benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROI' },
      true
    );

    expect(updateUserSetting).toHaveBeenCalledWith(
      expect.objectContaining({
        userSettings: expect.objectContaining({
          benchmarkComparisonMode: 'ACTIVITY_MATCHED_ROI'
        })
      })
    );
  });

  it('rejects portfolio settings during impersonation', async () => {
    const controller = createController();

    await expect(
      update(controller, { baseCurrency: 'USD' }, true)
    ).rejects.toBeInstanceOf(HttpException);

    expect(updateUserSetting).not.toHaveBeenCalled();
  });

  it.each(['ACTIVITY_MATCHED_MWR', 'ACTIVITY_MATCHED_TWR'] as const)(
    'requires Ghostfolio-NG to save %s',
    async (mode) => {
      const controller = createController();
      await expect(
        update(controller, { benchmarkComparisonMode: mode })
      ).rejects.toThrow('Benchmark method requires Ghostfolio-NG');
      expect(updateUserSetting).not.toHaveBeenCalled();
      ngEnabled = true;
      await update(controller, { benchmarkComparisonMode: mode });
      expect(updateUserSetting).toHaveBeenCalledWith(
        expect.objectContaining({
          userSettings: {
            benchmarkComparisonMode: mode
          }
        })
      );
    }
  );
});
