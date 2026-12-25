import { UserService } from '@ghostfolio/client/services/user/user.service';
import { DEFAULT_LOCALE } from '@ghostfolio/common/config';
import {
  Benchmark,
  InfoItem,
  MarketSentimentResponse,
  User
} from '@ghostfolio/common/interfaces';
import { hasPermission, permissions } from '@ghostfolio/common/permissions';
import { GfBenchmarkComponent } from '@ghostfolio/ui/benchmark';
import { GfFearAndGreedGaugeComponent } from '@ghostfolio/ui/fear-and-greed-gauge';
import { GfLineChartComponent } from '@ghostfolio/ui/line-chart';
import { DataService } from '@ghostfolio/ui/services';

import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  CUSTOM_ELEMENTS_SCHEMA,
  DestroyRef,
  inject,
  OnInit,
  signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DeviceDetectorService } from 'ngx-device-detector';
import { catchError, distinctUntilChanged, map, of, switchMap } from 'rxjs';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    GfBenchmarkComponent,
    GfFearAndGreedGaugeComponent,
    GfLineChartComponent
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  selector: 'gf-markets',
  styleUrls: ['./markets.scss'],
  templateUrl: './markets.html'
})
export class GfMarketsComponent implements OnInit {
  protected readonly DEFAULT_LOCALE = DEFAULT_LOCALE;

  protected readonly benchmarks = signal<Benchmark[] | undefined>(undefined);

  protected readonly deviceType = computed(
    () => this.deviceDetectorService.deviceInfo().deviceType
  );

  protected readonly fearLabel = $localize`Fear`;
  protected readonly greedLabel = $localize`Greed`;
  protected readonly numberOfDays = 365;
  protected readonly sentimentLabel = $localize`:@@marketSentimentTitle:Fear & Greed Index`;
  protected readonly sentiment =
    signal<MarketSentimentResponse['sentiment']>(null);
  protected readonly sentimentVisible = signal(false);
  protected readonly sentimentLoading = signal(false);
  protected hasPermissionToOpenBenchmarkDetails = false;
  protected user: User;

  private readonly info: InfoItem;

  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly dataService = inject(DataService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly deviceDetectorService = inject(DeviceDetectorService);
  private readonly userService = inject(UserService);

  public constructor() {
    this.info = this.dataService.fetchInfo();

    const featureEnabled = hasPermission(
      this.info?.globalPermissions,
      permissions.enableFearAndGreedIndex
    );

    this.userService.stateChanged
      .pipe(
        map((state) => {
          this.user = state?.user;
          this.hasPermissionToOpenBenchmarkDetails = !!this.user;
          this.changeDetectorRef.markForCheck();
          return {
            userId: this.user?.id,
            visible:
              !!this.user &&
              featureEnabled &&
              this.user.settings?.viewMode !== 'ZEN' &&
              !(
                this.info?.isGhostfolioNg &&
                this.user.settings?.hideFearAndGreedIndex
              )
          };
        }),
        distinctUntilChanged(
          (previous, current) =>
            previous.userId === current.userId &&
            previous.visible === current.visible
        ),
        switchMap(({ visible }) => {
          this.sentimentVisible.set(visible);
          this.sentiment.set(null);
          this.sentimentLoading.set(visible);

          return visible
            ? this.dataService
                .fetchMarketSentiment()
                .pipe(catchError(() => of({ sentiment: null })))
            : of({ sentiment: null });
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(({ sentiment }) => {
        this.sentiment.set(sentiment);
        this.sentimentLoading.set(false);
      });
  }

  public ngOnInit() {
    this.dataService
      .fetchBenchmarks()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: () => {
          this.benchmarks.set([]);
        },
        next: ({ benchmarks }) => {
          this.benchmarks.set(benchmarks ?? []);
        }
      });
  }
}
