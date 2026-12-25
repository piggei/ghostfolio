import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { FetchService } from '@ghostfolio/api/services/fetch/fetch.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';

import { CnnMarketSentimentService } from './cnn-market-sentiment.service';

jest.mock('@ghostfolio/api/services/fetch/fetch.service', () => {
  return { FetchService: jest.fn() };
});

describe('CnnMarketSentimentService', () => {
  const now = Date.parse('2026-12-24T18:00:00Z');
  const minute = 60_000;
  let mode: 'OFF' | 'LEGACY' | 'CNN';
  let fetch: jest.Mock;
  let get: jest.Mock;
  let set: jest.Mock;
  let configuration: ConfigurationService;
  let provider: CnnMarketSentimentService;

  const response = (score = 54, timestamp = now) =>
    new Response(
      JSON.stringify({
        fear_and_greed: { score, timestamp: new Date(timestamp).toISOString() },
        fear_and_greed_historical: { data: [{ x: now - 86_400_000, y: 45 }] }
      })
    );

  const createProvider = () =>
    new CnnMarketSentimentService(
      configuration,
      { fetch } as unknown as FetchService,
      { get, set } as unknown as RedisCacheService
    );

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(now);
    mode = 'CNN';
    fetch = jest.fn().mockImplementation(async () => response());
    get = jest.fn().mockResolvedValue(undefined);
    set = jest.fn().mockResolvedValue(undefined);
    configuration = {
      get: () => 3000,
      getFearAndGreedMode: () => mode
    } as unknown as ConfigurationService;
    provider = createProvider();
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(['OFF', 'LEGACY'] as const)(
    'does not access cache or network in %s mode',
    async (inactiveMode) => {
      mode = inactiveMode;
      expect(await provider.get()).toBeUndefined();
      expect(get).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it('coalesces concurrent cold requests and caches the validated response', async () => {
    const results = await Promise.all([
      provider.get(),
      provider.get(),
      provider.get()
    ]);
    expect(results).toEqual(Array(3).fill(results[0]));
    expect(results[0]).toMatchObject({ score: 54, stale: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][2]).toEqual({ allowWebFetch: false });
    expect(set).toHaveBeenCalledTimes(1);
    await provider.get();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reuses shared cache in another instance', async () => {
    await provider.get();
    get.mockResolvedValue(set.mock.calls[0][1]);
    expect(await createProvider().get()).toMatchObject({
      score: 54,
      stale: false
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retains the last good value on HTTP failure and backs off', async () => {
    await provider.get();
    jest.spyOn(Date, 'now').mockReturnValue(now + 31 * minute);
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect(await provider.get()).toMatchObject({ score: 54, stale: true });
    expect(await provider.get()).toMatchObject({ score: 54, stale: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('returns unavailable without a valid cached response', async () => {
    fetch.mockResolvedValueOnce(new Response(null, { status: 418 }));
    expect(await provider.get()).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
  });

  it('does not replace a good cache with invalid or regressing data', async () => {
    await provider.get();
    jest.spyOn(Date, 'now').mockReturnValue(now + 31 * minute);
    fetch.mockResolvedValueOnce(response(101));
    expect(await provider.get()).toMatchObject({ score: 54, stale: true });
    jest.spyOn(Date, 'now').mockReturnValue(now + 37 * minute);
    fetch.mockResolvedValueOnce(response(33, now - minute));
    expect(await provider.get()).toMatchObject({ score: 54, stale: true });
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('continues serving a valid response during cache failures', async () => {
    get.mockRejectedValue(new Error('Redis unavailable'));
    set.mockRejectedValue(new Error('Redis unavailable'));
    expect(await provider.get()).toMatchObject({ score: 54 });
    expect(await provider.get()).toMatchObject({ score: 54 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('expires the last good observation after seven days', async () => {
    await provider.get();
    jest.spyOn(Date, 'now').mockReturnValue(now + 7 * 86_400_000);
    fetch.mockRejectedValue(new Error('offline'));
    expect(await provider.get()).toBeUndefined();
  });
});
