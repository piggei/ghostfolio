import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';
import { NotificationService } from '@ghostfolio/ui/notifications';

import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { GfPortfolioPerformanceComponent } from './portfolio-performance.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('ionicons/icons', () => ({ timeOutline: '' }));
jest.mock('countup.js', () => ({
  CountUp: jest
    .fn()
    .mockImplementation((element: HTMLElement, value: number) => ({
      start: () => {
        element.textContent = String(value);
      },
      reset: () => {
        element.textContent = '0';
      }
    }))
}));

describe('F02 rendered portfolio value', () => {
  function render(showDetails: boolean, includeCash?: boolean) {
    TestBed.configureTestingModule({
      imports: [GfPortfolioPerformanceComponent],
      providers: [
        { provide: NotificationService, useValue: { alert: jest.fn() } }
      ]
    });
    TestBed.overrideComponent(GfPortfolioPerformanceComponent, {
      set: { imports: [], schemas: [CUSTOM_ELEMENTS_SCHEMA] }
    });
    const fixture = TestBed.createComponent(GfPortfolioPerformanceComponent);
    fixture.componentRef.setInput('performance', {
      currentValueInBaseCurrency: 30,
      currentNetWorth: 130,
      totalCashInBaseCurrency: 100,
      netPerformancePercentageWithCurrencyEffect: 0.12
    });
    fixture.componentRef.setInput('precision', 2);
    fixture.componentRef.setInput('unit', showDetails ? 'EUR' : '%');
    fixture.componentRef.setInput('showDetails', showDetails);
    fixture.componentRef.setInput('includeCash', includeCash);
    fixture.detectChanges();
    return Object.assign(fixture, {
      element: fixture.nativeElement as HTMLElement
    });
  }
  it.each([
    PerformanceCalculationType.ROI,
    PerformanceCalculationType.ROAI,
    PerformanceCalculationType.TWR,
    PerformanceCalculationType.MWR
  ])('renders the selected performance method %s', (method) => {
    const fixture = render(true);
    fixture.componentRef.setInput('method', method);
    fixture.detectChanges();

    const label = fixture.element.textContent.replace(/\s+/g, ' ');

    expect(label).toContain(`Investment performance (${method})`);
  });

  it('does not render an empty method suffix', () => {
    const fixture = render(true);

    expect(fixture.element.textContent).toContain('Investment performance');
    expect(fixture.element.textContent).not.toContain('()');
  });

  it('renders the server net worth for a patrimonial portfolio', () => {
    const fixture = render(true, true);
    expect(fixture.element.querySelector('#value')?.textContent).toBe('130');
    expect(fixture.element.textContent).toContain(
      'Portfolio value including cash'
    );
  });
  it('renders only the percentage in privacy modes even with monetary input', () => {
    const fixture = render(false, true);
    expect(fixture.element.querySelector('#value')?.textContent).toBe('12');
    expect(fixture.element.textContent).not.toContain(
      'Portfolio value including cash'
    );
    expect(fixture.element.querySelector('gf-value')).toBeNull();
  });
  it('clears a previously displayed amount when the result becomes unavailable', () => {
    const fixture = render(true, true);
    fixture.componentRef.setInput('performance', null);
    fixture.detectChanges();
    expect(fixture.element.querySelector('#value')?.textContent).toBe('*****');
  });
  it('retains the legacy investment value without a requested cash perimeter', () => {
    const fixture = render(true);
    expect(fixture.element.querySelector('#value')?.textContent).toBe('30');
  });
});
