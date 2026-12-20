import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { environment } from '@ghostfolio/api/environments/environment';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';
import {
  ExportResponse,
  Filter,
  UserSettings
} from '@ghostfolio/common/interfaces';

import { Injectable, Optional } from '@nestjs/common';
import { Platform, Prisma, Type as ActivityType } from '@prisma/client';
import { groupBy, uniqBy } from 'lodash-es';

@Injectable()
export class ExportService {
  public constructor(
    private readonly accountService: AccountService,
    private readonly activitiesService: ActivitiesService,
    private readonly marketDataService: MarketDataService,
    private readonly tagService: TagService,
    private readonly cashManagementService?: CashManagementService,
    @Optional() private readonly configuration?: ConfigurationService
  ) {}

  public async export({
    activityIds,
    activityTypes,
    endDate,
    filters,
    startDate,
    userId,
    userSettings
  }: {
    activityIds?: string[];
    activityTypes?: ActivityType[];
    endDate?: Date;
    filters?: Filter[];
    startDate?: Date;
    userId: string;
    userSettings: UserSettings;
  }): Promise<ExportResponse> {
    const { ACCOUNT: filtersByAccount = [] } = groupBy(filters, ({ type }) => {
      return type;
    });
    const platformsMap: { [platformId: string]: Platform } = {};
    const userCurrency = userSettings?.baseCurrency ?? DEFAULT_CURRENCY;

    let { activities } = await this.activitiesService.getActivities({
      endDate,
      filters,
      startDate,
      userCurrency,
      userId,
      includeDrafts: true,
      sortColumn: 'date',
      sortDirection: 'asc',
      types: activityTypes,
      withExcludedAccountsAndActivities: true
    });

    if (activityIds?.length) {
      activities = activities.filter(({ id }) => {
        return activityIds.includes(id);
      });
    }

    const where: Prisma.AccountWhereInput = { userId };

    if (filtersByAccount.length > 0) {
      where.id = {
        in: filtersByAccount.map(({ id }) => {
          return id;
        })
      };
    }

    const isFilteredExport =
      (activityIds?.length ?? 0) > 0 ||
      (activityTypes?.length ?? 0) > 0 ||
      (filters?.length ?? 0) > 0 ||
      Boolean(endDate) ||
      Boolean(startDate);

    const accounts = (
      await this.accountService.accounts({
        where,
        include: {
          balances: true,
          platform: true,
          tags: true
        },
        orderBy: {
          name: 'asc'
        }
      })
    )
      .filter(({ id }) => {
        return isFilteredExport
          ? activities.some(({ accountId }) => {
              return accountId === id;
            })
          : true;
      })
      .map(
        ({
          balances = [],
          comment,
          currency,
          id,
          name,
          platform,
          platformId,
          tags = []
        }): ExportResponse['accounts'][number] => {
          if (platformId && platform) {
            platformsMap[platformId] = platform;
          }

          return {
            balances: balances.map(
              ({ comment: balanceComment, date, value }) => {
                return {
                  ...(balanceComment ? { comment: balanceComment } : {}),
                  value,
                  date: date.toISOString()
                };
              }
            ),
            comment,
            currency,
            id,
            name,
            platformId,
            tags: tags.map(({ id: tagId }) => {
              return tagId;
            })
          };
        }
      );

    if (this.cashManagementService && !isFilteredExport) {
      for (const account of accounts) {
        const snapshot = await this.cashManagementService.getPersisted({
          accountId: account.id,
          userId
        });
        if (this.cashManagementService.exportBrokerProvenance) {
          const provenance =
            await this.cashManagementService.exportBrokerProvenance({
              accountId: account.id,
              userId
            });
          if (provenance.length) account.brokerImports = provenance;
        }
        if (snapshot) {
          account.cashManagement = {
            version: 2,
            currency: snapshot.currency,
            defaultUpdateCash: snapshot.defaultUpdateCash,
            includeCashInPortfolio: snapshot.includeCashInPortfolio,
            isAutomaticOpening: snapshot.isAutomaticOpening,
            openingBalance: snapshot.openingBalance,
            events: snapshot.events
          };
        }
      }
    }

    const customAssetProfiles = uniqBy(
      activities
        .map(({ assetProfile }) => {
          return assetProfile;
        })
        .filter(({ userId: assetProfileUserId }) => {
          return assetProfileUserId === userId;
        }),
      ({ id }) => {
        return id;
      }
    );

    const marketDataByAssetProfile = Object.fromEntries(
      await Promise.all(
        customAssetProfiles.map(async ({ dataSource, id, symbol }) => {
          const marketData = (
            await this.marketDataService.marketDataItems({
              where: { dataSource, symbol }
            })
          ).map(({ date, marketPrice }) => ({
            date: date.toISOString(),
            marketPrice
          }));

          return [id, marketData] as const;
        })
      )
    );

    const tags = (await this.tagService.getTagsForUser(userId))
      .filter(({ id, isUsed }) => {
        return (
          isUsed &&
          (accounts.some(({ tags: tagIds = [] }) => {
            return tagIds.includes(id);
          }) ||
            activities.some((activity) => {
              return (activity.tags ?? []).some(({ id: tagId }) => {
                return tagId === id;
              });
            }))
        );
      })
      .map(({ id, name }) => {
        return {
          id,
          name
        };
      });

    return {
      meta: {
        date: new Date().toISOString(),
        version: environment.version,
        ...(this.configuration?.get('GHOSTFOLIO_NG')
          ? {
              distribution: 'GHOSTFOLIO_NG' as const,
              formatVersion: 1 as const
            }
          : {})
      },
      accounts,
      assetProfiles: customAssetProfiles.map(
        ({
          assetClass,
          assetSubClass,
          comment,
          countries,
          currency,
          cusip,
          dataSource,
          figi,
          figiComposite,
          figiShareClass,
          holdings,
          id,
          isActive,
          isin,
          name,
          sectors,
          symbol,
          url
        }) => {
          return {
            assetClass,
            assetSubClass,
            comment: comment ?? null,
            countries: countries as unknown as Prisma.JsonArray,
            currency: currency ?? '',
            cusip: cusip ?? null,
            dataSource,
            figi: figi ?? null,
            figiComposite: figiComposite ?? null,
            figiShareClass: figiShareClass ?? null,
            holdings: holdings as unknown as Prisma.JsonArray,
            isActive,
            isin: isin ?? null,
            marketData: marketDataByAssetProfile[id],
            name: name ?? null,
            sectors: sectors as unknown as Prisma.JsonArray,
            symbol,
            url: url ?? null
          };
        }
      ),
      platforms: Object.values(platformsMap),
      tags,
      activities: activities.map(
        ({
          accountId,
          assetProfile,
          comment,
          currency,
          date,
          fee,
          id,
          quantity,
          tax,
          tags: currentTags = [],
          type,
          unitPrice
        }) => {
          return {
            accountId,
            comment,
            fee,
            id,
            quantity,
            tax,
            type,
            unitPrice,
            currency: currency ?? assetProfile.currency ?? null,
            dataSource: assetProfile.dataSource,
            date: date.toISOString(),
            symbol: assetProfile.symbol,
            tags: currentTags.map(({ id: tagId }) => {
              return tagId;
            })
          };
        }
      ),
      user: {
        settings: {
          currency: userCurrency,
          performanceCalculationType: userSettings?.performanceCalculationType
        }
      }
    };
  }
}
