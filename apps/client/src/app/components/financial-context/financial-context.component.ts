import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input
} from '@angular/core';

@Component({
  selector: 'gf-financial-context',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './financial-context.html'
})
export class GfFinancialContextComponent {
  public readonly method = input<PerformanceCalculationType>();
  public readonly currency = input<string>();
  public readonly calculationMode = input<
    'PATRIMONIAL' | 'LEGACY' | 'UNAVAILABLE'
  >();
  public readonly returnTimeBasis = input<
    'PERIOD' | 'ANNUALIZED' | 'UNAVAILABLE'
  >();
  public readonly patrimonial = input(false);
  protected readonly methodLabel = computed(
    () =>
      ({
        [PerformanceCalculationType.ROAI]: $localize`Return on Average Investment (ROAI)`,
        [PerformanceCalculationType.ROI]: $localize`Return on Investment (ROI)`,
        [PerformanceCalculationType.TWR]: $localize`Time-Weighted Return (TWR)`,
        [PerformanceCalculationType.MWR]: $localize`Money-Weighted Return (MWR)`
      })[this.method() ?? PerformanceCalculationType.ROAI]
  );
}
