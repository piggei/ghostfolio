import { UserService } from '@ghostfolio/client/services/user/user.service';
import type { MarketSentimentResponse } from '@ghostfolio/common/interfaces';
import { permissions } from '@ghostfolio/common/permissions';
import type { FearAndGreedProviderMode } from '@ghostfolio/common/types/fear-and-greed-index.type';
import { GfBenchmarkComponent } from '@ghostfolio/ui/benchmark';
import { GfFearAndGreedGaugeComponent } from '@ghostfolio/ui/fear-and-greed-gauge';
import { GfFearAndGreedIndexComponent } from '@ghostfolio/ui/fear-and-greed-index';
import { GfLineChartComponent } from '@ghostfolio/ui/line-chart';
import { DataService } from '@ghostfolio/ui/services';
import { GfToggleComponent } from '@ghostfolio/ui/toggle';

import { TestBed } from '@angular/core/testing';
import { DeviceDetectorService } from 'ngx-device-detector';
import { BehaviorSubject, of, Subject } from 'rxjs';

import { GfMarketsComponent } from './markets.component';

jest.mock('@ghostfolio/ui/benchmark', () => ({
  GfBenchmarkComponent: class {}
}));
jest.mock('@ghostfolio/ui/line-chart', () => ({
  GfLineChartComponent: class {}
}));
jest.mock('@ghostfolio/ui/fear-and-greed-index', () => ({
  GfFearAndGreedIndexComponent: class {}
}));
jest.mock('@ghostfolio/ui/fear-and-greed-gauge', () => ({
  GfFearAndGreedGaugeComponent: class {}
}));
jest.mock('@ghostfolio/ui/toggle', () => ({ GfToggleComponent: class {} }));

describe('Markets provider selection', () => {
  function user(
    viewMode = 'DEFAULT',
    hideFearAndGreedIndex = false,
    canReadLegacy = true
  ) {
    return {
      id: 'user',
      permissions: canReadLegacy ? [permissions.readMarketDataOfMarkets] : [],
      settings: { viewMode, hideFearAndGreedIndex }
    };
  }

  async function create(
    mode: FearAndGreedProviderMode | undefined,
    ng = true,
    initialUser = user(),
    enabled = true
  ) {
    const stateChanged = new BehaviorSubject({ user: initialUser });
    const cnn = new Subject<MarketSentimentResponse>();
    const fetchMarketSentiment = jest.fn(() => cnn.asObservable());
    const fetchMarketDataOfMarkets = jest.fn(() =>
      of({
        fearAndGreedIndex: {
          STOCKS: { marketPrice: 42, historicalData: [] },
          CRYPTOCURRENCIES: { marketPrice: 61, historicalData: [] }
        }
      })
    );
    const fetchBenchmarks = jest.fn(() => of({ benchmarks: [] }));

    await TestBed.configureTestingModule({
      imports: [GfMarketsComponent],
      providers: [
        { provide: UserService, useValue: { stateChanged } },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        },
        {
          provide: DataService,
          useValue: {
            fetchInfo: () => ({
              fearAndGreedMode: mode,
              isGhostfolioNg: ng,
              globalPermissions: enabled
                ? [permissions.enableFearAndGreedIndex]
                : [],
              fearAndGreedStocksMarketPrice: 41
            }),
            fetchMarketSentiment,
            fetchMarketDataOfMarkets,
            fetchBenchmarks
          }
        }
      ]
    })
      .overrideComponent(GfMarketsComponent, {
        remove: {
          imports: [
            GfBenchmarkComponent,
            GfFearAndGreedGaugeComponent,
            GfFearAndGreedIndexComponent,
            GfLineChartComponent,
            GfToggleComponent
          ]
        }
      })
      .compileComponents();

    const fixture = TestBed.createComponent(GfMarketsComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      host,
      stateChanged,
      cnn,
      fetchMarketSentiment,
      fetchMarketDataOfMarkets,
      fetchBenchmarks
    };
  }

  it.each(['OFF', 'LEGACY', 'CNN'] as const)(
    'requests only the selected provider in %s mode',
    async (mode) => {
      const {
        host,
        fetchMarketSentiment,
        fetchMarketDataOfMarkets,
        fetchBenchmarks
      } = await create(mode);
      expect(fetchMarketSentiment).toHaveBeenCalledTimes(
        mode === 'CNN' ? 1 : 0
      );
      expect(fetchMarketDataOfMarkets).toHaveBeenCalledTimes(
        mode === 'LEGACY' ? 1 : 0
      );
      expect(host.querySelector('.legacy-sentiment') !== null).toBe(
        mode === 'LEGACY'
      );
      expect(fetchBenchmarks).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['LEGACY', 'CNN'] as const)(
    'suppresses and restores %s in Zen and with the NG preference',
    async (mode) => {
      const {
        fixture,
        stateChanged,
        fetchMarketSentiment,
        fetchMarketDataOfMarkets
      } = await create(mode, true, user('ZEN'));
      const selected =
        mode === 'CNN' ? fetchMarketSentiment : fetchMarketDataOfMarkets;
      const inactive =
        mode === 'CNN' ? fetchMarketDataOfMarkets : fetchMarketSentiment;
      expect(selected).not.toHaveBeenCalled();
      stateChanged.next({ user: user('DEFAULT', true) });
      fixture.detectChanges();
      expect(selected).not.toHaveBeenCalled();
      stateChanged.next({ user: user() });
      fixture.detectChanges();
      expect(selected).toHaveBeenCalledTimes(1);
      stateChanged.next({ user: user('ZEN', false) });
      fixture.detectChanges();
      stateChanged.next({ user: user() });
      fixture.detectChanges();
      expect(selected).toHaveBeenCalledTimes(2);
      expect(inactive).not.toHaveBeenCalled();
    }
  );

  it.each(['FEAR_GREED_FLOW', 'CNN', undefined] as const)(
    'attributes the returned source %s',
    async (source) => {
      const { cnn, fixture, host } = await create('CNN');
      cnn.next({
        sentiment: {
          historicalData: [],
          score: 54.3,
          source,
          stale: false,
          updatedAt: '2026-12-24T23:59:55.000Z'
        }
      });
      fixture.detectChanges();

      const expected =
        source === 'FEAR_GREED_FLOW'
          ? 'https://feargreedflow.com/data'
          : 'https://www.cnn.com/markets/fear-and-greed';

      const other =
        source === 'FEAR_GREED_FLOW'
          ? 'https://www.cnn.com/markets/fear-and-greed'
          : 'https://feargreedflow.com/data';

      expect(host.querySelector(`a[href="${expected}"]`)).not.toBeNull();
      expect(host.querySelector(`a[href="${other}"]`)).toBeNull();
    }
  );

  it('ignores the NG-only preference in the standard edition', async () => {
    const { fetchMarketSentiment } = await create(
      'CNN',
      false,
      user('DEFAULT', true)
    );
    expect(fetchMarketSentiment).toHaveBeenCalledTimes(1);
  });

  it('does not request legacy history without the original permission', async () => {
    const { fetchMarketDataOfMarkets, host } = await create(
      'LEGACY',
      true,
      user('DEFAULT', false, false)
    );
    expect(fetchMarketDataOfMarkets).not.toHaveBeenCalled();
    expect(host.querySelector('.legacy-sentiment')).not.toBeNull();
  });

  it('falls back to legacy for older info responses when enabled', async () => {
    const { fetchMarketDataOfMarkets, fetchMarketSentiment } =
      await create(undefined);
    expect(fetchMarketDataOfMarkets).toHaveBeenCalledTimes(1);
    expect(fetchMarketSentiment).not.toHaveBeenCalled();
  });

  it('does not fetch either provider for older disabled info responses', async () => {
    const { fetchMarketDataOfMarkets, fetchMarketSentiment } = await create(
      undefined,
      true,
      user(),
      false
    );
    expect(fetchMarketDataOfMarkets).not.toHaveBeenCalled();
    expect(fetchMarketSentiment).not.toHaveBeenCalled();
  });
});
