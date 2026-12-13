import { GfPortfolioPnlCalendarComponent } from '@ghostfolio/client/components/portfolio-pnl-calendar/portfolio-pnl-calendar.component';
import { LayoutService } from '@ghostfolio/client/core/layout.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { DEFAULT_CURRENCY, DEFAULT_LOCALE } from '@ghostfolio/common/config';
import { HistoricalDataItem, User } from '@ghostfolio/common/interfaces';
import { DataService } from '@ghostfolio/ui/services';

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { catchError, map, of, switchMap } from 'rxjs';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GfPortfolioPnlCalendarComponent],
  selector: 'gf-home-pnl',
  templateUrl: './home-pnl.html'
})
export class GfHomePnlComponent {
  protected readonly user = signal<User | null>(null);
  protected readonly chart = signal<HistoricalDataItem[] | null>(null);
  protected readonly baseCurrency = computed(
    () => this.user()?.settings?.baseCurrency ?? DEFAULT_CURRENCY
  );
  protected readonly locale = computed(
    () => this.user()?.settings?.locale ?? DEFAULT_LOCALE
  );
  protected readonly enabled = computed(() => {
    const user = this.user();

    return (
      !!user &&
      user.settings?.hidePnlCalendar !== true &&
      user.settings?.viewMode !== 'ZEN'
    );
  });
  protected readonly showDetails = computed(
    () => this.enabled() && !this.user()?.settings?.isRestrictedView
  );

  private readonly revision = signal(0);
  private readonly request = computed(() =>
    this.enabled() ? { user: this.user(), revision: this.revision() } : null
  );
  private readonly dataService = inject(DataService);
  private readonly layoutService = inject(LayoutService);
  private readonly userService = inject(UserService);

  public constructor() {
    this.userService.stateChanged
      .pipe(takeUntilDestroyed())
      .subscribe((state) => {
        this.chart.set(null);
        this.user.set(state?.user ?? null);
        this.revision.update((value) => value + 1);
      });

    this.layoutService.shouldReloadContent$
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.chart.set(null);
        this.revision.update((value) => value + 1);
      });

    toObservable(this.request)
      .pipe(
        switchMap((request) =>
          request
            ? this.dataService
                .fetchPortfolioPerformance({ range: 'max' })
                .pipe(
                  map((response) => ({ request, response })),
                  catchError(() => of({ request, response: null }))
                )
            : of(null)
        ),
        takeUntilDestroyed()
      )
      .subscribe((result) => {
        if (result && result.request === this.request() && this.enabled()) {
          this.chart.set(result.response?.chart ?? []);
        }
      });
  }
}
