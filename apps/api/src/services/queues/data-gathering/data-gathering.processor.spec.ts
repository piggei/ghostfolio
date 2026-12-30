import { parseRequiredDate } from '@ghostfolio/api/helper/date.test-utils';
import { AssetProfileDelistedError } from '@ghostfolio/api/services/data-provider/errors/asset-profile-delisted.error';
import { DataGatheringItem } from '@ghostfolio/api/services/interfaces/interfaces';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import {
  getAssetProfileIdentifier,
  parseDate
} from '@ghostfolio/common/helper';

import { ConflictException } from '@nestjs/common';
import { DataSource } from '@prisma/client';
import { Job } from 'bull';

import { DataGatheringProcessor } from './data-gathering.processor';
import { DataGatheringService } from './data-gathering.service';

describe('DataGatheringProcessor', () => {
  let dataGatheringProcessor: DataGatheringProcessor;
  let dataProviderService: { getHistoricalRaw: jest.Mock };
  let gathering: { gatherAssetProfiles: jest.Mock };
  let profiles: { updateSymbolProfile: jest.Mock };
  let marketDataService: {
    isSplitCoordinationEnabled: boolean;
    captureSplitWriteFence: jest.Mock;
    withSplitWriteFence: jest.Mock;
    lockCoordinatedProfile: jest.Mock;
    replaceForSymbol: jest.Mock;
    replaceForSplitAdjustment: jest.Mock;
    updateMany: jest.Mock;
    upsertHistoricalData: jest.Mock;
  };

  const createJob = ({
    dataSource,
    date,
    symbol
  }: {
    dataSource: DataSource;
    date: string;
    symbol: string;
  }) => {
    return {
      discard: jest.fn(),
      data: {
        dataSource,
        symbol,
        date: parseRequiredDate(date).toISOString()
      }
    } as unknown as Job<DataGatheringItem>;
  };

  const mockHistoricalData = ({
    dataSource,
    prices,
    symbol
  }: {
    dataSource: DataSource;
    prices: { [date: string]: number };
    symbol: string;
  }) => {
    const assetProfileIdentifier = getAssetProfileIdentifier({
      dataSource,
      symbol
    });

    const historicalData: {
      [symbol: string]: { [date: string]: { marketPrice: number } };
    } = { [assetProfileIdentifier]: {} };

    for (const [date, marketPrice] of Object.entries(prices)) {
      historicalData[assetProfileIdentifier][date] = { marketPrice };
    }

    dataProviderService.getHistoricalRaw.mockResolvedValue(historicalData);
  };

  beforeAll(() => {
    jest
      .useFakeTimers()
      .setSystemTime(parseRequiredDate('2026-08-24').getTime());
  });

  beforeEach(() => {
    dataProviderService = { getHistoricalRaw: jest.fn() };
    marketDataService = {
      isSplitCoordinationEnabled: false,
      captureSplitWriteFence: jest.fn(),
      withSplitWriteFence: jest.fn(),
      lockCoordinatedProfile: jest.fn(),
      replaceForSymbol: jest.fn(),
      replaceForSplitAdjustment: jest.fn(),
      updateMany: jest.fn(),
      upsertHistoricalData: jest.fn()
    };

    gathering = { gatherAssetProfiles: jest.fn() };
    profiles = { updateSymbolProfile: jest.fn() };
    dataGatheringProcessor = new DataGatheringProcessor(
      gathering as unknown as DataGatheringService,
      dataProviderService as any,
      marketDataService as any,
      profiles as unknown as SymbolProfileService
    );
  });

  afterEach(() => {
    expect(marketDataService.updateMany).not.toHaveBeenCalled();
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  it.each([undefined, null, '', 'invalid'])(
    'rejects malformed historical date %s without retry or writes',
    async (date) => {
      const job = {
        id: 'MSFT-invalid',
        discard: jest.fn(),
        data: { dataSource: 'YAHOO', symbol: 'MSFT', date }
      } as unknown as Job<DataGatheringItem>;
      await expect(
        dataGatheringProcessor.gatherHistoricalMarketData(job)
      ).rejects.toThrow('Invalid historical gathering date');
      expect(job.discard).toHaveBeenCalledTimes(1);
      expect(dataProviderService.getHistoricalRaw).not.toHaveBeenCalled();
      expect(marketDataService.upsertHistoricalData).not.toHaveBeenCalled();
      expect(marketDataService.replaceForSymbol).not.toHaveBeenCalled();
      expect(
        marketDataService.replaceForSplitAdjustment
      ).not.toHaveBeenCalled();
    }
  );

  it('captures the ordinary historical basis before fetching and forwards it to persistence', async () => {
    const fence = [
      {
        dataSource: 'YAHOO' as const,
        symbol: 'AAPL',
        profileId: 'p',
        generation: 'g',
        seriesGeneration: null,
        pending: false
      }
    ];
    marketDataService.isSplitCoordinationEnabled = true;
    marketDataService.captureSplitWriteFence.mockResolvedValue(fence);
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: 'AAPL',
      prices: { '2026-08-23': 42 }
    });
    const job = createJob({
      dataSource: 'YAHOO',
      date: '2026-08-23',
      symbol: 'AAPL'
    });
    job.data.writeFence = fence;
    await dataGatheringProcessor.gatherHistoricalMarketData(job);
    expect(
      marketDataService.captureSplitWriteFence.mock.invocationCallOrder[0]
    ).toBeLessThan(
      dataProviderService.getHistoricalRaw.mock.invocationCallOrder[0]
    );
    expect(marketDataService.upsertHistoricalData).toHaveBeenCalledWith(
      expect.objectContaining({ writeFence: fence })
    );
    job.data.force = true;
    await dataGatheringProcessor.gatherHistoricalMarketData(job);
    expect(marketDataService.replaceForSymbol).toHaveBeenCalledWith(
      expect.objectContaining({ writeFence: fence })
    );
  });

  it('rejects derived jobs with missing or superseded root identity and forwards both fresh bases', async () => {
    const derived = {
      dataSource: 'YAHOO' as const,
      symbol: 'USDGBp',
      profileId: null,
      generation: null,
      seriesGeneration: null,
      pending: false
    };
    const root = { ...derived, symbol: 'USDGBP' };
    marketDataService.isSplitCoordinationEnabled = true;
    marketDataService.captureSplitWriteFence.mockResolvedValue([root, derived]);
    const job = createJob({
      dataSource: 'YAHOO',
      date: '2026-08-23',
      symbol: derived.symbol
    });
    job.data.writeFence = [derived];
    await dataGatheringProcessor.gatherHistoricalMarketData(job);
    expect(job.discard).toHaveBeenCalledTimes(1);
    expect(dataProviderService.getHistoricalRaw).not.toHaveBeenCalled();
    job.data.writeFence = [derived, root];
    marketDataService.captureSplitWriteFence.mockResolvedValue([
      { ...root, seriesGeneration: 'changed' },
      derived
    ]);
    await dataGatheringProcessor.gatherHistoricalMarketData(job);
    expect(job.discard).toHaveBeenCalledTimes(2);
    expect(dataProviderService.getHistoricalRaw).not.toHaveBeenCalled();
    marketDataService.captureSplitWriteFence.mockResolvedValue([root, derived]);
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: derived.symbol,
      prices: { '2026-08-23': 80 }
    });
    await dataGatheringProcessor.gatherHistoricalMarketData(job);
    expect(marketDataService.upsertHistoricalData).toHaveBeenCalledWith(
      expect.objectContaining({
        writeFence: [derived, root],
        includeDerivedDependencies: true
      })
    );
    job.data.force = true;
    await dataGatheringProcessor.gatherHistoricalMarketData(job);
    expect(marketDataService.replaceForSymbol).toHaveBeenCalledWith(
      expect.objectContaining({
        writeFence: [derived, root],
        includeDerivedDependencies: true
      })
    );
  });

  it('does not fetch an ordinary historical job while its split is pending', async () => {
    marketDataService.isSplitCoordinationEnabled = true;
    const job = createJob({
      dataSource: 'YAHOO',
      date: '2026-08-23',
      symbol: 'AAPL'
    });
    const basis = {
      dataSource: 'YAHOO' as const,
      symbol: 'AAPL',
      profileId: 'p',
      generation: null,
      seriesGeneration: null,
      pending: false
    };
    job.data.writeFence = [basis];
    marketDataService.captureSplitWriteFence.mockResolvedValue([
      { ...basis, pending: true }
    ]);
    await dataGatheringProcessor.gatherHistoricalMarketData(job);
    expect(job.discard).toHaveBeenCalledTimes(1);
    expect(dataProviderService.getHistoricalRaw).not.toHaveBeenCalled();
    expect(marketDataService.upsertHistoricalData).not.toHaveBeenCalled();
  });

  describe('persistent queue identity', () => {
    const basis = {
      dataSource: 'YAHOO' as const,
      symbol: 'AAPL',
      profileId: 'p',
      generation: null,
      seriesGeneration: null,
      pending: false
    };
    const jobWithFence = () => {
      const job = createJob({
        dataSource: 'YAHOO',
        date: '2026-08-23',
        symbol: 'AAPL'
      });
      job.data.writeFence = [basis];
      return job;
    };
    beforeEach(() => {
      marketDataService.isSplitCoordinationEnabled = true;
      marketDataService.captureSplitWriteFence.mockResolvedValue([basis]);
    });

    it('discards pre-upgrade metadata and historical jobs without querying providers', async () => {
      const job = jobWithFence();
      delete job.data.writeFence;
      await dataGatheringProcessor.gatherAssetProfile(job);
      await dataGatheringProcessor.gatherHistoricalMarketData(job);
      expect(job.discard).toHaveBeenCalledTimes(2);
      expect(marketDataService.captureSplitWriteFence).not.toHaveBeenCalled();
      expect(gathering.gatherAssetProfiles).not.toHaveBeenCalled();
      expect(dataProviderService.getHistoricalRaw).not.toHaveBeenCalled();
    });

    it('discards both kinds of queued jobs after an identity rotation', async () => {
      const job = jobWithFence();
      marketDataService.captureSplitWriteFence.mockResolvedValue([
        { ...basis, seriesGeneration: 'rotated' }
      ]);
      await dataGatheringProcessor.gatherAssetProfile(job);
      await dataGatheringProcessor.gatherHistoricalMarketData(job);
      expect(job.discard).toHaveBeenCalledTimes(2);
      expect(gathering.gatherAssetProfiles).not.toHaveBeenCalled();
      expect(dataProviderService.getHistoricalRaw).not.toHaveBeenCalled();
      expect(job.data.writeFence).toEqual([basis]);
    });

    it('passes the original metadata basis through a retry', async () => {
      const job = jobWithFence();
      gathering.gatherAssetProfiles.mockRejectedValueOnce(
        new Error('temporary provider error')
      );
      await expect(
        dataGatheringProcessor.gatherAssetProfile(job)
      ).rejects.toThrow('temporary provider error');
      marketDataService.captureSplitWriteFence.mockResolvedValue([
        { ...basis, profileId: 'replacement' }
      ]);
      await dataGatheringProcessor.gatherAssetProfile(job);
      expect(gathering.gatherAssetProfiles).toHaveBeenCalledTimes(1);
      expect(gathering.gatherAssetProfiles).toHaveBeenCalledWith(
        [{ dataSource: basis.dataSource, symbol: basis.symbol }],
        [basis]
      );
      expect(job.discard).toHaveBeenCalledTimes(1);
    });

    it('fences delisting for metadata and historical jobs and never calls the legacy updater', async () => {
      const job = jobWithFence();
      gathering.gatherAssetProfiles.mockRejectedValue(
        new AssetProfileDelistedError('delisted')
      );
      dataProviderService.getHistoricalRaw.mockRejectedValue(
        new AssetProfileDelistedError('delisted')
      );
      marketDataService.withSplitWriteFence.mockRejectedValueOnce(
        new ConflictException('superseded')
      );
      const update = jest.fn();
      marketDataService.withSplitWriteFence.mockImplementationOnce(
        ({ write }) => write({ symbolProfile: { update } })
      );
      await dataGatheringProcessor.gatherAssetProfile(job);
      await dataGatheringProcessor.gatherHistoricalMarketData(job);
      expect(marketDataService.withSplitWriteFence).toHaveBeenCalledTimes(2);
      expect(
        marketDataService.withSplitWriteFence.mock.calls[0][0].fence
      ).toEqual([basis]);
      expect(update).toHaveBeenCalledWith({
        where: { id: basis.profileId },
        data: { isActive: false }
      });
      expect(profiles.updateSymbolProfile).not.toHaveBeenCalled();
      expect(job.discard).toHaveBeenCalledTimes(2);
    });
  });

  describe('generation-specific split jobs', () => {
    const splitAdjustment = {
      generation: 'c501e2c3-b19f-4e16-a26d-cf9712871043',
      symbolProfileId: 'profile-a'
    };
    const job = () => {
      const result = createJob({
        dataSource: 'YAHOO',
        date: '2026-08-23',
        symbol: 'AAPL'
      });
      result.data.force = true;
      result.data.splitAdjustment = splitAdjustment;
      return result;
    };

    it('persists only through the generation-aware replacement', async () => {
      mockHistoricalData({
        dataSource: 'YAHOO',
        symbol: 'AAPL',
        prices: { '2026-08-23': 42 }
      });
      await dataGatheringProcessor.gatherHistoricalMarketData(job());
      expect(marketDataService.replaceForSplitAdjustment).toHaveBeenCalledWith({
        ...splitAdjustment,
        dataSource: 'YAHOO',
        symbol: 'AAPL',
        data: [
          {
            date: parseDate('2026-08-23'),
            isCarriedForward: false,
            marketPrice: 42
          }
        ]
      });
      expect(marketDataService.replaceForSymbol).not.toHaveBeenCalled();
      expect(marketDataService.upsertHistoricalData).not.toHaveBeenCalled();
    });

    it('propagates a superseded generation without falling back to ordinary writes', async () => {
      mockHistoricalData({
        dataSource: 'YAHOO',
        symbol: 'AAPL',
        prices: { '2026-08-23': 42 }
      });
      marketDataService.replaceForSplitAdjustment.mockRejectedValue(
        new Error('Superseded split adjustment generation')
      );
      await expect(
        dataGatheringProcessor.gatherHistoricalMarketData(job())
      ).rejects.toThrow('Superseded');
      expect(marketDataService.replaceForSymbol).not.toHaveBeenCalled();
      expect(marketDataService.upsertHistoricalData).not.toHaveBeenCalled();
    });

    it('rejects invalid provider observations instead of carrying a price forward', async () => {
      mockHistoricalData({
        dataSource: 'YAHOO',
        symbol: 'AAPL',
        prices: { '2026-08-23': 0 }
      });
      await expect(
        dataGatheringProcessor.gatherHistoricalMarketData(job())
      ).rejects.toThrow('Invalid provider price');
      expect(
        marketDataService.replaceForSplitAdjustment
      ).not.toHaveBeenCalled();
    });
  });

  it('discards an ordinary historical job superseded during persistence', async () => {
    const basis = {
      dataSource: 'YAHOO' as const,
      symbol: 'AAPL',
      profileId: 'p',
      generation: 'g',
      seriesGeneration: null,
      pending: false
    };
    marketDataService.isSplitCoordinationEnabled = true;
    marketDataService.captureSplitWriteFence.mockResolvedValue([basis]);
    marketDataService.upsertHistoricalData.mockRejectedValueOnce(
      new ConflictException('Superseded historical basis')
    );
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: 'AAPL',
      prices: { '2026-08-23': 42 }
    });
    const job = createJob({
      dataSource: 'YAHOO',
      date: '2026-08-23',
      symbol: 'AAPL'
    });
    job.data.writeFence = [basis];
    const discard = jest.fn();
    job.discard = discard;

    await dataGatheringProcessor.gatherHistoricalMarketData(job);

    expect(discard).toHaveBeenCalledTimes(1);
    expect(marketDataService.upsertHistoricalData).toHaveBeenCalledTimes(1);
    expect(marketDataService.replaceForSymbol).not.toHaveBeenCalled();
    expect(marketDataService.replaceForSplitAdjustment).not.toHaveBeenCalled();
  });

  it('keeps forced historical gathering on the replacement path', async () => {
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: 'AAPL',
      prices: { '2026-08-23': 42 }
    });
    const job = createJob({
      dataSource: 'YAHOO',
      date: '2026-08-23',
      symbol: 'AAPL'
    });
    job.data.force = true;

    await dataGatheringProcessor.gatherHistoricalMarketData(job);

    expect(marketDataService.replaceForSymbol).toHaveBeenCalledTimes(1);
    expect(marketDataService.upsertHistoricalData).not.toHaveBeenCalled();
    expect(marketDataService.replaceForSplitAdjustment).not.toHaveBeenCalled();
  });

  it('writes an all-real series without carried forward market prices', async () => {
    mockHistoricalData({
      dataSource: 'COINGECKO',
      symbol: 'bitcoin',
      prices: {
        '2026-08-17': 1,
        '2026-08-18': 2,
        '2026-08-19': 3,
        '2026-08-20': 4,
        '2026-08-21': 5,
        '2026-08-22': 6,
        '2026-08-23': 7
      }
    });

    await dataGatheringProcessor.gatherHistoricalMarketData(
      createJob({
        dataSource: 'COINGECKO',
        date: '2026-08-17',
        symbol: 'bitcoin'
      })
    );

    const { data } = marketDataService.upsertHistoricalData.mock.calls[0][0];

    expect(data).toHaveLength(7);
    expect(
      data.every(({ isCarriedForward }) => {
        return isCarriedForward === false;
      })
    ).toBe(true);
  });

  it('fills an interior gap with carried forward market prices', async () => {
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: 'AAPL',
      prices: {
        '2026-08-17': 1,
        '2026-08-18': 2,
        '2026-08-21': 5,
        '2026-08-22': 6,
        '2026-08-23': 7
      }
    });

    await dataGatheringProcessor.gatherHistoricalMarketData(
      createJob({ dataSource: 'YAHOO', date: '2026-08-17', symbol: 'AAPL' })
    );

    const { data } = marketDataService.upsertHistoricalData.mock.calls[0][0];

    expect(data).toEqual([
      expect.objectContaining({
        date: parseDate('2026-08-17'),
        isCarriedForward: false,
        marketPrice: 1
      }),
      expect.objectContaining({
        date: parseDate('2026-08-18'),
        isCarriedForward: false,
        marketPrice: 2
      }),
      expect.objectContaining({
        date: parseDate('2026-08-19'),
        isCarriedForward: true,
        marketPrice: 2
      }),
      expect.objectContaining({
        date: parseDate('2026-08-20'),
        isCarriedForward: true,
        marketPrice: 2
      }),
      expect.objectContaining({
        date: parseDate('2026-08-21'),
        isCarriedForward: false,
        marketPrice: 5
      }),
      expect.objectContaining({
        date: parseDate('2026-08-22'),
        isCarriedForward: false,
        marketPrice: 6
      }),
      expect.objectContaining({
        date: parseDate('2026-08-23'),
        isCarriedForward: false,
        marketPrice: 7
      })
    ]);
  });

  it('fills a trailing gap with carried forward market prices', async () => {
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: 'AAPL',
      prices: {
        '2026-08-17': 1,
        '2026-08-18': 2,
        '2026-08-19': 3,
        '2026-08-20': 4,
        '2026-08-21': 5
      }
    });

    await dataGatheringProcessor.gatherHistoricalMarketData(
      createJob({ dataSource: 'YAHOO', date: '2026-08-17', symbol: 'AAPL' })
    );

    const { data } = marketDataService.upsertHistoricalData.mock.calls[0][0];

    expect(data).toHaveLength(7);
    expect(data.slice(5)).toEqual([
      expect.objectContaining({
        date: parseDate('2026-08-22'),
        isCarriedForward: true,
        marketPrice: 5
      }),
      expect.objectContaining({
        date: parseDate('2026-08-23'),
        isCarriedForward: true,
        marketPrice: 5
      })
    ]);
  });

  it('does not fill a leading gap', async () => {
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: 'AAPL',
      prices: {
        '2026-08-19': 3,
        '2026-08-20': 4,
        '2026-08-21': 5,
        '2026-08-22': 6,
        '2026-08-23': 7
      }
    });

    await dataGatheringProcessor.gatherHistoricalMarketData(
      createJob({ dataSource: 'YAHOO', date: '2026-08-17', symbol: 'AAPL' })
    );

    const { data } = marketDataService.upsertHistoricalData.mock.calls[0][0];

    expect(data).toHaveLength(5);
    expect(data[0]).toEqual(
      expect.objectContaining({
        date: parseDate('2026-08-19'),
        isCarriedForward: false,
        marketPrice: 3
      })
    );
  });

  it('labels a market price of 0 from the data provider as carried forward', async () => {
    mockHistoricalData({
      dataSource: 'YAHOO',
      symbol: 'AAPL',
      prices: {
        '2026-08-17': 1,
        '2026-08-18': 2,
        '2026-08-19': 0,
        '2026-08-20': 4,
        '2026-08-21': 5,
        '2026-08-22': 6,
        '2026-08-23': 7
      }
    });

    await dataGatheringProcessor.gatherHistoricalMarketData(
      createJob({ dataSource: 'YAHOO', date: '2026-08-17', symbol: 'AAPL' })
    );

    const { data } = marketDataService.upsertHistoricalData.mock.calls[0][0];

    expect(data[2]).toEqual(
      expect.objectContaining({
        date: parseDate('2026-08-19'),
        isCarriedForward: true,
        marketPrice: 2
      })
    );
  });
});
