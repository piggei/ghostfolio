import { LayoutService } from '@ghostfolio/client/core/layout.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { User, UserSettings } from '@ghostfolio/common/interfaces';
import { DataService } from '@ghostfolio/ui/services';

import { BreakpointObserver } from '@angular/cdk/layout';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DeviceDetectorService } from 'ngx-device-detector';
import { BehaviorSubject, of, Subject } from 'rxjs';

import { GfHomeOverviewComponent } from './home-overview.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('ionicons/icons', () => ({ arrowForwardOutline: '' }));

describe('Home overview visibility and optional requests', () => {
  const chart = [
    { date: '2026-01-02', netPerformanceInPercentageWithCurrencyEffect: 0.1 }
  ];
  const response = {
    chart,
    errors: [],
    performance: { currentValueInBaseCurrency: 100 }
  };

  function setup(settings: UserSettings = {}, wide = true) {
    const makeUser = (preferences: UserSettings) =>
      ({
        activitiesCount: 1,
        settings: { baseCurrency: 'EUR', dateRange: '1y', ...preferences }
      }) as User;
    const state = new BehaviorSubject({ user: makeUser(settings) });
    const breakpoint = new BehaviorSubject({ matches: wide });
    const reload = new Subject<void>();
    const fetchPortfolioHoldings = jest
      .fn()
      .mockReturnValue(of({ holdings: [] }));
    const fetchPortfolioPerformance = jest.fn().mockReturnValue(of(response));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: BreakpointObserver,
          useValue: {
            isMatched: () => breakpoint.value.matches,
            observe: () => breakpoint
          }
        },
        {
          provide: DataService,
          useValue: { fetchPortfolioHoldings, fetchPortfolioPerformance }
        },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        },
        {
          provide: ImpersonationStorageService,
          useValue: { onChangeHasImpersonation: () => of(false) }
        },
        { provide: LayoutService, useValue: { shouldReloadContent$: reload } },
        { provide: Router, useValue: {} },
        { provide: UserService, useValue: { stateChanged: state } }
      ]
    });
    const component = TestBed.runInInjectionContext(
      () => new GfHomeOverviewComponent()
    );
    component.ngOnInit();
    return {
      component,
      breakpoint,
      reload,
      fetchPortfolioHoldings,
      fetchPortfolioPerformance,
      setSettings: (preferences: UserSettings) =>
        state.next({ user: makeUser(preferences) })
    };
  }

  it.each([undefined, false])(
    'loads only the overview range with legacy flag %s',
    (isExperimentalFeatures) => {
      const { component, fetchPortfolioHoldings, fetchPortfolioPerformance } =
        setup({ isExperimentalFeatures });
      expect(component['showOverviewHoldings']()).toBe(true);
      expect(fetchPortfolioHoldings).toHaveBeenCalledTimes(1);
      expect(fetchPortfolioPerformance.mock.calls).toEqual([[{ range: '1y' }]]);
    }
  );

  it('keeps holdings visibility independent of the PnL page', () => {
    const { component, fetchPortfolioHoldings, fetchPortfolioPerformance } =
      setup({ hideOverviewHoldings: true });
    expect(component['showOverviewHoldings']()).toBe(false);
    expect(fetchPortfolioHoldings).not.toHaveBeenCalled();
    expect(fetchPortfolioPerformance).toHaveBeenCalledTimes(1);
  });

  it('does not request calendar history regardless of the PnL preference', () => {
    const { fetchPortfolioPerformance, setSettings } = setup();
    setSettings({ hidePnlCalendar: true });
    expect(fetchPortfolioPerformance.mock.calls).toEqual([
      [{ range: '1y' }],
      [{ range: '1y' }]
    ]);
  });

  it('hides holdings in Zen mode', () => {
    const { component, fetchPortfolioHoldings } = setup({ viewMode: 'ZEN' });
    expect(component['showOverviewHoldings']()).toBe(false);
    expect(fetchPortfolioHoldings).not.toHaveBeenCalled();
  });

  it('keeps presenter mode without monetary details', () => {
    const { component } = setup({ isRestrictedView: true });
    expect(component['showDetails']()).toBe(false);
  });

  it('requests max only once when it is the overview range', () => {
    const { fetchPortfolioPerformance } = setup({ dateRange: 'max' });
    expect(fetchPortfolioPerformance.mock.calls).toEqual([[{ range: 'max' }]]);
  });

  it('loads holdings only at XL and does not reload performance on resize', () => {
    const {
      component,
      breakpoint,
      fetchPortfolioHoldings,
      fetchPortfolioPerformance
    } = setup({}, false);
    expect(component['showOverviewHoldings']()).toBe(false);
    expect(fetchPortfolioHoldings).not.toHaveBeenCalled();
    breakpoint.next({ matches: true });
    expect(component['showOverviewHoldings']()).toBe(true);
    expect(fetchPortfolioHoldings).toHaveBeenCalledTimes(1);
    breakpoint.next({ matches: false });
    expect(component['showOverviewHoldings']()).toBe(false);
    expect(component['holdings']()).toBeUndefined();
    expect(fetchPortfolioPerformance).toHaveBeenCalledTimes(1);
  });
});
