import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ApiService } from '@ghostfolio/api/services/api/api.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import {
  ImportProfileBasis,
  MarketDataService
} from '@ghostfolio/api/services/market-data/market-data.service';
import { PlatformService } from '@ghostfolio/api/services/platform/platform.service';
import { PortfolioService } from '@ghostfolio/api/services/portfolio/portfolio.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { NON_INVESTMENT_ACTIVITY_TYPES } from '@ghostfolio/common/config';
import {
  CreateAccountWithBalancesDto,
  CreateAssetProfileWithMarketDataDto,
  CreateOrderDto
} from '@ghostfolio/common/dtos';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import {
  Activity,
  AssetProfileIdentifier
} from '@ghostfolio/common/interfaces';
import { UserWithSettings } from '@ghostfolio/common/types';

import { DataSource, SymbolProfile } from '@prisma/client';
import { isUUID } from 'class-validator';
import { parseISO } from 'date-fns';

import { ImportService } from './import.service';

const CUSTOM_ASSET_PROFILE_SYMBOL = '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b';

describe('ImportService', () => {
  let addSymbolProfile: jest.Mock;
  let createAccount: jest.Mock;
  let accounts: jest.Mock;
  let createActivity: jest.Mock;
  let gatherSymbols: jest.Mock;
  let getActivities: jest.Mock;
  let importService: ImportService;
  let toCurrencyAtDate: jest.Mock;
  let updateManyMarketData: jest.Mock;
  let captureImportProfileBases: jest.Mock;
  let createImportedProfile: jest.Mock;
  let updateImportedPrices: jest.Mock;
  let getCustomSymbolProfilesByNames: jest.Mock;
  let marketData: {
    isSplitCoordinationEnabled: boolean;
    captureImportProfileBases: jest.Mock;
    createImportedProfile: jest.Mock;
    updateImportedPrices: jest.Mock;
    updateMany: jest.Mock;
  };

  beforeEach(() => {
    const configuration = {
      DATA_SOURCES_GHOSTFOLIO_DATA_PROVIDER: [],
      ENABLE_FEATURE_SUBSCRIPTION: false,
      MAX_ACTIVITIES_TO_IMPORT: Number.MAX_SAFE_INTEGER
    };

    addSymbolProfile = jest.fn();
    createAccount = jest.fn().mockResolvedValue({ id: 'account-id' });
    accounts = jest.fn().mockResolvedValue([]);
    createActivity = jest.fn();
    gatherSymbols = jest.fn();
    getActivities = jest.fn().mockResolvedValue({ activities: [], count: 0 });
    toCurrencyAtDate = jest.fn().mockResolvedValue(0);
    updateManyMarketData = jest.fn();
    captureImportProfileBases = jest.fn();
    createImportedProfile = jest.fn();
    updateImportedPrices = jest.fn();
    getCustomSymbolProfilesByNames = jest.fn().mockResolvedValue([]);
    marketData = {
      isSplitCoordinationEnabled: false,
      captureImportProfileBases,
      createImportedProfile,
      updateImportedPrices,
      updateMany: updateManyMarketData
    };

    const validateActivities = jest.fn(
      ({ activitiesDto }: { activitiesDto: CreateOrderDto[] }) => {
        const assetProfiles: {
          [assetProfileIdentifier: string]: Partial<SymbolProfile>;
        } = {};

        for (const { currency, dataSource, symbol } of activitiesDto) {
          if (!dataSource) {
            throw new Error(`Expected dataSource for ${symbol}`);
          }

          assetProfiles[getAssetProfileIdentifier({ dataSource, symbol })] ??= {
            currency,
            dataSource,
            symbol,
            name: symbol
          };
        }

        return assetProfiles;
      }
    );

    importService = new ImportService(
      {
        createAccount,
        accounts
      } as unknown as AccountService,
      {
        createActivity,
        getActivities
      } as unknown as ActivitiesService,
      {} as ApiService,
      {
        get: (key: keyof typeof configuration) => {
          return configuration[key];
        }
      } as unknown as ConfigurationService,
      { gatherSymbols } as unknown as DataGatheringService,
      {
        validateActivities,
        getDataSourceForImport: jest.fn().mockReturnValue(DataSource.MANUAL)
      } as unknown as DataProviderService,
      {
        toCurrencyAtDate
      } as unknown as ExchangeRateDataService,
      marketData as unknown as MarketDataService,
      {
        getPlatforms: jest.fn().mockResolvedValue([])
      } as unknown as PlatformService,
      {} as PortfolioService,
      {
        add: addSymbolProfile,
        getCustomSymbolProfilesByNames,
        getSymbolProfiles: jest.fn().mockResolvedValue([])
      } as unknown as SymbolProfileService,
      {
        getTagsForUser: jest.fn().mockResolvedValue([])
      } as unknown as TagService
    );
  });

  describe('coordinated import profile identity', () => {
    const absent = (
      identifier: AssetProfileIdentifier
    ): ImportProfileBasis => ({
      ...identifier,
      profileId: null,
      generation: null,
      seriesGeneration: null,
      pending: false,
      profileCurrency: null,
      profileIsin: null,
      profileName: null,
      profileUserId: null
    });
    const existing = (
      identifier: AssetProfileIdentifier,
      id = 'persisted-profile'
    ): ImportProfileBasis => ({
      ...absent(identifier),
      profileId: id,
      profileCurrency: 'USD',
      profileName: 'Imported asset',
      profileUserId:
        identifier.dataSource === DataSource.MANUAL ? 'user-id' : null
    });
    const activityDto = (
      identifier: AssetProfileIdentifier,
      date = '2024-01-01T00:00:00.000Z',
      type: CreateOrderDto['type'] = 'BUY'
    ) => createActivityDto({ ...identifier, date, type });
    const created = (basis: ImportProfileBasis, date: Date, type: string) => ({
      date,
      type,
      symbolProfileId: basis.profileId,
      SymbolProfile: {
        id: basis.profileId,
        dataSource: basis.dataSource,
        symbol: basis.symbol
      },
      importedProfileBasis: basis
    });
    beforeEach(() => {
      marketData.isSplitCoordinationEnabled = true;
      createActivity.mockImplementation(
        async ({ expectedImportProfile, date, type }) =>
          created(expectedImportProfile, date, type)
      );
    });

    it('retains the original profile selection for every row and the background acquisition', async () => {
      const identifier = { dataSource: DataSource.YAHOO, symbol: 'AAPL' };
      const basis = existing(identifier);
      captureImportProfileBases.mockResolvedValue([basis]);
      await importActivities({
        activitiesDto: [
          activityDto(identifier),
          activityDto(identifier, '2024-01-02T00:00:00.000Z')
        ]
      });
      expect(captureImportProfileBases).toHaveBeenCalledTimes(1);
      expect(createActivity).toHaveBeenCalledTimes(2);
      for (const [activity] of createActivity.mock.calls)
        expect(activity.expectedImportProfile).toEqual(basis);
      expect(gatherSymbols.mock.calls[0][0].dataGatheringItems).toEqual([
        expect.objectContaining({
          ...identifier,
          expectedProfileId: basis.profileId
        })
      ]);
    });

    it('creates a MANUAL profile and initial prices together, then uses the committed identity', async () => {
      const identifier = {
        dataSource: DataSource.MANUAL,
        symbol: CUSTOM_ASSET_PROFILE_SYMBOL
      };
      const original = absent(identifier);
      const committed = existing(identifier);
      captureImportProfileBases.mockResolvedValue([original]);
      createImportedProfile.mockResolvedValue(committed);
      await importActivities({
        activitiesDto: [activityDto(identifier)],
        assetProfilesWithMarketDataDto: [
          {
            ...identifier,
            currency: 'USD',
            name: 'Imported asset',
            marketData: [{ date: '2024-01-01', marketPrice: 42 }]
          }
        ]
      });
      expect(createImportedProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          basis: original,
          userId: 'user-id',
          data: [expect.objectContaining({ ...identifier, marketPrice: 42 })]
        })
      );
      expect(addSymbolProfile).not.toHaveBeenCalled();
      expect(updateManyMarketData).not.toHaveBeenCalled();
      expect(createActivity.mock.calls[0][0].expectedImportProfile).toEqual(
        committed
      );
    });

    it('reuses a custom profile selected by name without rebinding its symbol', async () => {
      const source = { dataSource: DataSource.MANUAL, symbol: 'GF_COPX' };
      const target = {
        dataSource: DataSource.MANUAL,
        symbol: CUSTOM_ASSET_PROFILE_SYMBOL
      };
      const basis = existing(target);
      getCustomSymbolProfilesByNames.mockResolvedValue([
        { id: basis.profileId, symbol: target.symbol, name: basis.profileName }
      ]);
      captureImportProfileBases.mockImplementation(
        async (identifiers: AssetProfileIdentifier[]) =>
          identifiers.map((identifier) =>
            identifier.symbol === target.symbol ? basis : absent(identifier)
          )
      );
      await importActivities({
        activitiesDto: [activityDto(source)],
        assetProfilesWithMarketDataDto: [
          {
            ...source,
            currency: 'USD',
            name: basis.profileName,
            marketData: [{ date: '2024-01-01', marketPrice: 42 }]
          }
        ]
      });
      expect(updateImportedPrices).toHaveBeenCalledWith(
        expect.objectContaining({ basis })
      );
      expect(createImportedProfile).not.toHaveBeenCalled();
      expect(createActivity.mock.calls[0][0].expectedImportProfile).toEqual(
        basis
      );
    });

    it('rejects a name-selected profile replaced before its basis is captured', async () => {
      const source = { dataSource: DataSource.MANUAL, symbol: 'GF_COPX' };
      const target = {
        dataSource: DataSource.MANUAL,
        symbol: CUSTOM_ASSET_PROFILE_SYMBOL
      };
      const replacement = existing(target, 'replacement');
      getCustomSymbolProfilesByNames.mockResolvedValue([
        {
          id: 'selected-old-id',
          symbol: target.symbol,
          name: replacement.profileName
        }
      ]);
      captureImportProfileBases.mockImplementation(
        async (identifiers: AssetProfileIdentifier[]) =>
          identifiers.map((identifier) =>
            identifier.symbol === target.symbol
              ? replacement
              : absent(identifier)
          )
      );
      await expect(
        importActivities({
          activitiesDto: [activityDto(source)],
          assetProfilesWithMarketDataDto: [
            {
              ...source,
              currency: 'USD',
              name: replacement.profileName,
              marketData: []
            }
          ]
        })
      ).rejects.toThrow('selected custom asset profile changed');
      expect(updateImportedPrices).not.toHaveBeenCalled();
      expect(createActivity).not.toHaveBeenCalled();
    });

    it('preserves the MANUAL destination produced by a provider-labelled non-investment activity', async () => {
      const source = { dataSource: DataSource.YAHOO, symbol: 'AAPL' };
      const target = {
        dataSource: DataSource.MANUAL,
        symbol: CUSTOM_ASSET_PROFILE_SYMBOL
      };
      const sourceBasis = existing(source);
      const committed = existing(target);
      captureImportProfileBases.mockResolvedValue([sourceBasis]);
      createActivity.mockImplementationOnce(async ({ date, type }) =>
        created(committed, date, type)
      );
      await importActivities({
        activitiesDto: [
          activityDto(source, '2024-01-01T00:00:00.000Z', 'FEE'),
          activityDto(source, '2024-01-02T00:00:00.000Z', 'FEE')
        ]
      });
      expect(createActivity.mock.calls[0][0].expectedImportProfile).toEqual(
        sourceBasis
      );
      expect(createActivity.mock.calls[1][0].expectedImportProfile).toEqual(
        committed
      );
      expect(
        createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject(target);
    });
  });

  describe('getDividends', () => {
    it('returns no dividends if another request fails while the dividends are loading', async () => {
      const service = new ImportService(
        {} as AccountService,
        {
          getActivities: jest.fn().mockRejectedValue(new Error())
        } as unknown as ActivitiesService,
        {
          buildFiltersFromQueryParams: jest.fn().mockReturnValue([])
        } as unknown as ApiService,
        {} as ConfigurationService,
        {} as DataGatheringService,
        {
          getDividends: jest.fn(() => {
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve({});
              }, 10);
            });
          }),
          isPremiumRequired: jest.fn().mockReturnValue(false)
        } as unknown as DataProviderService,
        {} as ExchangeRateDataService,
        {} as MarketDataService,
        {} as PlatformService,
        {
          getAccountsWithAggregations: jest
            .fn()
            .mockResolvedValue({ accounts: [] }),
          getHolding: jest.fn().mockResolvedValue({
            dateOfFirstActivity: '2024-01-01',
            historicalData: []
          })
        } as unknown as PortfolioService,
        {
          getSymbolProfiles: jest.fn().mockResolvedValue([])
        } as unknown as SymbolProfileService,
        {} as TagService
      );

      await expect(
        service.getDividends({
          dataSource: DataSource.YAHOO,
          subscription: undefined,
          symbol: 'AAPL',
          userCurrency: 'USD',
          userId: 'user-id'
        })
      ).resolves.toEqual([]);
    });

    it('returns no dividends without a request to the data provider if Premium is required', async () => {
      const getDividends = jest.fn();
      const getHolding = jest.fn();
      const isPremiumRequired = jest.fn().mockReturnValue(true);
      const subscription = {
        type: SubscriptionType.Basic
      } as UserWithSettings['subscription'];

      const service = new ImportService(
        {} as AccountService,
        {} as ActivitiesService,
        {} as ApiService,
        {} as ConfigurationService,
        {} as DataGatheringService,
        { getDividends, isPremiumRequired } as unknown as DataProviderService,
        {} as ExchangeRateDataService,
        {} as MarketDataService,
        {} as PlatformService,
        { getHolding } as unknown as PortfolioService,
        {} as SymbolProfileService,
        {} as TagService
      );

      await expect(
        service.getDividends({
          subscription,
          dataSource: DataSource.FINANCIAL_MODELING_PREP,
          symbol: 'AAPL',
          userCurrency: 'USD',
          userId: 'user-id'
        })
      ).resolves.toEqual([]);

      expect(isPremiumRequired).toHaveBeenCalledWith({
        subscription,
        dataSource: DataSource.FINANCIAL_MODELING_PREP
      });
      expect(getDividends).not.toHaveBeenCalled();
      expect(getHolding).not.toHaveBeenCalled();
    });
  });

  describe('import', () => {
    it.each([false, true])(
      'rejects any cash backup before writes (dry run: %s)',
      async (isDryRun) => {
        await expect(
          importActivities({
            isDryRun,
            activitiesDto: [],
            accountsWithBalancesDto: [
              {
                id: 'account-id',
                name: 'Account',
                currency: 'USD',
                platformId: null,
                cashManagement: {
                  version: 1,
                  currency: 'USD',
                  defaultUpdateCash: false,
                  openingBalance: {
                    date: '2024-01-01',
                    sequence: 0,
                    balance: '0'
                  },
                  events: []
                }
              }
            ]
          })
        ).rejects.toThrow('POST /api/v1/import/restore');
        expect(createAccount).not.toHaveBeenCalled();
        expect(createActivity).not.toHaveBeenCalled();
        expect(addSymbolProfile).not.toHaveBeenCalled();
        expect(updateManyMarketData).not.toHaveBeenCalled();
        expect(gatherSymbols).not.toHaveBeenCalled();
      }
    );

    it('rejects a partial cash restore before creating an account or an activity', async () => {
      await expect(
        importActivities({
          accountsWithBalancesDto: [
            {
              id: 'account-id',
              currency: 'USD',
              name: 'Account',
              platformId: null,
              cashManagement: {
                version: 1,
                currency: 'USD',
                defaultUpdateCash: false,
                openingBalance: {
                  date: '2024-01-01',
                  sequence: 0,
                  balance: '0'
                },
                events: [
                  {
                    id: 'event',
                    orderId: 'missing-order',
                    sequence: 1,
                    type: 'MOVEMENT',
                    date: '2024-01-02',
                    amount: '-100'
                  }
                ]
              }
            }
          ],
          activitiesDto: []
        })
      ).rejects.toThrow('POST /api/v1/import/restore');
      expect(createAccount).not.toHaveBeenCalled();
      expect(createActivity).not.toHaveBeenCalled();
    });

    it('imports balances without accepting projection flags', async () => {
      const balances = [
        {
          date: '2024-01-01T00:00:00.000Z',
          isCashManagementProjection: true,
          value: 1234.56
        },
        { date: '2024-02-01T00:00:00.000Z', value: 0 }
      ];

      await importActivities({
        accountsWithBalancesDto: [
          {
            balances,
            currency: 'USD',
            id: 'account-id',
            name: 'Imported account',
            platformId: null
          }
        ],
        activitiesDto: []
      });

      expect(createAccount).toHaveBeenCalledTimes(1);
      expect(createAccount.mock.calls[0][0].data.balances.create).toStrictEqual(
        [
          { date: '2024-01-01T00:00:00.000Z', value: 1234.56 },
          { date: '2024-02-01T00:00:00.000Z', value: 0 }
        ]
      );
    });

    it('keeps the asset profile of an investment activity after a non-investment activity', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ]);

      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'FEE'
          }),
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'BUY'
          })
        ]
      });

      expect(
        createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ dataSource: DataSource.YAHOO, symbol: 'AAPL' });

      expect(getAssetProfileIdentifiers(activities)).toEqual([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ]);

      expect(gatherSymbols.mock.calls[0][0].dataGatheringItems).toEqual([
        {
          dataSource: DataSource.MANUAL,
          date: parseISO('2024-01-01T00:00:00.000Z'),
          symbol: CUSTOM_ASSET_PROFILE_SYMBOL
        },
        {
          dataSource: DataSource.YAHOO,
          date: parseISO('2024-01-02T00:00:00.000Z'),
          symbol: 'AAPL'
        }
      ]);
    });

    it('shows the custom asset profile of a non-investment activity after an investment activity', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'BUY'
          }),
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'FEE'
          })
        ]
      });

      expect(
        createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ dataSource: DataSource.YAHOO, symbol: 'AAPL' });

      expect(getAssetProfileIdentifiers(activities)).toEqual([
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);
    });

    it.each(NON_INVESTMENT_ACTIVITY_TYPES)(
      'refers the next %s activities of a data provider to the custom asset profile which createActivity() has created',
      async (type) => {
        mockCreatedAssetProfiles([
          {
            dataSource: DataSource.MANUAL,
            symbol: CUSTOM_ASSET_PROFILE_SYMBOL
          },
          { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
        ]);

        await importActivities({
          activitiesDto: [
            createActivityDto({
              type,
              dataSource: DataSource.YAHOO,
              date: '2024-01-01T00:00:00.000Z',
              symbol: 'AAPL'
            }),
            createActivityDto({
              type,
              dataSource: DataSource.YAHOO,
              date: '2024-01-02T00:00:00.000Z',
              symbol: 'AAPL'
            })
          ]
        });

        expect(
          createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
        ).toMatchObject({ symbol: CUSTOM_ASSET_PROFILE_SYMBOL });
      }
    );

    it('refers the next activities without a data source to the custom asset profile which createActivity() has created', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'Broker fee',
            type: 'FEE'
          }),
          createActivityDto({
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'Broker fee',
            type: 'FEE'
          })
        ]
      });

      expect(
        createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({
        dataSource: DataSource.MANUAL,
        symbol: CUSTOM_ASSET_PROFILE_SYMBOL
      });
    });

    it('refers the next investment activities without a data source to the custom asset profile which createActivity() has created', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'Gold',
            type: 'BUY'
          }),
          createActivityDto({
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'Gold',
            type: 'BUY'
          }),
          createActivityDto({
            date: '2024-01-03T00:00:00.000Z',
            symbol: 'Gold',
            type: 'SELL'
          })
        ]
      });

      expect(
        createActivity.mock.calls.slice(1).map(([activity]) => {
          return activity.SymbolProfile.connectOrCreate.create;
        })
      ).toMatchObject([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      expect(gatherSymbols.mock.calls[0][0].dataGatheringItems).toEqual([
        {
          dataSource: DataSource.MANUAL,
          date: parseISO('2024-01-01T00:00:00.000Z'),
          symbol: CUSTOM_ASSET_PROFILE_SYMBOL
        }
      ]);
    });

    it('creates a custom asset profile with a UUID instead of a symbol with the prefix', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [],
            name: 'Global X Copper Miners ETF',
            symbol: 'GF_COPX'
          }
        ]
      });

      const { symbol } = addSymbolProfile.mock.calls[0][0];

      expect(isUUID(symbol)).toBe(true);

      expect(
        createActivity.mock.calls[0][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ symbol, dataSource: DataSource.MANUAL });
    });

    it('keeps the symbol with the prefix as the name of a custom asset profile without a name', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [],
            symbol: 'GF_COPX'
          }
        ]
      });

      expect(addSymbolProfile.mock.calls[0][0].name).toBe('GF_COPX');
    });

    it('merges the market data of asset profiles with the same symbol with the prefix', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [{ date: '2024-01-01', marketPrice: 100 }],
            name: 'Global X Copper Miners ETF',
            symbol: 'GF_COPX'
          },
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [{ date: '2024-01-02', marketPrice: 101 }],
            name: 'Global X Copper Miners ETF',
            symbol: 'GF_COPX'
          }
        ]
      });

      const { symbol } = addSymbolProfile.mock.calls[0][0];

      expect(addSymbolProfile).toHaveBeenCalledTimes(1);

      expect(updateManyMarketData.mock.calls[0][0].data).toMatchObject([
        { symbol, date: '2024-01-01', marketPrice: 100 },
        { symbol, date: '2024-01-02', marketPrice: 101 }
      ]);

      expect(
        createActivity.mock.calls[0][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ symbol, dataSource: DataSource.MANUAL });
    });

    it('refers the next activities with a symbol with the prefix to the custom asset profile which createActivity() has created', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          }),
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ]
      });

      expect(
        createActivity.mock.calls.map(([activity]) => {
          return activity.SymbolProfile.connectOrCreate.create;
        })
      ).toMatchObject([
        { dataSource: DataSource.MANUAL, symbol: 'GF_COPX' },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);
    });

    it('propagates tax when importing an activity', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ]);

      await importActivities({
        activitiesDto: [
          {
            ...createActivityDto({
              dataSource: DataSource.YAHOO,
              date: '2024-01-01T00:00:00.000Z',
              symbol: 'AAPL',
              type: 'BUY'
            }),
            tax: 7
          }
        ]
      });

      expect(createActivity).toHaveBeenCalledTimes(1);
      expect(createActivity.mock.calls[0][0]).toMatchObject({
        fee: 0,
        quantity: 1,
        tax: 7,
        type: 'BUY',
        unitPrice: 100,
        updateAccountBalance: false
      });
    });

    it('includes tax when detecting duplicate activities', async () => {
      getActivities.mockResolvedValue({
        activities: [
          {
            assetProfile: {
              currency: 'USD',
              dataSource: DataSource.YAHOO,
              symbol: 'AAPL'
            },
            comment: undefined,
            currency: 'USD',
            date: parseISO('2024-01-01T00:00:00.000Z'),
            fee: 0,
            quantity: 1,
            tax: 7,
            type: 'BUY',
            unitPrice: 100
          } as unknown as Activity,
          {
            assetProfile: {
              currency: 'USD',
              dataSource: DataSource.YAHOO,
              symbol: 'AAPL'
            },
            comment: undefined,
            currency: 'USD',
            date: parseISO('2024-01-02T00:00:00.000Z'),
            fee: 0,
            quantity: 1,
            type: 'BUY',
            unitPrice: 100
          } as unknown as Activity
        ],
        count: 2
      });

      const activities = await importActivities({
        activitiesDto: [
          {
            ...createActivityDto({
              dataSource: DataSource.YAHOO,
              date: '2024-01-01T00:00:00.000Z',
              symbol: 'AAPL',
              type: 'BUY'
            }),
            tax: 8
          },
          {
            ...createActivityDto({
              dataSource: DataSource.YAHOO,
              date: '2024-01-01T00:00:00.000Z',
              symbol: 'AAPL',
              type: 'BUY'
            }),
            tax: 7
          },
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'BUY'
          })
        ],
        isDryRun: true
      });

      expect(activities[0].error).toBeUndefined();
      expect(activities[1].error).toEqual({ code: 'IS_DUPLICATE' });
      expect(activities[2].error).toEqual({ code: 'IS_DUPLICATE' });

      expect(activities.map(({ tax }) => tax)).toEqual([8, 7, 0]);
    });

    it('keeps the asset profiles of the activities in a dry run', async () => {
      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'FEE'
          }),
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'BUY'
          })
        ],
        isDryRun: true
      });

      expect(createActivity).not.toHaveBeenCalled();
      expect(gatherSymbols).not.toHaveBeenCalled();

      expect(getAssetProfileIdentifiers(activities)).toEqual([
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ]);
    });

    it('keeps valueInBaseCurrency undefined when exchange rate conversion fails', async () => {
      toCurrencyAtDate.mockResolvedValueOnce(undefined);

      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2025-06-08',
            symbol: 'NVDA',
            type: 'BUY'
          })
        ],
        isDryRun: true
      });

      expect(activities).toHaveLength(1);
      expect(activities[0].valueInBaseCurrency).toBeUndefined();
    });
  });

  function importActivities({
    accountsWithBalancesDto = [],
    activitiesDto,
    assetProfilesWithMarketDataDto = [],
    isDryRun
  }: {
    accountsWithBalancesDto?: CreateAccountWithBalancesDto[];
    activitiesDto: CreateOrderDto[];
    assetProfilesWithMarketDataDto?: CreateAssetProfileWithMarketDataDto[];
    isDryRun?: boolean;
  }) {
    return importService.import({
      accountsWithBalancesDto,
      activitiesDto,
      assetProfilesWithMarketDataDto,
      isDryRun,
      platformsDto: [],
      tagsDto: [],
      user: {
        id: 'user-id',
        permissions: [],
        settings: { settings: { baseCurrency: 'USD' } }
      } as unknown as UserWithSettings
    });
  }

  function mockCreatedAssetProfiles(assetProfiles: AssetProfileIdentifier[]) {
    for (const assetProfile of assetProfiles) {
      createActivity.mockImplementationOnce(
        ({
          date,
          type
        }: Parameters<ActivitiesService['createActivity']>[0]) => {
          return { date, type, SymbolProfile: assetProfile };
        }
      );
    }
  }
});

function createActivityDto({
  dataSource,
  date,
  symbol,
  type
}: Pick<CreateOrderDto, 'dataSource' | 'date' | 'symbol' | 'type'>) {
  return {
    dataSource,
    date,
    symbol,
    type,
    currency: 'USD',
    fee: 0,
    quantity: 1,
    tax: 0,
    unitPrice: 100
  } as CreateOrderDto;
}

function getAssetProfileIdentifiers(activities: Activity[]) {
  return activities.map(({ assetProfile: { dataSource, symbol } }) => {
    return { dataSource, symbol };
  });
}
