import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { AssetProfileDelistedError } from '@ghostfolio/api/services/data-provider/errors/asset-profile-delisted.error';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import {
  HistoricalMarketData,
  MarketDataService,
  SplitWriteBasis,
  marketAcquisitionIdentifiers
} from '@ghostfolio/api/services/market-data/market-data.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import {
  DATA_GATHERING_QUEUE,
  DEFAULT_PROCESSOR_GATHER_ASSET_PROFILE_CONCURRENCY,
  DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_CONCURRENCY,
  GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
  GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME
} from '@ghostfolio/common/config';
import {
  DATE_FORMAT,
  getAssetProfileIdentifier,
  getStartOfUtcDate
} from '@ghostfolio/common/helper';
import { AssetProfileIdentifier } from '@ghostfolio/common/interfaces';

import { utc } from '@date-fns/utc';
import { Process, Processor } from '@nestjs/bull';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Job } from 'bull';
import { addDays, format, isBefore, parseISO } from 'date-fns';

import { DataGatheringService } from './data-gathering.service';

@Injectable()
@Processor(DATA_GATHERING_QUEUE)
export class DataGatheringProcessor {
  private readonly logger = new Logger(DataGatheringProcessor.name);

  public constructor(
    private readonly dataGatheringService: DataGatheringService,
    private readonly dataProviderService: DataProviderService,
    private readonly marketDataService: MarketDataService,
    private readonly symbolProfileService: SymbolProfileService
  ) {}

  private async isCurrentJob(
    data: DataGatheringItem,
    requireProfile: boolean
  ): Promise<boolean> {
    const identifier = { dataSource: data.dataSource, symbol: data.symbol };
    const identifiers = requireProfile
      ? [identifier]
      : marketAcquisitionIdentifiers(identifier);
    const fence = data.writeFence ?? [];
    const basis = fence.find(
      (item) =>
        item.dataSource === data.dataSource && item.symbol === data.symbol
    );
    if (
      fence.length !== identifiers.length ||
      !basis ||
      basis.pending ||
      (requireProfile && !basis.profileId)
    )
      return false;
    const current =
      await this.marketDataService.captureSplitWriteFence(identifiers);
    return (
      current.length === identifiers.length &&
      identifiers.every((item) => {
        const before = fence.find(
          (entry) =>
            entry.dataSource === item.dataSource && entry.symbol === item.symbol
        );
        const after = current.find(
          (entry) =>
            entry.dataSource === item.dataSource && entry.symbol === item.symbol
        );
        return (
          !!before &&
          !!after &&
          !before.pending &&
          !after.pending &&
          before.profileId === after.profileId &&
          before.generation === after.generation &&
          before.seriesGeneration === after.seriesGeneration
        );
      })
    );
  }

  private async markDelisted(
    identifier: AssetProfileIdentifier,
    fence?: SplitWriteBasis[]
  ) {
    if (!this.marketDataService.isSplitCoordinationEnabled) {
      await this.symbolProfileService.updateSymbolProfile(identifier, {
        isActive: false
      });
      return;
    }
    const basis = fence?.find(
      (item) =>
        item.dataSource === identifier.dataSource &&
        item.symbol === identifier.symbol
    );
    if (!basis?.profileId || !fence) return;
    const profileId = basis.profileId;
    try {
      const write = async (prisma: Prisma.TransactionClient) => {
        await this.marketDataService.lockCoordinatedProfile(
          prisma,
          profileId,
          identifier
        );
        await prisma.symbolProfile.update({
          where: { id: profileId },
          data: { isActive: false }
        });
      };
      if (fence.length > 1) {
        await this.marketDataService.withSplitWriteFences({
          identifiers: marketAcquisitionIdentifiers(identifier),
          fence,
          write
        });
      } else {
        await this.marketDataService.withSplitWriteFence({
          identifier,
          fence,
          write
        });
      }
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
    }
  }

  @Process({
    concurrency: parseInt(
      process.env.PROCESSOR_GATHER_ASSET_PROFILE_CONCURRENCY ??
        DEFAULT_PROCESSOR_GATHER_ASSET_PROFILE_CONCURRENCY.toString(),
      10
    ),
    name: GATHER_ASSET_PROFILE_PROCESS_JOB_NAME
  })
  public async gatherAssetProfile(job: Job<DataGatheringItem>) {
    const { dataSource, symbol } = job.data;

    try {
      this.logger.log(
        `Asset profile data gathering has been started for ${symbol} (${dataSource})`
      );

      if (this.marketDataService.isSplitCoordinationEnabled) {
        if (!(await this.isCurrentJob(job.data, true))) return job.discard();
        await this.dataGatheringService.gatherAssetProfiles(
          [{ dataSource, symbol }],
          job.data.writeFence
        );
      } else {
        await this.dataGatheringService.gatherAssetProfiles([job.data]);
      }

      this.logger.log(
        `Asset profile data gathering has been completed for ${symbol} (${dataSource})`
      );
    } catch (error) {
      if (error instanceof AssetProfileDelistedError) {
        await this.markDelisted({ dataSource, symbol }, job.data.writeFence);

        this.logger.log(
          `Asset profile data gathering has been discarded for ${symbol} (${dataSource})`
        );

        return job.discard();
      }

      if (
        this.marketDataService.isSplitCoordinationEnabled &&
        error instanceof ConflictException
      )
        return job.discard();
      this.logger.error(error.message);

      throw error;
    }
  }

  @Process({
    concurrency: parseInt(
      process.env.PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_CONCURRENCY ??
        DEFAULT_PROCESSOR_GATHER_HISTORICAL_MARKET_DATA_CONCURRENCY.toString(),
      10
    ),
    name: GATHER_HISTORICAL_MARKET_DATA_PROCESS_JOB_NAME
  })
  public async gatherHistoricalMarketData(job: Job<DataGatheringItem>) {
    const { dataSource, date, force, splitAdjustment, symbol } = job.data;

    try {
      const coordinated =
        !splitAdjustment && this.marketDataService.isSplitCoordinationEnabled;
      if (coordinated && !(await this.isCurrentJob(job.data, false)))
        return job.discard();
      const writeFence = coordinated ? job.data.writeFence : undefined;

      const serializedDate: unknown = date;
      const parsedDate =
        typeof serializedDate === 'string'
          ? parseISO(serializedDate)
          : undefined;

      if (!parsedDate || !Number.isFinite(parsedDate.getTime())) {
        await job.discard();
        throw new Error(
          `Invalid historical gathering date for ${symbol} (${dataSource}), job ${job.id}`
        );
      }

      let currentDate = parsedDate;
      if (
        splitAdjustment &&
        (!force || !Number.isFinite(currentDate.getTime()))
      ) {
        throw new Error('Invalid split adjustment job');
      }

      this.logger.log(
        `Historical market data gathering has been started for ${symbol} (${dataSource}) at ${format(
          currentDate,
          DATE_FORMAT,
          { in: utc }
        )}${force ? ' (forced update)' : ''}`
      );

      const historicalData = await this.dataProviderService.getHistoricalRaw({
        assetProfileIdentifiers: [{ dataSource, symbol }],
        from: currentDate,
        to: new Date()
      });

      const assetProfileIdentifier = getAssetProfileIdentifier({
        dataSource,
        symbol
      });

      const data: HistoricalMarketData[] = [];
      const startOfUtcDateOfToday = getStartOfUtcDate(new Date());
      let lastMarketPrice: number | undefined;

      while (isBefore(currentDate, startOfUtcDateOfToday)) {
        const marketPriceOfDataProvider =
          historicalData[assetProfileIdentifier]?.[
            format(currentDate, DATE_FORMAT, { in: utc })
          ]?.marketPrice;

        if (
          splitAdjustment &&
          marketPriceOfDataProvider !== undefined &&
          (!Number.isFinite(marketPriceOfDataProvider) ||
            marketPriceOfDataProvider <= 0)
        ) {
          throw new Error('Invalid provider price in split adjustment');
        }

        if (marketPriceOfDataProvider) {
          lastMarketPrice = marketPriceOfDataProvider;
        }

        if (lastMarketPrice) {
          data.push({
            dataSource,
            symbol,
            date: getStartOfUtcDate(currentDate),
            isCarriedForward: lastMarketPrice !== marketPriceOfDataProvider,
            marketPrice: lastMarketPrice,
            state: 'CLOSE'
          });
        }

        currentDate = addDays(currentDate, 1, { in: utc });
      }

      if (splitAdjustment) {
        await this.marketDataService.replaceForSplitAdjustment({
          data: data.map((observation) => ({
            date: observation.date,
            isCarriedForward: observation.isCarriedForward,
            marketPrice: observation.marketPrice
          })),
          dataSource,
          symbol,
          ...splitAdjustment
        });
      } else if (force) {
        await this.marketDataService.replaceForSymbol({
          data,
          dataSource,
          symbol,
          ...(writeFence
            ? { writeFence, includeDerivedDependencies: true }
            : {})
        });
      } else {
        await this.marketDataService.upsertHistoricalData({
          data,
          ...(writeFence
            ? { writeFence, includeDerivedDependencies: true }
            : {})
        });
      }

      this.logger.log(
        `Historical market data gathering has been completed for ${symbol} (${dataSource}) at ${format(
          currentDate,
          DATE_FORMAT,
          { in: utc }
        )}`
      );
    } catch (error) {
      if (!splitAdjustment && error instanceof AssetProfileDelistedError) {
        await this.markDelisted({ dataSource, symbol }, job.data.writeFence);

        this.logger.log(
          `Historical market data gathering has been discarded for ${symbol} (${dataSource})`
        );

        return job.discard();
      }

      if (
        !splitAdjustment &&
        this.marketDataService.isSplitCoordinationEnabled &&
        error instanceof ConflictException
      )
        return job.discard();
      this.logger.error(error.message);

      throw error;
    }
  }
}
