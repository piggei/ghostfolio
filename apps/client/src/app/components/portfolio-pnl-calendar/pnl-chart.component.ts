import { getChartBorderColor } from '@ghostfolio/common/chart-helper';
import {
  getBackgroundColor,
  getTextColor,
  isDarkColorScheme
} from '@ghostfolio/common/helper';
import type { ColorScheme } from '@ghostfolio/common/types';

import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  ViewChild
} from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Filler,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  type ScriptableContext,
  Tooltip
} from 'chart.js';

import type { PnlChartPoint } from './portfolio-pnl-calendar.helper';

const GAIN = '#1d844b';
const LOSS = '#c22d2d';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatCardModule],
  selector: 'gf-pnl-chart',
  templateUrl: './pnl-chart.component.html',
  styleUrls: ['./pnl-chart.component.scss']
})
export class GfPnlChartComponent
  implements AfterViewInit, OnChanges, OnDestroy
{
  @Input({ required: true }) public kind: 'daily' | 'cumulative';
  @Input() public colorScheme?: ColorScheme;
  @Input({ required: true }) public currency: string;
  @Input({ required: true }) public locale: string;
  @Input({ required: true }) public points: PnlChartPoint[];

  @ViewChild('canvas') private canvas?: ElementRef<HTMLCanvasElement>;

  private chart?: Chart<'bar' | 'line', (number | null)[], string>;
  private readonly mediaQuery = window.matchMedia(
    '(prefers-color-scheme: dark)'
  );
  private readonly onSystemThemeChange = () => {
    if (!this.colorScheme) {
      this.renderChart();
    }
  };

  public constructor() {
    Chart.register(
      BarController,
      BarElement,
      CategoryScale,
      Filler,
      LinearScale,
      LineController,
      LineElement,
      PointElement,
      Tooltip
    );
  }

  protected get label(): string {
    return this.kind === 'daily'
      ? $localize`:@@ngPnlDailyChart:Daily PnL`
      : $localize`:@@ngPnlCumulativeChart:Cumulative PnL`;
  }

  protected get headline(): number | null {
    return this.points?.[this.points.length - 1]?.[this.kind] ?? null;
  }

  protected get headlineDate(): string {
    const date = this.points?.at(-1)?.date;
    return date
      ? new Intl.DateTimeFormat(this.locale, {
          dateStyle: 'medium',
          timeZone: 'UTC'
        }).format(new Date(`${date}T00:00:00Z`))
      : '';
  }

  protected format(value: number | null): string {
    return value === null
      ? '—'
      : new Intl.NumberFormat(this.locale, {
          currency: this.currency,
          style: 'currency',
          maximumFractionDigits: 2,
          minimumFractionDigits: 2,
          signDisplay: 'exceptZero'
        }).format(value);
  }

  public ngAfterViewInit() {
    this.mediaQuery.addEventListener('change', this.onSystemThemeChange);
    this.renderChart();
  }

  public ngOnChanges() {
    this.renderChart();
  }

  public ngOnDestroy() {
    this.mediaQuery.removeEventListener('change', this.onSystemThemeChange);
    this.chart?.destroy();
  }

  private renderChart() {
    if (!this.canvas) {
      return;
    }

    if (!this.points.length) {
      this.chart?.destroy();
      this.chart = undefined;
      return;
    }

    const canvas = this.canvas.nativeElement;
    const daily = this.kind === 'daily';
    const dark = isDarkColorScheme(this.colorScheme);
    const gain = dark ? '#43bf7a' : GAIN;
    const loss = dark ? '#f27b8a' : LOSS;
    const textColor = `rgb(${getTextColor(this.colorScheme)})`;
    const gridColor = getChartBorderColor(this.colorScheme);
    const values = this.points.map((point) => point[this.kind]);
    const dateFormatter = new Intl.DateTimeFormat(this.locale, {
      day: 'numeric',
      month: 'short',
      year:
        this.points[0]?.date.slice(0, 4) !==
        this.points.at(-1)?.date.slice(0, 4)
          ? '2-digit'
          : undefined,
      timeZone: 'UTC'
    });
    const fullDateFormatter = new Intl.DateTimeFormat(this.locale, {
      dateStyle: 'medium',
      timeZone: 'UTC'
    });
    const formatDate = (date: string, formatter: Intl.DateTimeFormat) =>
      formatter.format(new Date(`${date}T00:00:00Z`));

    this.chart?.destroy();
    this.chart = new Chart<'bar' | 'line', (number | null)[], string>(canvas, {
      type: daily ? 'bar' : 'line',
      data: {
        labels: this.points.map(({ date }) => date),
        datasets: daily
          ? [
              {
                type: 'bar',
                label: this.label,
                data: values,
                backgroundColor: values.map((value) =>
                  (value ?? 0) < 0 ? loss : gain
                )
              }
            ]
          : [
              {
                type: 'line',
                label: this.label,
                data: values,
                borderColor: ({ chart }: ScriptableContext<'line'>) => {
                  const area = chart.chartArea;
                  const y = chart.scales.y;

                  if (!area || !y || area.bottom <= area.top) {
                    return gain;
                  }

                  const zero = Math.min(
                    1,
                    Math.max(
                      0,
                      (y.getPixelForValue(0) - area.top) /
                        (area.bottom - area.top)
                    )
                  );
                  const gradient = chart.ctx.createLinearGradient(
                    0,
                    area.top,
                    0,
                    area.bottom
                  );
                  gradient.addColorStop(0, gain);
                  gradient.addColorStop(zero, gain);
                  gradient.addColorStop(zero, loss);
                  gradient.addColorStop(1, loss);

                  return gradient;
                },
                fill: {
                  target: 'origin',
                  above: 'rgba(29, 132, 75, 0.16)',
                  below: 'rgba(194, 45, 45, 0.16)'
                },
                pointRadius:
                  values.filter((value) => value !== null).length === 1 ? 3 : 0,
                pointHoverRadius: 4,
                borderWidth: 2,
                spanGaps: false,
                tension: 0
              }
            ]
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        locale: this.locale,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: getBackgroundColor(this.colorScheme),
            bodyColor: textColor,
            borderColor: gridColor,
            borderWidth: 1,
            titleColor: textColor,
            callbacks: {
              title: (items) =>
                items.length
                  ? formatDate(items[0].label, fullDateFormatter)
                  : '',
              label: (item) => this.format(item.parsed.y)
            }
          }
        },
        scales: {
          x: {
            type: 'category',
            grid: { display: false },
            border: { color: gridColor },
            ticks: {
              color: textColor,
              maxTicksLimit: 6,
              maxRotation: 0,
              callback: (value) => {
                const date = this.points[Number(value)]?.date;
                return date ? formatDate(date, dateFormatter) : '';
              }
            }
          },
          y: {
            type: 'linear',
            beginAtZero: true,
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              callback: (value) => this.format(Number(value))
            }
          }
        }
      },
      plugins: [
        {
          id: 'pnlDailyAvailability',
          afterDatasetsDraw: (chart) => {
            if (!daily) {
              return;
            }

            const { ctx, scales } = chart;
            const y = scales.y.getPixelForValue(0);

            ctx.save();
            ctx.strokeStyle = textColor;
            ctx.fillStyle = textColor;
            ctx.lineWidth = 1;

            values.forEach((value, index) => {
              if (value !== null && value !== 0) {
                return;
              }

              const x = scales.x.getPixelForValue(index);
              ctx.beginPath();

              if (value === null) {
                ctx.moveTo(x - 3, y - 3);
                ctx.lineTo(x + 3, y + 3);
                ctx.moveTo(x + 3, y - 3);
                ctx.lineTo(x - 3, y + 3);
                ctx.stroke();
              } else {
                ctx.arc(x, y, 2, 0, 2 * Math.PI);
                ctx.fill();
              }
            });

            ctx.restore();
          }
        }
      ]
    });
  }
}
