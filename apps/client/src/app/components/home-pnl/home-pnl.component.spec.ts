import { LayoutService } from '@ghostfolio/client/core/layout.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { User, UserSettings } from '@ghostfolio/common/interfaces';
import { DataService } from '@ghostfolio/ui/services';

import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';

import { GfHomePnlComponent } from './home-pnl.component';

describe('Dedicated PnL page', () => {
  const chart = [
    { date: '2024-01-01', netPerformanceWithCurrencyEffect: 0 }
  ];

  function setup(settings: UserSettings = {}) {
    const makeUser = (preferences: UserSettings) =>
      ({ settings: { baseCurrency: 'EUR', ...preferences } }) as User;
    const state = new BehaviorSubject({ user: makeUser(settings) });
    const reload = new Subject<void>();
    const fetchPortfolioPerformance = jest.fn().mockReturnValue(of({ chart }));

    TestBed.configureTestingModule({
      imports: [GfHomePnlComponent],
      providers: [
        { provide: DataService, useValue: { fetchPortfolioPerformance } },
        { provide: LayoutService, useValue: { shouldReloadContent$: reload } },
        { provide: UserService, useValue: { stateChanged: state } }
      ]
    }).overrideComponent(GfHomePnlComponent, { set: { template: '' } });

    const fixture = TestBed.createComponent(GfHomePnlComponent);
    const update = () => {
      fixture.detectChanges();
      TestBed.tick();
    };
    update();

    return {
      component: fixture.componentInstance,
      fetchPortfolioPerformance,
      reload,
      update,
      setSettings: (preferences: UserSettings) =>
        state.next({ user: makeUser(preferences) })
    };
  }

  it('loads all history once on entry, independently of the global range', () => {
    const { component, fetchPortfolioPerformance } = setup({
      dateRange: '1y'
    });
    expect(component['enabled']()).toBe(true);
    expect(component['chart']()).toEqual(chart);
    expect(fetchPortfolioPerformance.mock.calls).toEqual([[{ range: 'max' }]]);
  });

  it.each([{ hidePnlCalendar: true }, { viewMode: 'ZEN' as const }])(
    'does not acquire history when the page is disabled: %p',
    (settings) => {
      const { component, fetchPortfolioPerformance } = setup(settings);
      expect(component['enabled']()).toBe(false);
      expect(component['chart']()).toBeNull();
      expect(fetchPortfolioPerformance).not.toHaveBeenCalled();
    }
  );

  it('allows the existing percentage view in Presenter mode', () => {
    const { component, fetchPortfolioPerformance } = setup({
      isRestrictedView: true
    });
    expect(component['enabled']()).toBe(true);
    expect(component['showDetails']()).toBe(false);
    expect(fetchPortfolioPerformance).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending history request when the page is disabled', () => {
    const {
      component,
      fetchPortfolioPerformance,
      reload,
      setSettings,
      update
    } = setup();
    const pending = new Subject<{ chart: typeof chart }>();
    fetchPortfolioPerformance.mockReturnValue(pending);
    reload.next();
    update();
    expect(pending.observed).toBe(true);
    setSettings({ hidePnlCalendar: true });
    pending.next({ chart });
    expect(component['chart']()).toBeNull();
    update();
    expect(pending.observed).toBe(false);
    expect(component['chart']()).toBeNull();
  });
});
