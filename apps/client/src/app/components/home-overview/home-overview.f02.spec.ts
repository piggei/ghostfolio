import { LayoutService } from '@ghostfolio/client/core/layout.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { User, UserSettings } from '@ghostfolio/common/interfaces';
import { permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';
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

describe('F02 liquid portfolio dashboard', () => {
  function setup(
    ng = true,
    method = PerformanceCalculationType.MWR,
    settings: UserSettings = {}
  ) {
    const user = {
      activitiesCount: 0,
      permissions: [permissions.createActivity],
      scopes: [scopes.activityCreate],
      settings: {
        baseCurrency: 'EUR',
        dateRange: 'max',
        performanceCalculationType: method,
        ...settings
      }
    } as User;
    const state = new BehaviorSubject({ user });
    const response = new Subject<unknown>();
    const reload = new Subject<void>();
    const fetchPortfolioPerformance = jest.fn().mockReturnValue(response);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: BreakpointObserver,
          useValue: {
            isMatched: () => true,
            observe: () => of({ matches: true })
          }
        },
        {
          provide: DataService,
          useValue: {
            fetchInfo: () => ({ isGhostfolioNg: ng }),
            fetchPortfolioHoldings: () => of({ holdings: [] }),
            fetchPortfolioPerformance
          }
        },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'mobile' }) }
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
    return { component, response, reload, fetchPortfolioPerformance, state };
  }
  const cash = {
    chart: [
      { date: '2026-12-01', netPerformanceInPercentageWithCurrencyEffect: 0 }
    ],
    performance: {
      calculationMode: 'PATRIMONIAL',
      returnTimeBasis: 'PERIOD',
      currentValueInBaseCurrency: 0,
      currentNetWorth: 1000,
      totalCashInBaseCurrency: 1000,
      netPerformancePercentageWithCurrencyEffect: 0
    }
  };
  it('does not hide a successful cash-only portfolio behind onboarding', () => {
    const { component, response, fetchPortfolioPerformance } = setup();
    response.next(cash);
    expect(component['showIntroduction']()).toBe(false);
    expect(component['isPatrimonial']()).toBe(true);
    expect(component['performance']()).toEqual(cash.performance);
    expect(component['unit']()).toBe('EUR');
    expect(fetchPortfolioPerformance).toHaveBeenCalledTimes(1);
  });
  it('shows onboarding only after a genuinely empty successful patrimonial response', () => {
    const { component, response } = setup();
    expect(component['showIntroduction']()).toBe(false);
    response.next({
      chart: [],
      performance: {
        currentNetWorth: 0,
        totalCashInBaseCurrency: 0,
        currentValueInBaseCurrency: 0
      }
    });
    expect(component['showIntroduction']()).toBe(true);
  });
  it.each([
    PerformanceCalculationType.ROAI,
    PerformanceCalculationType.ROI,
    PerformanceCalculationType.TWR
  ])('preserves the legacy dashboard gate for %s', (method) => {
    const { component, response } = setup(true, method);
    response.next(cash);
    expect(component['isPatrimonial']()).toBe(false);
    expect(component['showIntroduction']()).toBe(true);
  });
  it('preserves upstream MWR behavior', () => {
    const { component, response } = setup(false);
    response.next(cash);
    expect(component['isPatrimonial']()).toBe(false);
    expect(component['showIntroduction']()).toBe(true);
  });
  it.each([{ isRestrictedView: true }, { viewMode: 'ZEN' as const }])(
    'preserves privacy for %j',
    (settings) => {
      const { component, response } = setup(
        true,
        PerformanceCalculationType.MWR,
        settings
      );
      response.next(cash);
      expect(component['showDetails']()).toBe(false);
      expect(component['unit']()).toBe('%');
      expect(component['showIntroduction']()).toBe(false);
    }
  );
  it('retains the financial dashboard when money is redacted but chart observations exist', () => {
    const { component, response } = setup(
      true,
      PerformanceCalculationType.MWR,
      { isRestrictedView: true }
    );
    response.next({
      chart: cash.chart,
      performance: { netPerformancePercentageWithCurrencyEffect: 0 }
    });
    expect(component['showIntroduction']()).toBe(false);
  });
  it('clears portfolio presence on user changes and ignores the prior request', () => {
    const { component, response, state } = setup();
    response.next(cash);
    state.next({ user: null as unknown as User });
    response.next(cash);
    expect(component['hasPatrimonialData']()).toBe(false);
    expect(component['performance']()).toBeNull();
  });
  it('distinguishes all-null, zero and mixed return series without replacing data', () => {
    const { component, response } = setup();
    expect(component['chartUnavailable']()).toBe(false);
    response.next({
      ...cash,
      chart: Array.from({ length: 33 }, (_, i) => ({
        date: new Date(Date.UTC(2026, 10, 17 + i)).toISOString().slice(0, 10),
        netPerformanceInPercentageWithCurrencyEffect: null
      }))
    });
    expect(component['chartUnavailable']()).toBe(true);
    expect(
      component['historicalDataItems']()?.every((p) => p.value === null)
    ).toBe(true);
    response.next(cash);
    expect(component['chartUnavailable']()).toBe(false);
    response.next({
      ...cash,
      chart: [
        {
          date: '2026-11-18',
          netPerformanceInPercentageWithCurrencyEffect: null
        },
        ...cash.chart
      ]
    });
    expect(component['chartUnavailable']()).toBe(false);
    expect(component['historicalDataItems']()?.[0].value).toBeNull();
  });
  it('keeps REST errors separate from unrepresentable returns', () => {
    const { component, response } = setup();
    response.error({ status: 503 });
    expect(component['hasPerformanceError']()).toBe(true);
    expect(component['chartUnavailable']()).toBe(false);
  });
  it('uses response metadata to distinguish B legacy from C patrimonial', () => {
    const { component, response } = setup();
    response.next({
      ...cash,
      performance: {
        ...cash.performance,
        currentValueInBaseCurrency: 550,
        currentNetWorth: 550,
        calculationMode: 'LEGACY',
        returnTimeBasis: 'ANNUALIZED',
        netPerformancePercentageWithCurrencyEffect: 2.8114
      }
    });
    expect(component['isPatrimonial']()).toBe(false);
    response.next({
      ...cash,
      performance: {
        ...cash.performance,
        currentNetWorth: 1200,
        netPerformancePercentageWithCurrencyEffect: 0.0978
      }
    });
    expect(component['isPatrimonial']()).toBe(true);
    response.next({
      ...cash,
      performance: {
        currentValueInBaseCurrency: 550,
        netPerformancePercentageWithCurrencyEffect: 2.8114
      }
    });
    expect(component['isPatrimonial']()).toBe(false);
  });
});
