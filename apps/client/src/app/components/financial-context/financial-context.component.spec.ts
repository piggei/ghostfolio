import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import { TestBed } from '@angular/core/testing';

import { GfFinancialContextComponent } from './financial-context.component';

describe('F02 financial presentation context', () => {
  function render(patrimonial: boolean, currency?: string) {
    TestBed.configureTestingModule({ imports: [GfFinancialContextComponent] });
    const fixture = TestBed.createComponent(GfFinancialContextComponent);
    fixture.componentRef.setInput('method', PerformanceCalculationType.MWR);
    fixture.componentRef.setInput('patrimonial', patrimonial);
    fixture.componentRef.setInput(
      'calculationMode',
      patrimonial ? 'PATRIMONIAL' : 'LEGACY'
    );
    fixture.componentRef.setInput(
      'returnTimeBasis',
      patrimonial ? 'PERIOD' : 'ANNUALIZED'
    );
    fixture.componentRef.setInput('currency', currency);
    fixture.detectChanges();
    return Object.assign(fixture, {
      element: fixture.nativeElement as HTMLElement
    });
  }
  it('distinguishes patrimonial period returns from annualized returns', () => {
    const text = render(true, 'EUR').element.textContent;
    expect(text).toContain('including eligible cash');
    expect(text).toContain('selected period');
    expect(text).toContain('one-year basis');
    expect(text).toContain('EUR');
    expect(text).not.toContain('Legacy MWR shows annualized');
  });
  it('describes the legacy annualized boundary separately', () => {
    const text = render(false, 'USD').element.textContent;
    expect(text).toContain('Legacy MWR shows annualized');
    expect(text).not.toContain('charts show returns for the selected period');
  });
  it('explains unavailable values and real zeros without inventing results', () => {
    const text = render(true).element.textContent;
    expect(text).toContain('***** means unavailable');
    expect(text).toContain('0 means a measured zero');
    expect(text).toContain('Missing chart values remain gaps');
  });
  it('removes the prior currency when presentation privacy changes', () => {
    const fixture = render(true, 'EUR');
    fixture.componentRef.setInput('currency', undefined);
    fixture.detectChanges();
    expect(fixture.element.textContent).not.toContain('EUR');
    expect(fixture.element.textContent).not.toContain('Currency');
  });
  it('does not label an older or unsupported response as legacy annualized MWR', () => {
    const fixture = render(false, 'USD');
    fixture.componentRef.setInput('returnTimeBasis', undefined);
    fixture.detectChanges();
    expect(fixture.element.textContent).toContain(
      'does not identify a reliable return basis'
    );
    expect(fixture.element.textContent).not.toContain(
      'Legacy MWR shows annualized'
    );
  });
});
