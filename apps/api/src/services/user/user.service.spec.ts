import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { I18nService } from '@ghostfolio/api/services/i18n/i18n.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { SubscriptionService } from '@ghostfolio/api/services/subscription/subscription.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { PROPERTY_IS_READ_ONLY_MODE } from '@ghostfolio/common/config';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { permissions } from '@ghostfolio/common/permissions';
import { UserWithSettings } from '@ghostfolio/common/types';

import { EventEmitter2 } from '@nestjs/event-emitter';
import { ThrottlerStorage } from '@nestjs/throttler';
import { Role } from '@prisma/client';

import { UserService } from './user.service';

describe('UserService', () => {
  let service: UserService;

  beforeEach(() => {
    const configurationService = {
      get: jest.fn((key: string) => {
        if (key === 'ENABLE_FEATURE_SUBSCRIPTION') {
          return true;
        }

        return undefined;
      })
    } as unknown as ConfigurationService;

    const prismaService = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          _count: { activities: 0 },
          accessToken: null,
          accounts: [],
          analytics: null,
          authChallenge: null,
          createdAt: new Date('2025-12-16T00:00:00.000Z'),
          id: 'user-123',
          provider: 'GOOGLE',
          role: 'USER',
          settings: null,
          subscriptions: [],
          thirdPartyId: null,
          updatedAt: new Date('2025-12-16T00:00:00.000Z')
        })
      }
    } as unknown as PrismaService;

    const subscription: UserWithSettings['subscription'] = {
      expiresAt: new Date('2026-12-17T09:13:00.000Z'),
      offer: {
        coupon: 12,
        couponId: 'coupon_renewal',
        durationExtension: '90 days',
        expiresAt: new Date('2026-12-25T11:59:59.999Z'),
        isRenewal: true,
        label: 'Renewal',
        price: 48,
        priceId: 'price_default'
      },
      type: SubscriptionType.Premium
    };

    const subscriptionService = {
      getSubscription: jest.fn().mockResolvedValue(subscription)
    } as unknown as SubscriptionService;

    service = new UserService(
      {} as ActivitiesService,
      configurationService,
      {} as EventEmitter2,
      {} as I18nService,
      prismaService,
      {} as PropertyService,
      subscriptionService,
      {} as TagService,
      {} as ThrottlerStorage
    );
  });

  describe('user', () => {
    it('removes the coupon, the coupon ID, the duration extension, the expiry date and the label from the offer of a Premium user', async () => {
      const user = await service.user({ id: 'user-123' });

      expect(user?.subscription?.type).toBe(SubscriptionType.Premium);
      expect(user?.subscription?.offer).toEqual({
        isRenewal: true,
        price: 48,
        priceId: 'price_default'
      });
    });
  });
});

describe('UserService NG Scratchpad permissions', () => {
  function createService({
    role = Role.USER,
    experimental,
    subscriptionType,
    readOnlyEnabled = false,
    readOnly = false
  }: {
    role?: Role;
    experimental?: boolean;
    subscriptionType?: SubscriptionType;
    readOnlyEnabled?: boolean;
    readOnly?: boolean;
  } = {}) {
    const settings =
      experimental === undefined
        ? {}
        : { isExperimentalFeatures: experimental };

    const configurationService = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'ENABLE_FEATURE_SUBSCRIPTION':
            return subscriptionType !== undefined;
          case 'ENABLE_FEATURE_READ_ONLY_MODE':
            return readOnlyEnabled;
          default:
            return undefined;
        }
      })
    } as unknown as ConfigurationService;

    const prismaService = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          _count: { activities: 0 },
          accessToken: null,
          accounts: [],
          analytics: null,
          authChallenge: null,
          createdAt: new Date('2025-12-16T00:00:00.000Z'),
          id: 'scratchpad-user',
          provider: 'ANONYMOUS',
          role,
          settings: {
            settings,
            updatedAt: new Date(),
            userId: 'scratchpad-user'
          },
          subscriptions: [],
          thirdPartyId: null,
          updatedAt: new Date()
        })
      }
    } as unknown as PrismaService;

    const propertyService = {
      getByKey: jest.fn((key: string) => {
        return Promise.resolve(
          key === PROPERTY_IS_READ_ONLY_MODE ? readOnly : undefined
        );
      })
    } as unknown as PropertyService;

    const subscriptionService = {
      getSubscription: jest.fn().mockResolvedValue({
        type: subscriptionType
      })
    } as unknown as SubscriptionService;

    return new UserService(
      {} as ActivitiesService,
      configurationService,
      {} as EventEmitter2,
      {} as I18nService,
      prismaService,
      propertyService,
      subscriptionService,
      {} as TagService,
      {} as ThrottlerStorage
    );
  }

  async function expectScratchpadPermissions(
    service: UserService,
    canRead: boolean,
    canWrite: boolean
  ) {
    const user = await service.user({
      id: 'scratchpad-user'
    });

    expect(user).not.toBeNull();

    expect(user?.permissions.includes(permissions.readScratchpad)).toBe(
      canRead
    );

    expect(user?.permissions.includes(permissions.updateScratchpad)).toBe(
      canWrite
    );
  }

  describe.each([Role.ADMIN, Role.USER])('%s', (role) => {
    it.each([undefined, false, true])(
      'allows Scratchpad with legacy experimental setting %s',
      async (experimental) => {
        await expectScratchpadPermissions(
          createService({ role, experimental }),
          true,
          true
        );
      }
    );
  });

  describe.each([Role.DEMO, Role.INACTIVE])('%s', (role) => {
    it.each([undefined, false, true])(
      'denies Scratchpad with legacy experimental setting %s',
      async (experimental) => {
        await expectScratchpadPermissions(
          createService({ role, experimental }),
          false,
          false
        );
      }
    );
  });

  it('preserves Basic subscription write restrictions', async () => {
    await expectScratchpadPermissions(
      createService({
        experimental: false,
        subscriptionType: SubscriptionType.Basic
      }),
      true,
      false
    );
  });

  it('allows Premium Scratchpad without experimental features', async () => {
    await expectScratchpadPermissions(
      createService({
        experimental: false,
        subscriptionType: SubscriptionType.Premium
      }),
      true,
      true
    );
  });

  it('preserves active read-only restrictions', async () => {
    await expectScratchpadPermissions(
      createService({
        experimental: false,
        readOnlyEnabled: true,
        readOnly: true
      }),
      true,
      false
    );
  });

  it('allows writing when read-only mode is inactive', async () => {
    await expectScratchpadPermissions(
      createService({
        experimental: false,
        readOnlyEnabled: true,
        readOnly: false
      }),
      true,
      true
    );
  });
});
