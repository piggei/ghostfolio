import {
  getLocale,
  getNumberFormatDecimal,
  getNumberFormatGroup
} from '@ghostfolio/common/helper';
import {
  PortfolioPerformance,
  ResponseError
} from '@ghostfolio/common/interfaces';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { GfValueComponent } from '@ghostfolio/ui/value';

import {
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  input,
  viewChild
} from '@angular/core';
import { IonIcon } from '@ionic/angular/standalone';
import { CountUp } from 'countup.js';
import { addIcons } from 'ionicons';
import { timeOutline } from 'ionicons/icons';
import { NgxSkeletonLoaderModule } from 'ngx-skeleton-loader';

import { resolvePerformanceValue } from './portfolio-performance-value';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GfValueComponent, IonIcon, NgxSkeletonLoaderModule],
  selector: 'gf-portfolio-performance',
  styleUrls: ['./portfolio-performance.component.scss'],
  templateUrl: './portfolio-performance.component.html'
})
export class GfPortfolioPerformanceComponent {
  public readonly includeCash = input<boolean | undefined>(undefined);
  public readonly errors = input<ResponseError['errors']>();
  public readonly isLoading = input<boolean>(false);
  public readonly locale = input<string>(getLocale());
  public readonly method = input<PerformanceCalculationType>();
  public readonly performance = input.required<PortfolioPerformance | null>();
  public readonly precision = input.required<number, number>({
    transform: (value) => {
      return value >= 0 ? value : 2;
    }
  });
  public readonly showDetails = input<boolean>(false);
  public readonly unit = input.required<string | undefined>();

  private readonly value =
    viewChild.required<ElementRef<HTMLSpanElement>>('value');

  private readonly notificationService = inject(NotificationService);

  public constructor() {
    addIcons({ timeOutline });

    effect((onCleanup) => {
      const element = this.value().nativeElement;
      if (this.isLoading()) {
        element.textContent = '';
        return;
      }

      const performance = this.performance();
      let precision = this.precision();

      const value = resolvePerformanceValue(performance, {
        showDetails: this.showDetails(),
        includeCash: this.includeCash()
      });
      if (!this.showDetails()) {
        precision = 2;
      }

      if (value === null || !Number.isFinite(value)) {
        element.textContent = '*****';
        return;
      }

      const animation = new CountUp(element, value, {
        decimal: getNumberFormatDecimal(this.locale()),
        decimalPlaces: precision,
        duration: 1,
        separator: getNumberFormatGroup(this.locale())
      });
      onCleanup(() => animation.reset());
      animation.start();
    });
  }

  protected onShowErrors() {
    const errors = this.errors();

    if (!errors?.length) {
      return;
    }

    const errorMessageParts: string[] = [];

    for (const error of errors) {
      errorMessageParts.push(`${error.symbol} (${error.dataSource})`);
    }

    this.notificationService.alert({
      message: errorMessageParts.join('<br />'),
      title: $localize`Market data is delayed for`
    });
  }
}
