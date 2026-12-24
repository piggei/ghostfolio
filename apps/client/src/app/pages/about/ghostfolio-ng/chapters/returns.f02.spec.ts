import { TestBed } from '@angular/core/testing';

import { GfNgGuideReturnsComponent } from './ghostfolio-ng-chapters';

describe('F02 current and legacy MWR guidance', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [GfNgGuideReturnsComponent] });
  });
  it('exposes the actual patrimonial boundary and period-return semantics', () => {
    const fixture = TestBed.createComponent(GfNgGuideReturnsComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const current = element.querySelector('[data-testid="ng-patrimonial-mwr"]');
    if (!current) throw new Error('Current MWR guidance missing');
    expect(current.textContent).toContain('including eligible cash');
    expect(current.textContent).toContain('selected period');
    expect(current.textContent).toContain('0 means a measured zero');
    expect(current.closest('details')).toBeNull();
  });
  it('retains the old explanation explicitly as collapsed legacy documentation', () => {
    const fixture = TestBed.createComponent(GfNgGuideReturnsComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const legacy = element.querySelector('details');
    if (!legacy) throw new Error('Legacy guidance missing');
    expect(legacy.open).toBe(false);
    expect(legacy.querySelector('summary')?.textContent).toContain(
      'Legacy MWR'
    );
    expect(legacy.textContent).toContain('Base-currency cash remains outside');
    expect(legacy.textContent).not.toContain('Worked examples');
    expect(element.textContent).toContain('Worked examples');
    expect(element.textContent).toContain('Activity-matched MWR is annualized');
    expect(
      element.querySelector('[data-testid="ng-patrimonial-mwr"]')?.textContent
    ).toContain('certified portfolio boundary');
  });
});
