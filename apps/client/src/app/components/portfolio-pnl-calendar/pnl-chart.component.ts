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
  @Input({ required: true }) public currency: string;
  @Input({ required: true }) public locale: string;
  @Input({ required: true }) public points: PnlChartPoint[];

  @ViewChild('canvas') private canvas?: ElementRef<HTMLCanvasElement>;

  private chart?: Chart<'bar' | 'line', (number | null)[], string>;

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
    this.renderChart();
  }

  public ngOnChanges() {
    this.renderChart();
  }

  public ngOnDestroy() {
    this.chart?.destroy();
  }

  private renderChart() {
    if (!this.canvas) {
      return;
    }

    const canvas = this.canvas.nativeElement;
    const daily = this.kind === 'daily';
    const values = this.points.map((point) => point[this.kind]);
    const dateFormatter = new Intl.DateTimeFormat(this.locale, {
      day: 'numeric',
      month: 'short',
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
                  (value ?? 0) < 0 ? LOSS : GAIN
                )
              }
            ]
          : [
              {
                type: 'line',
                label: this.label,
                data: values,
                borderColor: ({ chart }) => {
                  const area = chart.chartArea;
                  const y = chart.scales.y;

                  if (!area || !y || area.bottom <= area.top) {
                    return GAIN;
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
                  gradient.addColorStop(0, GAIN);
                  gradient.addColorStop(zero, GAIN);
                  gradient.addColorStop(zero, LOSS);
                  gradient.addColorStop(1, LOSS);

                  return gradient;
                },
                fill: {
                  target: 'origin',
                  above: 'rgba(29, 132, 75, 0.16)',
                  below: 'rgba(194, 45, 45, 0.16)'
                },
                pointRadius: values.filter((value) => value !== null).length === 1 ? 3 : 0,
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
            ticks: {
              maxTicksLimit: 6,
              maxRotation: 0,
              callback: (_, index) =>
                formatDate(this.points[index].date, dateFormatter)
            }
          },
          y: {
            type: 'linear',
            beginAtZero: true,
            ticks: {
              callback: (value) => this.format(Number(value))
            }
          }
        }
      }
    });
  }
}
