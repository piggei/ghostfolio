import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { WHERE_ACTIVITY_NOT_DRAFT } from '@ghostfolio/api/helper/activity.helper';
import { parseRequiredDate } from '@ghostfolio/api/helper/date.test-utils';
import { AccountBalanceService } from '@ghostfolio/api/services/account-balance/account-balance.service';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { AssetProfileSplitService } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import {
  ImportProfileBasis,
  MarketDataService
} from '@ghostfolio/api/services/market-data/market-data.service';
import {
  activityDummyData,
  assetProfileDummyData
} from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator-test-utils';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { getIntervalFromDateRange } from '@ghostfolio/common/calculation-helper';
import {
  GATHER_ASSET_PROFILE_COOLDOWN_IN_MS,
  GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
  INVESTMENT_ACTIVITY_TYPES,
  NON_INVESTMENT_ACTIVITY_TYPES
} from '@ghostfolio/common/config';
import {
  getAssetProfileIdentifier,
  parseDate
} from '@ghostfolio/common/helper';
import { Activity, Filter } from '@ghostfolio/common/interfaces';
import { AccountWithBalance, DateRange } from '@ghostfolio/common/types';

import { ConflictException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AssetClass,
  AssetProfileSplit,
  AssetSubClass,
  DataSource,
  Prisma,
  Type as ActivityType
} from '@prisma/client';
import { Big } from 'big.js';
import { isUUID } from 'class-validator';
import { endOfDay } from 'date-fns';

import { ActivitiesService } from './activities.service';

describe('ActivitiesService', () => {
  let activitiesService: ActivitiesService;
  let getSplitsByUserId: jest.Mock;
  let accountService: { getCashDetails: jest.Mock };

  beforeEach(() => {
    getSplitsByUserId = jest.fn().mockResolvedValue([]);
    accountService = { getCashDetails: jest.fn() };

    activitiesService = createActivitiesService({
      accountService: accountService as unknown as AccountService,
      assetProfileSplitService: {
        getSplitsByUserId
      } as unknown as AssetProfileSplitService
    });
  });

  describe('coordinated post-commit activity cleanup', () => {
    const userId = 'cleanup-user';
    const profile = {
      id: 'cleanup-profile',
      dataSource: DataSource.YAHOO,
      symbol: 'REV-CLEANUP',
      activitiesCount: 0,
      watchedByCount: 0
    };

    it('returns the committed deletion and still notifies when profile cleanup fails', async () => {
      const order = { id: 'order', userId, symbolProfileId: profile.id };
      const deleteOrder = jest.fn().mockResolvedValue(order);
      const cleanup = jest
        .fn()
        .mockRejectedValue(new Error('synthetic cleanup outage'));
      const emitAsync = jest.fn().mockResolvedValue([]);
      const service = createActivitiesService({
        prismaService: { order: { delete: deleteOrder } } as never,
        symbolProfileService: {
          getSymbolProfilesByIds: jest.fn().mockResolvedValue([profile])
        } as never,
        marketDataService: {
          isSplitCoordinationEnabled: true,
          deleteCoordinatedProfileData: cleanup
        } as never,
        eventEmitter: { emitAsync } as never
      });
      await expect(service.deleteActivity({ id: order.id })).resolves.toBe(
        order
      );
      expect(cleanup).toHaveBeenCalledWith({
        identifier: { dataSource: profile.dataSource, symbol: profile.symbol },
        expectedProfileId: profile.id
      });
      expect(deleteOrder.mock.invocationCallOrder[0]).toBeLessThan(
        cleanup.mock.invocationCallOrder[0]
      );
      expect(emitAsync).toHaveBeenCalledTimes(1);
    });

    it('continues independent batch cleanup and returns the committed count', async () => {
      const other = {
        ...profile,
        id: 'cleanup-other',
        symbol: 'REV-CLEANUP-OTHER'
      };
      const cleanup = jest
        .fn()
        .mockRejectedValueOnce(new Error('synthetic cleanup outage'))
        .mockResolvedValueOnce(false);
      const deleteMany = jest.fn().mockResolvedValue({ count: 2 });
      const emitAsync = jest.fn().mockResolvedValue([]);
      const service = createActivitiesService({
        prismaService: {
          order: {
            findMany: jest
              .fn()
              .mockResolvedValue(
                [profile, other].map(({ id }) => ({ symbolProfileId: id }))
              ),
            deleteMany
          }
        } as never,
        symbolProfileService: {
          getSymbolProfilesByIds: jest.fn().mockResolvedValue([profile, other])
        } as never,
        marketDataService: {
          isSplitCoordinationEnabled: true,
          deleteCoordinatedProfileData: cleanup
        } as never,
        eventEmitter: { emitAsync } as never
      });
      await expect(service.deleteActivities({ userId })).resolves.toBe(2);
      expect(cleanup).toHaveBeenCalledTimes(2);
      expect(
        cleanup.mock.calls.map(([args]) => args.expectedProfileId)
      ).toEqual([profile.id, other.id]);
      expect(deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        cleanup.mock.invocationCallOrder[0]
      );
      expect(emitAsync).toHaveBeenCalledTimes(1);
    });
  });

  describe('coordinated imported activities', () => {
    const basis: ImportProfileBasis = {
      dataSource: DataSource.MANUAL,
      symbol: 'GF_COPX',
      profileId: 'selected-profile',
      generation: null,
      seriesGeneration: null,
      pending: false,
      profileCurrency: 'USD',
      profileIsin: null,
      profileName: 'Synthetic asset',
      profileUserId: null
    };
    function setup() {
      const profile = {
        id: basis.profileId,
        dataSource: basis.dataSource,
        symbol: basis.symbol,
        currency: 'USD',
        userId: null
      };
      const create = jest.fn().mockResolvedValue({
        userId: 'user-id',
        symbolProfileId: profile.id,
        SymbolProfile: profile
      });
      const tx = { order: { create } };
      const lockImportedProfiles = jest
        .fn()
        .mockResolvedValue(
          new Map([[getAssetProfileIdentifier(basis), profile]])
        );
      const captureImportProfileBases = jest.fn().mockResolvedValue([basis]);
      const synchronizeOrder = jest.fn();
      const runInAccounts = jest.fn(async (_scope, write) => write(tx));
      const service = createActivitiesService({
        marketDataService: {
          isSplitCoordinationEnabled: true,
          lockImportedProfiles,
          captureImportProfileBases
        } as unknown as MarketDataService,
        cashManagementService: {
          runInAccounts,
          synchronizeOrder
        } as unknown as CashManagementService,
        dataGatheringService: {
          addJobToQueue: jest.fn()
        } as unknown as DataGatheringService,
        eventEmitter: {
          emit: jest.fn(),
          emitAsync: jest.fn().mockResolvedValue([])
        } as unknown as EventEmitter2,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });
      const input: Parameters<ActivitiesService['createActivity']>[0] = {
        accountId: 'account-id',
        currency: 'USD',
        date: parseRequiredDate('2026-10-01'),
        fee: 0,
        quantity: 1,
        type: 'BUY',
        unitPrice: 100,
        userId: 'user-id',
        user: { connect: { id: 'user-id' } },
        SymbolProfile: {
          connectOrCreate: {
            create: {
              dataSource: basis.dataSource,
              symbol: basis.symbol,
              currency: 'USD'
            },
            where: {
              dataSource_symbol: {
                dataSource: basis.dataSource,
                symbol: basis.symbol
              }
            }
          }
        },
        expectedImportProfile: basis
      };
      return {
        service,
        input,
        create,
        tx,
        lockImportedProfiles,
        captureImportProfileBases,
        runInAccounts,
        synchronizeOrder
      };
    }

    it('connects a selected MANUAL clone by persistent id inside the cash transaction', async () => {
      const {
        service,
        input,
        create,
        tx,
        lockImportedProfiles,
        captureImportProfileBases,
        synchronizeOrder
      } = setup();
      const activity = await service.createActivity(input);
      expect(lockImportedProfiles).toHaveBeenCalledWith(tx, [basis], 'user-id');
      expect(create.mock.calls[0][0].data.SymbolProfile).toEqual({
        connect: { id: basis.profileId }
      });
      expect(create.mock.calls[0][0].data).not.toHaveProperty('currency');
      expect(synchronizeOrder.mock.calls[0][0]).toBe(tx);
      expect(lockImportedProfiles.mock.invocationCallOrder[0]).toBeLessThan(
        create.mock.invocationCallOrder[0]
      );
      expect(create.mock.invocationCallOrder[0]).toBeLessThan(
        synchronizeOrder.mock.invocationCallOrder[0]
      );
      expect(captureImportProfileBases).toHaveBeenCalledWith(
        [{ dataSource: basis.dataSource, symbol: basis.symbol }],
        tx
      );
      expect(activity.importedProfileBasis).toEqual(basis);
    });

    it('rejects a stale selection before creating either an order or a cash event', async () => {
      const { service, input, create, lockImportedProfiles, synchronizeOrder } =
        setup();
      lockImportedProfiles.mockRejectedValue(
        new ConflictException('superseded profile')
      );
      await expect(service.createActivity(input)).rejects.toThrow(
        'superseded profile'
      );
      expect(create).not.toHaveBeenCalled();
      expect(synchronizeOrder).not.toHaveBeenCalled();
    });

    it('creates an intentional MANUAL destination for a non-investment provider-labelled activity', async () => {
      const {
        service,
        input,
        create,
        tx,
        lockImportedProfiles,
        captureImportProfileBases
      } = setup();
      const source = { dataSource: DataSource.YAHOO, symbol: 'AAPL' };
      input.type = 'FEE';
      input.expectedImportProfile = { ...basis, ...source };
      input.SymbolProfile.connectOrCreate = {
        create: { ...source, currency: 'USD' },
        where: { dataSource_symbol: source }
      };
      let destination: ImportProfileBasis;
      captureImportProfileBases.mockImplementation(
        async (identifiers, transaction) => {
          if (!transaction) {
            destination = {
              ...basis,
              ...identifiers[0],
              profileId: null,
              profileCurrency: null,
              profileName: null,
              profileUserId: null
            };
            return [destination];
          }
          return [
            {
              ...destination,
              profileId: 'new-profile',
              profileCurrency: 'USD',
              profileName: 'AAPL',
              profileUserId: 'user-id'
            }
          ];
        }
      );
      lockImportedProfiles.mockImplementation(
        async (_transaction, [selected]) =>
          new Map([[getAssetProfileIdentifier(selected), null]])
      );
      create.mockImplementation(async ({ data }) => ({
        userId: 'user-id',
        symbolProfileId: 'new-profile',
        SymbolProfile: { ...data.SymbolProfile.create, id: 'new-profile' }
      }));
      const result = await service.createActivity(input);
      const connection = create.mock.calls[0][0].data.SymbolProfile;
      expect(connection).not.toHaveProperty('connect');
      expect(connection.create.dataSource).toBe(DataSource.MANUAL);
      expect(isUUID(connection.create.symbol)).toBe(true);
      expect(lockImportedProfiles).toHaveBeenCalledWith(
        tx,
        [
          expect.objectContaining({
            dataSource: DataSource.MANUAL,
            profileId: null
          })
        ],
        'user-id'
      );
      expect(result.importedProfileBasis.profileId).toBe('new-profile');
    });
  });

  describe('createActivity', () => {
    it('creates a custom asset profile with a UUID if no asset profile exists for a symbol with the prefix', async () => {
      const assetProfile = await getCreatedAssetProfile({ symbol: 'GF_COPX' });

      expect(isUUID(assetProfile.symbol)).toBe(true);
      expect(assetProfile.name).toBe('GF_COPX');
    });

    it('connects to the existing asset profile of a symbol with the prefix', async () => {
      const assetProfile = await getCreatedAssetProfile({
        existingAssetProfile: { id: 'asset-profile-id' },
        symbol: 'GF_COPX'
      });

      expect(assetProfile.symbol).toBe('GF_COPX');
    });

    it('creates a custom asset profile with the requested UUID if no asset profile exists', async () => {
      const symbol = '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b';

      const assetProfile = await getCreatedAssetProfile({ symbol });

      expect(assetProfile.symbol).toBe(symbol);
    });

    it.each([false, true])(
      'retains the completed asset profile job for the duration of the cooldown (coordinated=%s)',
      async (coordinated) => {
        const addJobToQueue = jest.fn();
        const create = jest.fn().mockResolvedValue({
          SymbolProfile: {
            id: 'profile-id',
            currency: 'USD',
            dataSource: DataSource.YAHOO,
            symbol: 'VT'
          },
          userId: 'user-id'
        });
        if (coordinated)
          addJobToQueue.mockRejectedValue(
            new Error('queue unavailable after commit')
          );

        const service = createActivitiesService({
          marketDataService: {
            isSplitCoordinationEnabled: coordinated
          } as MarketDataService,
          dataGatheringService: {
            addJobToQueue
          } as unknown as DataGatheringService,
          eventEmitter: {
            emit: jest.fn(),
            emitAsync: jest.fn().mockResolvedValue([])
          } as unknown as EventEmitter2,
          prismaService: {
            order: {
              create
            },
            symbolProfile: { findUnique: jest.fn().mockResolvedValue(null) }
          } as unknown as PrismaService,
          tagService: { validateTagIds: jest.fn() } as unknown as TagService
        });

        await service.createActivity({
          currency: 'USD',
          date: parseRequiredDate('2026-10-01'),
          fee: 0,
          quantity: 1,
          SymbolProfile: {
            connectOrCreate: {
              create: {
                currency: 'USD',
                dataSource: DataSource.YAHOO,
                symbol: 'VT'
              },
              where: {
                dataSource_symbol: {
                  dataSource: DataSource.YAHOO,
                  symbol: 'VT'
                }
              }
            }
          },
          type: 'BUY',
          unitPrice: 100,
          user: { connect: { id: 'user-id' } },
          userId: 'user-id'
        });

        if (coordinated) {
          expect(create.mock.invocationCallOrder[0]).toBeLessThan(
            addJobToQueue.mock.invocationCallOrder[0]
          );
          expect(addJobToQueue.mock.calls[0][0].data.expectedProfileId).toBe(
            'profile-id'
          );
        } else {
          expect(addJobToQueue.mock.invocationCallOrder[0]).toBeLessThan(
            create.mock.invocationCallOrder[0]
          );
        }
        expect(addJobToQueue).toHaveBeenCalledWith(
          expect.objectContaining({
            name: GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
            opts: expect.objectContaining({
              removeOnComplete: {
                age: GATHER_ASSET_PROFILE_COOLDOWN_IN_MS / 1000
              }
            })
          })
        );
      }
    );

    it('does not store the currency if it is the currency of the existing asset profile', async () => {
      const data = await getCreatedActivityData({
        assetProfile: { currency: 'USD' },
        currency: 'USD'
      });

      expect(data).not.toHaveProperty('currency');
    });

    it('stores the currency if it is not the currency of the existing asset profile', async () => {
      const data = await getCreatedActivityData({
        assetProfile: { currency: 'USD' },
        currency: 'EUR'
      });

      expect(data.currency).toBe('EUR');
    });

    it('does not store the currency if it is the currency of a new custom asset profile', async () => {
      const data = await getCreatedActivityData({
        currency: 'USD',
        dataSource: DataSource.MANUAL
      });

      expect(data).not.toHaveProperty('currency');
    });

    it('does not store the currency if it is the currency of the existing custom asset profile (clone)', async () => {
      const data = await getCreatedActivityData({
        assetProfile: { currency: 'EUR', id: 'asset-profile-id' },
        currency: 'EUR',
        dataSource: DataSource.MANUAL,
        symbol: 'GF_COPX'
      });

      expect(data).not.toHaveProperty('currency');
    });

    it('does not store the currency if it is the currency of a new asset profile of a data provider', async () => {
      const data = await getCreatedActivityData({ currency: 'USD' });

      expect(data).not.toHaveProperty('currency');
    });

    it('stores the currency if it is not the currency of a new asset profile of a data provider', async () => {
      const data = await getCreatedActivityData({ currency: 'EUR' });

      expect(data.currency).toBe('EUR');
    });

    it('compares the currency with the asset profile which the activity connects to', async () => {
      const data = await getCreatedActivityData({
        currency: 'USD',
        findUnique: jest.fn(({ where }: Prisma.SymbolProfileFindUniqueArgs) => {
          return where.dataSource_symbol?.dataSource === DataSource.MANUAL
            ? null
            : { currency: 'EUR' };
        }),
        type: ActivityType.FEE
      });

      expect(data).not.toHaveProperty('currency');
    });

    async function getCreatedActivityData({
      assetProfile,
      currency,
      dataSource = DataSource.YAHOO,
      findUnique = jest.fn().mockResolvedValue(assetProfile ?? null),
      symbol = 'VT',
      type = ActivityType.BUY
    }: {
      assetProfile?: { currency: string; id?: string };
      currency: string;
      dataSource?: DataSource;
      findUnique?: jest.Mock;
      symbol?: string;
      type?: ActivityType;
    }) {
      const create = jest.fn(({ data }: Prisma.OrderCreateArgs) => {
        return {
          ...data,
          SymbolProfile: data.SymbolProfile?.connectOrCreate?.create
        };
      });

      const service = createActivitiesService({
        dataGatheringService: {
          addJobToQueue: jest.fn()
        } as unknown as DataGatheringService,
        eventEmitter: {
          emit: jest.fn(),
          emitAsync: jest.fn().mockResolvedValue([])
        } as unknown as EventEmitter2,
        prismaService: {
          order: { create },
          symbolProfile: { findUnique }
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await service.createActivity({
        currency,
        type,
        date: parseRequiredDate('2026-10-01'),
        fee: 0,
        quantity: 1,
        SymbolProfile: {
          connectOrCreate: {
            create: { dataSource, symbol, currency: 'USD' },
            where: { dataSource_symbol: { dataSource, symbol } }
          }
        },
        unitPrice: 100,
        user: { connect: { id: 'user-id' } },
        userId: 'user-id'
      });

      return create.mock.calls[0][0].data;
    }

    it.each([
      {
        expectedAmount: -210,
        fee: 3,
        quantity: 2,
        tax: 7,
        type: 'BUY' as ActivityType,
        unitPrice: 100
      },
      {
        expectedAmount: 190,
        fee: 3,
        quantity: 2,
        tax: 7,
        type: 'SELL' as ActivityType,
        unitPrice: 100
      },
      {
        expectedAmount: 40,
        fee: 0,
        quantity: 10,
        tax: 10,
        type: 'DIVIDEND' as ActivityType,
        unitPrice: 5
      },
      {
        expectedAmount: 40,
        fee: 0,
        quantity: 1,
        tax: 10,
        type: 'INTEREST' as ActivityType,
        unitPrice: 50
      }
    ])(
      'updates the account balance including tax for $type activities',
      async ({ expectedAmount, fee, quantity, tax, type, unitPrice }) => {
        const updateAccountBalance = jest.fn();
        const create = jest.fn(({ data }: Prisma.OrderCreateArgs) => {
          return {
            ...data,
            SymbolProfile: data.SymbolProfile.connectOrCreate.create,
            userId: 'user-id'
          };
        });

        const service = new ActivitiesService(
          null,
          {
            updateAccountBalance
          } as unknown as AccountService,
          null,
          null,
          {
            addJobToQueue: jest.fn()
          } as unknown as DataGatheringService,
          null,
          {
            emit: jest.fn(),
            emitAsync: jest.fn().mockResolvedValue([])
          } as unknown as EventEmitter2,
          null,
          null,
          {
            order: { create },
            symbolProfile: {
              findUnique: jest.fn().mockResolvedValue(null)
            }
          } as unknown as PrismaService,
          null,
          {
            validateTagIds: jest.fn()
          } as unknown as TagService
        );

        await service.createActivity({
          accountId: 'account-id',
          currency: 'USD',
          date: parseDate('2026-10-19'),
          fee,
          quantity,
          tax,
          type,
          unitPrice,
          SymbolProfile: {
            connectOrCreate: {
              create: {
                currency: 'USD',
                dataSource: DataSource.YAHOO,
                name: 'Tax Test',
                symbol: 'TAX_TEST'
              },
              where: {
                dataSource_symbol: {
                  dataSource: DataSource.YAHOO,
                  symbol: 'TAX_TEST'
                }
              }
            }
          },
          updateAccountBalance: true,
          user: { connect: { id: 'user-id' } },
          userId: 'user-id'
        });

        expect(updateAccountBalance).toHaveBeenCalledTimes(1);
        expect(updateAccountBalance).toHaveBeenCalledWith({
          accountId: 'account-id',
          amount: expectedAmount,
          currency: 'USD',
          date: parseDate('2026-10-19'),
          userId: 'user-id'
        });
      }
    );

    async function getCreatedAssetProfile({
      existingAssetProfile,
      symbol
    }: {
      existingAssetProfile?: { id: string };
      symbol: string;
    }) {
      const create = jest.fn(({ data }: Prisma.OrderCreateArgs) => {
        return {
          ...data,
          SymbolProfile: data.SymbolProfile?.connectOrCreate?.create
        };
      });

      const service = createActivitiesService({
        eventEmitter: {
          emit: jest.fn(),
          emitAsync: jest.fn().mockResolvedValue([])
        } as unknown as EventEmitter2,
        prismaService: {
          order: { create },
          symbolProfile: {
            findUnique: jest
              .fn()
              .mockResolvedValue(existingAssetProfile ?? null)
          }
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await service.createActivity({
        currency: 'USD',
        date: parseRequiredDate('2024-01-01'),
        fee: 0,
        quantity: 1,
        SymbolProfile: {
          connectOrCreate: {
            create: { symbol, currency: 'USD', dataSource: DataSource.MANUAL },
            where: {
              dataSource_symbol: { symbol, dataSource: DataSource.MANUAL }
            }
          }
        },
        type: 'BUY',
        unitPrice: 100,
        user: { connect: { id: 'user-id' } },
        userId: 'user-id'
      });

      const connectOrCreate =
        create.mock.calls[0][0].data.SymbolProfile?.connectOrCreate;

      if (!connectOrCreate) {
        throw new Error('Expected SymbolProfile.connectOrCreate');
      }

      const { create: assetProfile, where } = connectOrCreate;

      expect(where.dataSource_symbol).toEqual({
        dataSource: DataSource.MANUAL,
        symbol: assetProfile.symbol
      });

      return assetProfile;
    }
  });

  describe('getActivities', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('returns the activities with the asset profile but without the relation to the symbol profile', async () => {
      const assetProfile = {
        ...assetProfileDummyData,
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        name: 'Apple Inc.',
        symbol: 'AAPL'
      };

      const findMany = jest.fn().mockResolvedValue([
        {
          ...activityDummyData,
          account: null,
          currency: 'USD',
          date: parseDate('2021-01-01'),
          fee: 1,
          id: 'activity-id',
          quantity: 10,
          SymbolProfile: {
            currency: 'USD',
            dataSource: DataSource.YAHOO,
            symbol: 'AAPL'
          },
          tags: [],
          type: 'BUY',
          unitPrice: 100
        }
      ]);

      const service = createActivitiesService({
        exchangeRateDataService: {
          toFinancialCurrencyAtDate: jest.fn().mockResolvedValue(0)
        } as unknown as ExchangeRateDataService,
        prismaService: {
          order: {
            findMany,
            count: jest.fn().mockResolvedValue(1)
          }
        } as unknown as PrismaService,
        symbolProfileService: {
          getSymbolProfiles: jest
            .fn()
            .mockResolvedValue([
              { ...assetProfile, dataSource: DataSource.MANUAL },
              assetProfile
            ])
        } as unknown as SymbolProfileService
      });

      const { activities } = await service.getActivities({
        userCurrency: 'USD',
        userId: 'user-id'
      });

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            SymbolProfile: {
              select: { currency: true, dataSource: true, symbol: true }
            }
          })
        })
      );
      expect(activities).toHaveLength(1);
      expect(activities[0]).not.toHaveProperty('SymbolProfile');
      expect(activities[0].assetProfile).toBe(assetProfile);
    });

    it('converts tax to the asset profile and base currencies at the activity date', async () => {
      const date = parseDate('2024-05-15');
      const assetProfile = {
        ...assetProfileDummyData,
        currency: 'EUR',
        dataSource: DataSource.YAHOO,
        name: 'Tax Test',
        symbol: 'TAX'
      };

      const findMany = jest.fn().mockResolvedValue([
        {
          ...activityDummyData,
          account: null,
          currency: 'CHF',
          date,
          fee: 1,
          id: 'activity-id',
          quantity: 2,
          tax: 4,
          SymbolProfile: {
            currency: 'EUR',
            dataSource: DataSource.YAHOO,
            symbol: 'TAX'
          },
          tags: [],
          type: 'BUY',
          unitPrice: 100
        }
      ]);

      const toFinancialCurrencyAtDate = jest
        .fn()
        .mockResolvedValueOnce(11)
        .mockResolvedValueOnce(12)
        .mockResolvedValueOnce(21)
        .mockResolvedValueOnce(22)
        .mockResolvedValueOnce(31)
        .mockResolvedValueOnce(32);

      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        {
          toFinancialCurrencyAtDate
        } as unknown as ExchangeRateDataService,
        null,
        {
          order: {
            findMany,
            count: jest.fn().mockResolvedValue(1)
          }
        } as unknown as PrismaService,
        {
          getSymbolProfiles: jest.fn().mockResolvedValue([assetProfile])
        } as unknown as SymbolProfileService,
        null
      );

      const { activities } = await service.getActivities({
        userCurrency: 'USD',
        userId: 'user-id'
      });

      expect(activities[0]).toMatchObject({
        fee: 1,
        feeInAssetProfileCurrency: 11,
        feeInBaseCurrency: 12,
        tax: 4,
        taxInAssetProfileCurrency: 21,
        taxInBaseCurrency: 22,
        unitPriceInAssetProfileCurrency: 31,
        valueInBaseCurrency: 32
      });

      expect(toFinancialCurrencyAtDate).toHaveBeenNthCalledWith(
        3,
        4,
        'CHF',
        'EUR',
        date,
        undefined
      );
      expect(toFinancialCurrencyAtDate).toHaveBeenNthCalledWith(
        4,
        4,
        'CHF',
        'USD',
        date,
        undefined
      );
    });

    it('keeps converted fields undefined when exchange rate conversion fails', async () => {
      const assetProfile = createActivity({
        currency: 'USD',
        symbol: 'NVDA'
      }).assetProfile;
      const exchangeRateDataService = new ExchangeRateDataService(
        {} as DataProviderService,
        {} as MarketDataService,
        {} as PrismaService,
        {} as PropertyService
      );
      const symbolProfileService = new SymbolProfileService(
        {} as PrismaService
      );

      jest
        .spyOn(exchangeRateDataService, 'toCurrencyAtDate')
        .mockResolvedValue(undefined);
      jest
        .spyOn(symbolProfileService, 'getSymbolProfiles')
        .mockResolvedValue([assetProfile]);

      const service = createActivitiesService({
        exchangeRateDataService,
        symbolProfileService,
        prismaService: {
          order: {
            count: jest.fn().mockResolvedValue(1),
            findMany: jest.fn().mockResolvedValue([
              {
                currency: 'EUR',
                date: parseRequiredDate('2025-06-08'),
                fee: 5,
                id: 'order-1',
                quantity: 2,
                SymbolProfile: {
                  currency: 'USD',
                  dataSource: DataSource.YAHOO,
                  symbol: 'NVDA'
                },
                tags: [],
                type: 'BUY',
                unitPrice: 120
              }
            ])
          }
        } as unknown as PrismaService
      });

      const { activities } = await service.getActivities({
        userCurrency: 'IDR',
        userId: 'user-id'
      });

      expect(activities[0].feeInAssetProfileCurrency).toBeUndefined();
      expect(activities[0].feeInBaseCurrency).toBeUndefined();
      expect(activities[0].unitPriceInAssetProfileCurrency).toBeUndefined();
      expect(activities[0].valueInBaseCurrency).toBeUndefined();
    });

    it('excludes the activities of the start date of a date range', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(parseRequiredDate('2024-06-15').getTime());

      expect(await getDateConditions('ytd')).toEqual(
        expect.arrayContaining([
          { date: { gt: endOfDay(parseRequiredDate('2023-12-31')) } },
          { date: { lte: endOfDay(parseRequiredDate('2024-06-15')) } }
        ])
      );
    });

    it('keeps the start date of the date range max', async () => {
      expect(await getDateConditions('max')).toEqual(
        expect.arrayContaining([{ date: { gt: new Date(0) } }])
      );
    });

    async function getDateConditions(dateRange: DateRange) {
      const findMany = jest.fn().mockResolvedValue([]);

      const service = createActivitiesService({
        prismaService: {
          order: {
            findMany,
            count: jest.fn().mockResolvedValue(0)
          }
        } as unknown as PrismaService,
        symbolProfileService: {
          getSymbolProfiles: jest.fn().mockResolvedValue([])
        } as unknown as SymbolProfileService
      });

      const { endDate, startDate } = getIntervalFromDateRange({ dateRange });

      await service.getActivities({
        endDate,
        startDate,
        userCurrency: 'USD',
        userId: 'user-id'
      });

      return findMany.mock.calls[0][0].where.AND;
    }
  });

  describe('getActivitiesForPortfolioCalculator', () => {
    it('leaves an activity unchanged when no splits exist', async () => {
      const activity = createActivity({ symbol: 'AAPL' });

      const result = await getAdjustedActivity(activity, []);

      expect(result).toEqual(activity);
      expect(result).toBe(activity);
    });

    it.each([
      { denominator: 1, expectedPrice: 50, expectedQuantity: 20, numerator: 2 },
      {
        denominator: 10,
        expectedPrice: 1000,
        expectedQuantity: 1,
        numerator: 1
      }
    ])(
      'applies a $numerator:$denominator split to quantity and price',
      async ({ denominator, expectedPrice, expectedQuantity, numerator }) => {
        const result = await getAdjustedActivity(
          createActivity({ symbol: 'AAPL' }),
          [createSplit('2021-01-01', numerator, denominator)]
        );

        expect(result.quantity).toBe(expectedQuantity);
        expect(result.unitPrice).toBe(expectedPrice);
        expect(result.unitPriceInAssetProfileCurrency).toBe(expectedPrice);
      }
    );

    it('adjusts only activities before the split calendar date', async () => {
      const split = createSplit('2021-01-01', 2, 1);
      const activityBeforeSplit = createActivity({
        date: '2020-12-31T00:00:00.000Z',
        symbol: 'AAPL'
      });
      const activityOnSplitDate = createActivity({
        date: '2021-01-01T00:00:00.000Z',
        symbol: 'AAPL'
      });
      const activityAfterSplit = createActivity({
        date: '2021-01-02T00:00:00.000Z',
        symbol: 'AAPL'
      });

      expect(
        (await getAdjustedActivity(activityBeforeSplit, [split])).quantity
      ).toBe(20);
      expect(
        (await getAdjustedActivity(activityOnSplitDate, [split])).quantity
      ).toBe(10);
      expect(
        (await getAdjustedActivity(activityAfterSplit, [split])).quantity
      ).toBe(10);
    });

    it('applies multiple splits cumulatively with exact ratio arithmetic', async () => {
      const result = await getAdjustedActivity(
        createActivity({ symbol: 'AAPL' }),
        [createSplit('2021-01-01', 2, 1), createSplit('2022-01-01', 1, 3)]
      );

      expect(new Big(result.quantity).toFixed(15)).toBe(
        new Big(20).div(3).toFixed(15)
      );
      expect(result.unitPrice).toBe(150);
    });

    it('preserves fees and total activity value', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      activity.feeInAssetProfileCurrency = 12;
      activity.feeInBaseCurrency = 15;

      const result = await getAdjustedActivity(activity, [
        createSplit('2021-01-01', 2, 1)
      ]);

      expect(result).toMatchObject({
        feeInAssetProfileCurrency: 12,
        feeInBaseCurrency: 15,
        value: 1000,
        valueInBaseCurrency: 1000
      });
      expect(result.quantity * result.unitPrice).toBe(1000);
    });

    it('does not apply splits from another symbol or data source', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      const split = createSplit('2021-01-01', 2, 1);

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      getSplitsByUserId.mockResolvedValue([
        { ...split, symbolProfileId: 'YAHOO-MSFT-profile' },
        { ...split, symbolProfileId: 'MANUAL-AAPL-profile' }
      ]);

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id'
        });

      expect(result.activities[0].quantity).toBe(10);
      expect(result.activities[0].unitPrice).toBe(100);
    });

    it.each(INVESTMENT_ACTIVITY_TYPES)(
      'adjusts %s activities',
      async (type) => {
        const activity = createActivity({ symbol: 'AAPL' });
        activity.type = type as Activity['type'];

        const result = await getAdjustedActivity(activity, [
          createSplit('2021-01-01', 2, 1)
        ]);

        expect(result.quantity).toBe(20);
        expect(result.unitPrice).toBe(50);
        expect(result.quantity * result.unitPrice).toBe(1000);
      }
    );

    it.each(NON_INVESTMENT_ACTIVITY_TYPES)(
      'leaves %s activities unchanged',
      async (type) => {
        const activity = createActivity({ symbol: 'AAPL' });
        activity.type = type as Activity['type'];

        const result = await getAdjustedActivity(activity, [
          createSplit('2021-01-01', 2, 1)
        ]);

        expect(result).toBe(activity);
        expect(result.quantity).toBe(10);
        expect(result.unitPrice).toBe(100);
      }
    );

    it('loads and applies splits to standard activities while preserving filters', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      const filters = [{ id: 'AAPL', type: 'SYMBOL' }] as Filter[];
      const split = createSplit();

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      getSplitsByUserId.mockResolvedValue([split]);

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          filters,
          userCurrency: 'USD',
          userId: 'user-id'
        });

      expect(activitiesService.getActivities).toHaveBeenCalledWith({
        filters,
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: false
      });
      expect(getSplitsByUserId).toHaveBeenCalledWith({ userId: 'user-id' });
      expect(result.activities[0]).toMatchObject({
        quantity: 20,
        unitPrice: 50,
        unitPriceInAssetProfileCurrency: 50
      });
    });

    it('includes excluded accounts and activities when requested', async () => {
      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [],
        count: 0
      });

      await activitiesService.getActivitiesForPortfolioCalculator({
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: true
      });

      expect(activitiesService.getActivities).toHaveBeenCalledWith({
        filters: undefined,
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: true
      });
    });

    it('does not adjust synthetic cash activities', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      const cashActivity = createActivity({
        assetSubClass: 'CASH',
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        quantity: 100,
        symbol: 'USD',
        unitPrice: 1
      });
      const split = createSplit();

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      jest.spyOn(activitiesService, 'getCashActivities').mockResolvedValue({
        activities: [cashActivity],
        count: 1
      });
      accountService.getCashDetails.mockResolvedValue({ accounts: [] });
      getSplitsByUserId.mockResolvedValue([split]);

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id',
          withCash: true
        });

      expect(getSplitsByUserId).toHaveBeenCalledWith({ userId: 'user-id' });
      expect(result.activities).toEqual([
        expect.objectContaining({
          assetProfile: expect.objectContaining({ symbol: 'AAPL' }),
          quantity: 20
        }),
        cashActivity
      ]);
    });

    it('preserves undefined valueInBaseCurrency on synthetic cash activities when exchange rate is missing', async () => {
      const getAccountBalances = jest.fn().mockResolvedValue({
        balances: [
          {
            account: {
              currency: 'USD',
              id: 'account-usd',
              name: 'USD Cash',
              platformId: null,
              userId: 'user-id'
            },
            accountId: 'account-usd',
            comment: null,
            date: parseRequiredDate('2025-06-08'),
            id: 'balance-1',
            value: 100,
            valueInBaseCurrency: undefined
          }
        ]
      });

      const service = createActivitiesService({
        accountBalanceService: {
          getAccountBalances
        } as unknown as AccountBalanceService,
        dataProviderService: {
          getDataSourceForExchangeRates: jest
            .fn()
            .mockReturnValue(DataSource.YAHOO)
        } as unknown as DataProviderService
      });

      const result = await service.getCashActivities({
        cashDetails: {
          accounts: [
            {
              balance: 100,
              comment: null,
              createdAt: parseRequiredDate('2025-01-01'),
              currency: 'USD',
              id: 'account-usd',
              name: 'USD Cash',
              platformId: null,
              updatedAt: parseRequiredDate('2025-01-01'),
              userId: 'user-id'
            }
          ],
          balanceInBaseCurrency: 0
        },
        userCurrency: 'IDR',
        userId: 'user-id'
      });

      expect(result.activities).toEqual([
        expect.objectContaining({
          currency: 'USD',
          quantity: 100,
          type: ActivityType.BUY,
          value: 100,
          valueInBaseCurrency: undefined
        })
      ]);
    });

    async function getAdjustedActivity(
      activity: Activity,
      splits: AssetProfileSplit[]
    ) {
      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      getSplitsByUserId.mockResolvedValue(
        splits.map((split) => {
          return { ...split, symbolProfileId: activity.assetProfile.id };
        })
      );

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id'
        });

      return result.activities[0];
    }
  });

  describe('getCashActivities precision', () => {
    async function getCashActivitiesForBalances({
      balances,
      balanceInBaseCurrency,
      accountCurrency = 'EUR',
      userCurrency = 'EUR'
    }: {
      balances: { value: number; valueInBaseCurrency: number }[];
      balanceInBaseCurrency: number;
      accountCurrency?: string;
      userCurrency?: string;
    }) {
      const getAccountBalances = jest.fn().mockResolvedValue({
        balances: balances.map((balance, index) => ({
          ...balance,
          id: `balance-${index}`,
          date: parseDate(`2026-01-0${index + 1}`)
        }))
      });

      const service = new ActivitiesService(
        { getAccountBalances } as unknown as AccountBalanceService,
        null,
        null,
        null,
        null,
        {
          getDataSourceForExchangeRates: () => DataSource.YAHOO
        } as unknown as DataProviderService,
        null,
        null,
        null,
        null,
        null,
        null
      );

      return service.getCashActivities({
        cashDetails: {
          accounts: [
            { id: 'account-id', currency: accountCurrency, name: 'Cash' }
          ] as unknown as AccountWithBalance[],
          balanceInBaseCurrency
        },
        userCurrency,
        userId: 'user-id'
      });
    }

    it('preserves decimal balance differences in synthetic cash activities', async () => {
      const result = await getCashActivitiesForBalances({
        balances: [10000, 10000.01, 0.01].map((value) => ({
          value,
          valueInBaseCurrency: value
        })),
        balanceInBaseCurrency: 0.01
      });

      expect(result.activities).toHaveLength(3);
      expect(result.activities[1].type).toBe(ActivityType.BUY);
      expect(result.activities[1].quantity).toBe(0.01);
      expect(result.activities[1].valueInBaseCurrency).toBe(0.01);
      expect(result.activities[2].type).toBe(ActivityType.SELL);
      expect(result.activities[2].quantity).toBe(10000);

      const reconstructed = result.activities.reduce(
        (total, activity) =>
          total.plus(
            new Big(activity.quantity).times(
              activity.type === ActivityType.BUY ? 1 : -1
            )
          ),
        new Big(0)
      );

      expect(reconstructed.toNumber()).toBe(0.01);
    });

    it('preserves native and base-currency deltas independently', async () => {
      const result = await getCashActivitiesForBalances({
        balances: [
          { value: 10000, valueInBaseCurrency: 11000 },
          { value: 10000.01, valueInBaseCurrency: 11000.02 },
          { value: 10000, valueInBaseCurrency: 11000 }
        ],
        balanceInBaseCurrency: 11000,
        userCurrency: 'USD'
      });

      expect(result.activities).toHaveLength(3);

      const buy = result.activities[1];
      const sell = result.activities[2];

      expect(buy.type).toBe(ActivityType.BUY);
      expect(buy.quantity).toBe(0.01);
      expect(buy.value).toBe(0.01);
      expect(buy.valueInBaseCurrency).toBe(0.02);

      expect(sell.type).toBe(ActivityType.SELL);
      expect(sell.quantity).toBe(0.01);
      expect(sell.value).toBe(0.01);
      expect(sell.valueInBaseCurrency).toBe(0.02);

      const nativeBalance = result.activities.reduce(
        (total, activity) =>
          total.plus(
            new Big(activity.quantity).times(
              activity.type === ActivityType.BUY ? 1 : -1
            )
          ),
        new Big(0)
      );

      const baseCurrencyBalance = result.activities.reduce(
        (total, activity) =>
          total.plus(
            new Big(activity.valueInBaseCurrency).times(
              activity.type === ActivityType.BUY ? 1 : -1
            )
          ),
        new Big(0)
      );

      expect(nativeBalance.toNumber()).toBe(10000);
      expect(baseCurrencyBalance.toNumber()).toBe(11000);
    });

    it('preserves a negative base-currency delta when native cash decreases', async () => {
      const result = await getCashActivitiesForBalances({
        balances: [
          { value: 100, valueInBaseCurrency: 110 },
          { value: 90, valueInBaseCurrency: 120 }
        ],
        balanceInBaseCurrency: 120,
        userCurrency: 'USD'
      });

      expect(result.activities).toHaveLength(2);
      expect(result.activities[1].type).toBe(ActivityType.SELL);
      expect(result.activities[1].quantity).toBe(10);
      expect(result.activities[1].value).toBe(10);
      expect(result.activities[1].valueInBaseCurrency).toBe(-10);
    });
  });

  describe('getActivitiesForSecuritiesPortfolioCalculator', () => {
    it('uses the same transaction for orders, profiles, splits and FX conversions', async () => {
      const transaction = {
        order: {
          findMany: jest.fn().mockResolvedValue([
            {
              ...activityDummyData,
              account: null,
              cashEvent: null,
              currency: 'USD',
              date: parseDate('2024-01-15'),
              fee: 1,
              id: 'activity-id',
              quantity: 2,
              tax: 1,
              SymbolProfile: {
                currency: 'USD',
                dataSource: DataSource.YAHOO,
                symbol: 'AAPL'
              },
              tags: [],
              type: ActivityType.BUY,
              unitPrice: 100
            }
          ]),
          count: jest.fn().mockResolvedValue(1)
        }
      };

      const prismaService = {
        order: {
          findMany: jest.fn(),
          count: jest.fn()
        }
      };

      const assetProfile = {
        ...assetProfileDummyData,
        assetSubClass: AssetSubClass.STOCK,
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        name: 'Apple',
        symbol: 'AAPL'
      };

      const getSymbolProfiles = jest.fn().mockResolvedValue([assetProfile]);
      const getSplitsByUserId = jest.fn().mockResolvedValue([]);
      const toFinancialCurrencyAtDate = jest.fn(
        async (
          amount: number,
          fromCurrency: string,
          toCurrency: string,
          date: Date,
          transaction?: Prisma.TransactionClient
        ) => {
          void [fromCurrency, toCurrency, date, transaction];

          return amount;
        }
      );

      const service = new ActivitiesService(
        null,
        null,
        { getSplitsByUserId } as unknown as AssetProfileSplitService,
        null,
        null,
        null,
        null,
        { toFinancialCurrencyAtDate } as unknown as ExchangeRateDataService,
        null,
        prismaService as unknown as PrismaService,
        { getSymbolProfiles } as unknown as SymbolProfileService,
        null
      );

      const result =
        await service.getActivitiesForSecuritiesPortfolioCalculator({
          userCurrency: 'EUR',
          userId: 'user-id',
          transaction: transaction as never
        });

      expect(result.activities).toHaveLength(1);
      expect(result.count).toBe(1);

      // Orders and count must use the supplied transaction.
      expect(transaction.order.findMany).toHaveBeenCalledTimes(1);
      expect(transaction.order.count).toHaveBeenCalledTimes(1);
      expect(prismaService.order.findMany).not.toHaveBeenCalled();
      expect(prismaService.order.count).not.toHaveBeenCalled();

      // Symbol profiles and stock splits must use the same transaction.
      expect(getSymbolProfiles).toHaveBeenCalledWith(
        [{ dataSource: DataSource.YAHOO, symbol: 'AAPL' }],
        transaction
      );

      expect(getSplitsByUserId).toHaveBeenCalledWith({
        userId: 'user-id',
        transaction
      });

      // All six FX conversions must receive the identical transaction.
      expect(toFinancialCurrencyAtDate).toHaveBeenCalledTimes(6);

      for (const call of toFinancialCurrencyAtDate.mock.calls) {
        expect(call[4]).toBe(transaction);
      }
    });

    it('excludes cash positions while preserving securities activities', async () => {
      const stock = createActivity({
        assetSubClass: AssetSubClass.STOCK,
        symbol: 'AAPL'
      });
      const cash = createActivity({
        assetSubClass: AssetSubClass.CASH,
        symbol: 'USD'
      });

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [stock, cash],
        count: 2
      });

      const result =
        await activitiesService.getActivitiesForSecuritiesPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id'
        });

      expect(result.activities).toEqual([stock]);
      expect(result.count).toBe(1);
      expect(accountService.getCashDetails).not.toHaveBeenCalled();
    });

    it('applies stock splits before excluding cash positions', async () => {
      const stock = createActivity({
        assetSubClass: AssetSubClass.STOCK,
        symbol: 'AAPL'
      });
      const cash = createActivity({
        assetSubClass: AssetSubClass.CASH,
        symbol: 'USD'
      });

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [stock, cash],
        count: 2
      });

      getSplitsByUserId.mockResolvedValue([createSplit()]);

      const result =
        await activitiesService.getActivitiesForSecuritiesPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id'
        });

      expect(result.count).toBe(1);
      expect(result.activities[0]).toMatchObject({
        quantity: 20,
        unitPrice: 50,
        unitPriceInAssetProfileCurrency: 50
      });
    });

    it('preserves filters and account exclusion options', async () => {
      const filters = [{ id: 'AAPL', type: 'SYMBOL' }] as Filter[];

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [],
        count: 0
      });

      await activitiesService.getActivitiesForSecuritiesPortfolioCalculator({
        filters,
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: true
      });

      expect(activitiesService.getActivities).toHaveBeenCalledWith({
        filters,
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: true
      });

      expect(getSplitsByUserId).toHaveBeenCalledWith({
        userId: 'user-id'
      });
    });
  });

  describe('getLatestActivity', () => {
    it('filters by type and unit price and excludes draft activities', async () => {
      const findFirst = jest.fn().mockResolvedValue(null);

      const service = createActivitiesService({
        prismaService: { order: { findFirst } } as unknown as PrismaService
      });

      await service.getLatestActivity({
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL',
        types: [ActivityType.BUY, ActivityType.SELL]
      });

      expect(findFirst).toHaveBeenCalledWith({
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        where: {
          ...WHERE_ACTIVITY_NOT_DRAFT,
          SymbolProfile: { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
          type: { in: [ActivityType.BUY, ActivityType.SELL] },
          unitPrice: { gt: 0 }
        }
      });
    });
  });

  describe('updateActivity', () => {
    it('updates the custom asset profile of the user', async () => {
      const data = await getUpdatedActivityData({ userId: 'user-id' });

      expect(data.SymbolProfile).toEqual({
        update: {
          data: {
            assetClass: AssetClass.COMMODITY,
            assetSubClass: AssetSubClass.PRECIOUS_METAL
          },
          where: { userId: 'user-id' }
        }
      });
    });

    it('updates the name of a fee owned by the user', async () => {
      const data = await getUpdatedActivityData({
        symbol: 'Updated fee name',
        type: ActivityType.FEE,
        userId: 'user-id'
      });

      expect(data.SymbolProfile).toEqual({
        update: {
          data: {
            assetClass: AssetClass.COMMODITY,
            assetSubClass: AssetSubClass.PRECIOUS_METAL,
            name: 'Updated fee name'
          },
          where: { userId: 'user-id' }
        }
      });
    });

    it('creates a separate profile when renaming a shared fee', async () => {
      const data = await getUpdatedActivityData({
        activitiesCount: 2,
        profileCurrency: 'EUR',
        symbol: 'Updated fee name',
        type: ActivityType.FEE,
        userId: 'user-id'
      });

      expect(data.SymbolProfile).toEqual({
        create: expect.objectContaining({
          currency: 'EUR',
          dataSource: DataSource.MANUAL,
          name: 'Updated fee name',
          symbol: expect.any(String),
          userId: 'user-id'
        })
      });

      expect(data.SymbolProfile.create.symbol).not.toBe(
        'original-profile-symbol'
      );
    });

    it('does not create a profile when the fee name is unchanged', async () => {
      const data = await getUpdatedActivityData({
        activitiesCount: 2,
        symbol: 'Original fee name',
        type: ActivityType.FEE,
        userId: 'user-id'
      });

      expect(data.SymbolProfile).not.toHaveProperty('create');
      expect(data.SymbolProfile).not.toHaveProperty('update.data.name');
    });

    it('creates a personal profile when renaming a fee with an admin profile', async () => {
      const data = await getUpdatedActivityData({
        profileCurrency: 'EUR',
        symbol: 'Updated fee name',
        type: ActivityType.FEE,
        userId: null
      });

      expect(data.SymbolProfile).toEqual({
        create: expect.objectContaining({
          currency: 'EUR',
          dataSource: DataSource.MANUAL,
          name: 'Updated fee name',
          symbol: expect.any(String),
          userId: 'user-id'
        })
      });
    });

    it('does not update the original profile when renaming a shared fee', async () => {
      const data = await getUpdatedActivityData({
        activitiesCount: 2,
        profileCurrency: 'EUR',
        symbol: 'Updated fee name',
        type: ActivityType.FEE,
        userId: 'user-id'
      });

      expect(data.SymbolProfile).toHaveProperty('create');
      expect(data.SymbolProfile).not.toHaveProperty('update');
      expect(data.SymbolProfile).not.toHaveProperty('connect');
    });

    it.each([
      { owner: 'the admin', userId: null },
      { owner: 'another user', userId: 'other-user-id' }
    ])('does not update the asset profile of $owner', async ({ userId }) => {
      const data = await getUpdatedActivityData({ userId });

      expect(data).not.toHaveProperty('SymbolProfile');
    });

    it('does not update the asset profile of a data provider', async () => {
      const data = await getUpdatedActivityData({
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL',
        type: ActivityType.FEE,
        userId: null
      });

      expect(data).not.toHaveProperty('SymbolProfile');
    });

    it.each([
      { currency: 'USD', dataSource: DataSource.MANUAL, symbol: 'GF_GOLD' },
      { currency: 'EUR', dataSource: DataSource.YAHOO, symbol: 'AAPL' }
    ])(
      'removes the currency if it is the currency of the asset profile ($dataSource)',
      async ({ currency, dataSource, symbol }) => {
        const data = await getUpdatedActivityData({
          currency,
          dataSource,
          symbol,
          userId: 'user-id'
        });

        expect(data.currency).toBeNull();
      }
    );

    it('uses the current profile name when a fee changes concurrently', async () => {
      const profile = {
        symbolProfileId: 'asset-profile-id',
        SymbolProfile: {
          assetClass: AssetClass.COMMODITY,
          assetSubClass: AssetSubClass.PRECIOUS_METAL,
          currency: 'EUR',
          dataSource: DataSource.MANUAL,
          name: 'Original fee name',
          userId: 'user-id'
        }
      };

      const findUnique = jest
        .fn()
        .mockResolvedValueOnce(profile)
        .mockResolvedValueOnce({
          ...profile,
          SymbolProfile: {
            ...profile.SymbolProfile,
            name: 'Concurrent rename'
          }
        });

      const update = jest.fn().mockResolvedValue({
        userId: 'user-id'
      });
      const count = jest.fn().mockResolvedValue(1);

      const transaction = jest.fn((callback) =>
        callback({
          order: { count, findUnique, update }
        })
      );

      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        {
          emit: jest.fn(),
          emitAsync: jest.fn().mockResolvedValue([])
        } as unknown as EventEmitter2,
        null,
        null,
        {
          order: { count, findUnique, update },
          $transaction: transaction
        } as unknown as PrismaService,
        null,
        { validateTagIds: jest.fn() } as unknown as TagService
      );

      await service.updateActivity({
        data: {
          symbol: 'Original fee name',
          type: ActivityType.FEE,
          date: parseDate('2024-01-01'),
          SymbolProfile: {
            connect: {
              dataSource_symbol: {
                dataSource: DataSource.MANUAL,
                symbol: 'original-profile-symbol'
              }
            },
            update: {
              name: 'Original fee name'
            }
          }
        },
        originalDate: parseDate('2024-01-01'),
        userId: 'user-id',
        where: { id: 'activity-id' }
      });

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(findUnique).toHaveBeenCalledTimes(2);
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            SymbolProfile: {
              update: {
                data: expect.objectContaining({
                  name: 'Original fee name'
                }),
                where: { userId: 'user-id' }
              }
            }
          })
        })
      );
    });

    it.each([
      {
        description: 'retries twice and commits on the third attempt',
        errorCode: 'P2034',
        failures: 2,
        expectedAttempts: 3,
        succeeds: true
      },
      {
        description: 'stops after three serialization conflicts',
        errorCode: 'P2034',
        failures: 3,
        expectedAttempts: 3,
        succeeds: false
      },
      {
        description: 'does not retry other Prisma errors',
        errorCode: 'P2002',
        failures: 1,
        expectedAttempts: 1,
        succeeds: false
      }
    ])(
      '$description',
      async ({ errorCode, failures, expectedAttempts, succeeds }) => {
        const operations: string[] = [];
        const emit = jest.fn(() => {
          operations.push('emit');
        });

        const update = jest.fn().mockResolvedValue({
          userId: 'user-id'
        });

        const findUnique = jest.fn().mockResolvedValue({
          symbolProfileId: 'asset-profile-id',
          SymbolProfile: {
            assetClass: AssetClass.COMMODITY,
            assetSubClass: AssetSubClass.PRECIOUS_METAL,
            currency: 'EUR',
            dataSource: DataSource.MANUAL,
            name: 'Original fee name',
            userId: 'user-id'
          }
        });

        const count = jest.fn().mockResolvedValue(1);

        let attempts = 0;

        const transaction = jest.fn(async (callback) => {
          attempts++;

          if (attempts <= failures) {
            throw new Prisma.PrismaClientKnownRequestError(
              'Simulated Prisma transaction conflict',
              {
                clientVersion: '7.10.0',
                code: errorCode
              }
            );
          }

          const result = await callback({
            order: { count, findUnique, update }
          });

          operations.push('commit');

          return result;
        });

        const service = new ActivitiesService(
          null,
          null,
          null,
          null,
          null,
          null,
          { emitAsync: emit } as unknown as EventEmitter2,
          null,
          null,
          {
            order: { count, findUnique, update },
            $transaction: transaction
          } as unknown as PrismaService,
          null,
          { validateTagIds: jest.fn() } as unknown as TagService
        );

        const operation = service.updateActivity({
          data: {
            symbol: 'Updated fee name',
            type: ActivityType.FEE,
            date: parseDate('2024-01-01'),
            SymbolProfile: {
              connect: {
                dataSource_symbol: {
                  dataSource: DataSource.MANUAL,
                  symbol: 'original-profile-symbol'
                }
              },
              update: {
                name: 'Updated fee name'
              }
            }
          },
          originalDate: parseDate('2024-01-01'),
          userId: 'user-id',
          where: { id: 'activity-id' }
        });

        if (succeeds) {
          await expect(operation).resolves.toMatchObject({
            userId: 'user-id'
          });

          expect(update).toHaveBeenCalledTimes(1);
          expect(operations).toEqual(['commit', 'emit']);
          expect(emit).toHaveBeenCalledTimes(1);
        } else {
          await expect(operation).rejects.toMatchObject({
            code: errorCode
          });

          expect(update).not.toHaveBeenCalled();
          expect(operations).toEqual([]);
          expect(emit).not.toHaveBeenCalled();
        }

        expect(transaction).toHaveBeenCalledTimes(expectedAttempts);
      }
    );

    it.each([
      { currency: 'EUR', dataSource: DataSource.MANUAL, symbol: 'GF_GOLD' },
      { currency: 'USD', dataSource: DataSource.YAHOO, symbol: 'AAPL' }
    ])(
      'keeps the currency if it is not the currency of the asset profile ($dataSource)',
      async ({ currency, dataSource, symbol }) => {
        const data = await getUpdatedActivityData({
          currency,
          dataSource,
          symbol,
          userId: 'user-id'
        });

        expect(data.currency).toBe(currency);
      }
    );

    it.each([
      {
        fails: false,
        description: 'commits the rename and cash synchronization together'
      },
      {
        fails: true,
        description: 'does not emit an event when cash synchronization fails'
      }
    ])('$description', async ({ fails }) => {
      const date = parseDate('2024-01-01');
      const operations: string[] = [];

      const original = {
        id: 'activity-id',
        userId: 'user-id',
        accountId: 'account-id',
        symbolProfileId: 'profile-id',
        type: ActivityType.FEE,
        date,
        updatedAt: date,
        currency: 'EUR',
        fee: 0,
        tax: 2.5,
        quantity: 1,
        unitPrice: 10,
        comment: null
      };

      const profile = {
        symbolProfileId: 'profile-id',
        SymbolProfile: {
          assetClass: AssetClass.COMMODITY,
          assetSubClass: AssetSubClass.PRECIOUS_METAL,
          currency: 'EUR',
          dataSource: DataSource.MANUAL,
          name: 'Original fee',
          userId: 'user-id'
        }
      };

      const findUnique = jest.fn(async (args) => {
        if (args.select?.symbolProfileId) {
          return profile;
        }

        if (args.select?.SymbolProfile) {
          return { SymbolProfile: { userId: 'user-id' } };
        }

        return original;
      });

      const updated = {
        ...original,
        tax: 2.5,
        SymbolProfile: { currency: 'EUR' }
      };

      const orderUpdate = jest.fn(async () => {
        operations.push('order.update');
        return updated;
      });

      const transaction = {
        order: {
          findUnique,
          count: jest.fn().mockResolvedValue(1),
          update: orderUpdate
        }
      } as unknown as Prisma.TransactionClient;

      const synchronizeOrder = jest.fn(async () => {
        operations.push('cash.sync');

        if (fails) {
          throw new Error('Simulated cash synchronization failure');
        }
      });

      const runInAccounts = jest.fn(
        async (scope, operation, isolationLevel) => {
          expect(scope).toEqual({
            accountIds: ['account-id', undefined],
            userId: 'user-id'
          });
          expect(isolationLevel).toBe(
            Prisma.TransactionIsolationLevel.Serializable
          );

          const result = await operation(transaction);
          operations.push('commit');
          return result;
        }
      );

      const emit = jest.fn(() => {
        operations.push('emit');
      });

      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        { emitAsync: emit } as unknown as EventEmitter2,
        null,
        null,
        {
          order: { findUnique }
        } as unknown as PrismaService,
        null,
        { validateTagIds: jest.fn() } as unknown as TagService,
        {
          runInAccounts,
          synchronizeOrder
        } as unknown as import('@ghostfolio/api/app/account-balance/cash-management.service').CashManagementService
      );

      const operation = service.updateActivity({
        data: {
          type: ActivityType.FEE,
          symbol: 'Renamed fee',
          date,
          quantity: 1,
          unitPrice: 10,
          fee: 0,
          tax: 2.5,
          SymbolProfile: {
            connect: {
              dataSource_symbol: {
                dataSource: DataSource.MANUAL,
                symbol: 'original-profile-symbol'
              }
            }
          }
        },
        originalDate: date,
        userId: 'user-id',
        where: { id: 'activity-id' }
      });

      if (fails) {
        await expect(operation).rejects.toThrow(
          'Simulated cash synchronization failure'
        );
        expect(operations).toEqual(['order.update', 'cash.sync']);
        expect(emit).not.toHaveBeenCalled();
      } else {
        await expect(operation).resolves.toEqual(updated);
        expect(operations).toEqual([
          'order.update',
          'cash.sync',
          'commit',
          'emit'
        ]);
        expect(emit).toHaveBeenCalledTimes(1);
      }

      expect(runInAccounts).toHaveBeenCalledTimes(1);
      expect(orderUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tax: 2.5,
            fee: 0,
            quantity: 1,
            unitPrice: 10,
            SymbolProfile: {
              update: {
                data: expect.objectContaining({
                  name: 'Renamed fee'
                }),
                where: { userId: 'user-id' }
              }
            }
          })
        })
      );
      expect(synchronizeOrder).toHaveBeenCalledWith(
        transaction,
        updated,
        expect.objectContaining({
          original,
          enabled: undefined
        })
      );
    });

    async function getUpdatedActivityData({
      activitiesCount = 1,
      currency,
      dataSource = DataSource.MANUAL,
      profileCurrency,
      symbol = 'GF_GOLD',
      type = ActivityType.BUY,
      userId
    }: {
      activitiesCount?: number;
      currency?: string;
      dataSource?: DataSource;
      profileCurrency?: string;
      symbol?: string;
      type?: ActivityType;
      userId: string | null;
    }) {
      const update = jest.fn().mockResolvedValue({ userId: 'user-id' });

      const findUnique = jest.fn().mockResolvedValue({
        symbolProfileId: 'asset-profile-id',
        SymbolProfile: {
          id: 'asset-profile-id',
          userId,
          name: 'Original fee name',
          currency:
            profileCurrency ??
            (dataSource === DataSource.MANUAL ? 'USD' : 'EUR'),
          dataSource,
          symbol: 'original-profile-symbol'
        }
      });

      const count = jest.fn().mockResolvedValue(activitiesCount);

      const service = createActivitiesService({
        dataGatheringService: {
          gatherSymbols: jest.fn()
        } as unknown as DataGatheringService,
        eventEmitter: {
          emit: jest.fn(),
          emitAsync: jest.fn().mockResolvedValue([])
        } as unknown as EventEmitter2,
        prismaService: {
          order: {
            update,
            count,
            findUnique
          },
          symbolProfile: {
            findUnique: jest.fn(
              ({ where }: Prisma.SymbolProfileFindUniqueArgs) => {
                return where.dataSource_symbol?.dataSource ===
                  DataSource.YAHOO && where.dataSource_symbol?.symbol === 'AAPL'
                  ? { currency: 'EUR' }
                  : null;
              }
            )
          },
          $transaction: jest.fn((callback) =>
            callback({
              order: { update, count, findUnique }
            })
          )
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await service.updateActivity({
        data: {
          currency,
          symbol,
          type,
          assetClass: AssetClass.COMMODITY,
          assetSubClass: AssetSubClass.PRECIOUS_METAL,
          date: parseRequiredDate('2024-01-01'),
          SymbolProfile: {
            connect: {
              dataSource_symbol: {
                dataSource,
                symbol
              }
            },
            update: {
              assetClass: AssetClass.COMMODITY,
              assetSubClass: AssetSubClass.PRECIOUS_METAL,
              name: symbol
            }
          }
        },
        originalDate: parseRequiredDate('2024-01-01'),
        userId: 'user-id',
        where: { id: 'activity-id' }
      });

      return (update.mock.calls[0] as [Prisma.OrderUpdateArgs])[0].data;
    }
  });
});

function createActivitiesService({
  accountBalanceService = {} as AccountBalanceService,
  accountService = {} as AccountService,
  assetProfileSplitService = {} as AssetProfileSplitService,
  benchmarkService = {} as BenchmarkService,
  dataGatheringService = {} as DataGatheringService,
  dataProviderService = {} as DataProviderService,
  eventEmitter = {} as EventEmitter2,
  exchangeRateDataService = {} as ExchangeRateDataService,
  marketDataService = {} as MarketDataService,
  prismaService = {} as PrismaService,
  symbolProfileService = {} as SymbolProfileService,
  tagService = {} as TagService,
  cashManagementService
}: {
  accountBalanceService?: AccountBalanceService;
  accountService?: AccountService;
  assetProfileSplitService?: AssetProfileSplitService;
  benchmarkService?: BenchmarkService;
  dataGatheringService?: DataGatheringService;
  dataProviderService?: DataProviderService;
  eventEmitter?: EventEmitter2;
  exchangeRateDataService?: ExchangeRateDataService;
  marketDataService?: MarketDataService;
  prismaService?: PrismaService;
  symbolProfileService?: SymbolProfileService;
  tagService?: TagService;
  cashManagementService?: CashManagementService;
} = {}) {
  return new ActivitiesService(
    accountBalanceService,
    accountService,
    assetProfileSplitService,
    benchmarkService,
    dataGatheringService,
    dataProviderService,
    eventEmitter,
    exchangeRateDataService,
    marketDataService,
    prismaService,
    symbolProfileService,
    tagService,
    cashManagementService
  );
}

function createActivity({
  assetSubClass = assetProfileDummyData.assetSubClass,
  currency,
  dataSource = DataSource.YAHOO,
  date = '2020-01-01',
  quantity = 10,
  symbol,
  unitPrice = 100
}: {
  assetSubClass?: AssetSubClass;
  currency?: string;
  dataSource?: DataSource;
  date?: string;
  quantity?: number;
  symbol: string;
  unitPrice?: number;
}): Activity {
  return {
    ...activityDummyData,
    quantity,
    unitPrice,
    assetProfile: {
      ...assetProfileDummyData,
      assetSubClass,
      currency,
      dataSource,
      symbol,
      id: `${dataSource}-${symbol}-profile`
    },
    date: parseRequiredDate(date),
    fee: 0,
    feeInAssetProfileCurrency: 0,
    feeInBaseCurrency: 0,
    type: 'BUY',
    unitPriceInAssetProfileCurrency: unitPrice,
    value: quantity * unitPrice,
    valueInBaseCurrency: quantity * unitPrice
  };
}

function createSplit(
  dateString = '2021-01-01',
  numerator = 2,
  denominator = 1
): AssetProfileSplit {
  // Persisted stock splits use UTC accounting dates.
  const date = new Date(dateString);

  return {
    date,
    denominator,
    numerator,
    createdAt: date,
    id: `${dateString}-${numerator}-${denominator}`,
    symbolProfileId: 'YAHOO-AAPL-profile',
    updatedAt: date
  };
}
