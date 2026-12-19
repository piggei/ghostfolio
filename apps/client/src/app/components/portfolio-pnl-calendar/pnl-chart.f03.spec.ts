import { ElementRef } from '@angular/core';
import { Chart } from 'chart.js';

import { GfPnlChartComponent } from './pnl-chart.component';

jest.mock('chart.js', () => ({
  Chart: Object.assign(
    jest.fn().mockImplementation(() => ({ destroy: jest.fn() })),
    { register: jest.fn() }
  )
}));
interface Capture {
  data: {
    labels: string[];
    datasets: { data: (number | null)[]; spanGaps?: boolean }[];
  };
  plugins: { afterDatasetsDraw(chart: unknown): void }[];
  options: {
    interaction: { mode: string };
    plugins: { tooltip: { callbacks: { label(value: unknown): string } } };
  };
}
describe('F03 full PnL dataset and adaptive decoration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn(() => ({
        matches: false,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn()
      }))
    });
  });
  function render(count: number, kind: 'daily' | 'cumulative' = 'daily') {
    const component = new GfPnlChartComponent();
    component.kind = kind;
    component.currency = 'USD';
    component.locale = 'en-US';
    component.points = Array.from({ length: count }, (_, i) => ({
      date: new Date(Date.UTC(2006, 0, i + 1)).toISOString().slice(0, 10),
      daily: i % 4 === 0 ? null : i % 4 === 1 ? 0 : i % 4 === 2 ? i : -i,
      cumulative: i % 4 === 0 ? null : i
    }));
    component['canvas'] = new ElementRef(document.createElement('canvas'));
    component.ngOnChanges();
    const constructor = Chart as unknown as jest.Mock;
    const config = constructor.mock.calls.at(-1)?.[1] as Capture;

    return { component, config };
  }
  it.each([1826, 7306])(
    'retains all %i observations, nulls, zeros and extremes for bars and tooltip indexing',
    (count) => {
      const { component, config } = render(count);
      expect(config.data.datasets[0].data).toEqual(
        component.points.map((p) => p.daily)
      );
      expect(config.data.labels).toEqual(component.points.map((p) => p.date));
      expect(config.options.interaction.mode).toBe('index');
      const ctx = {
        save: jest.fn(),
        restore: jest.fn(),
        beginPath: jest.fn(),
        moveTo: jest.fn(),
        lineTo: jest.fn(),
        stroke: jest.fn(),
        fill: jest.fn(),
        arc: jest.fn()
      };
      config.plugins[0].afterDatasetsDraw({
        ctx,
        chartArea: { left: 0, right: 600, top: 0, bottom: 200 },
        scales: {
          x: { getPixelForValue: (i: number) => (i * 600) / count },
          y: { getPixelForValue: () => 100 }
        }
      });
      expect(
        ctx.stroke.mock.calls.length + ctx.fill.mock.calls.length
      ).toBeLessThanOrEqual(120 + 4 * Math.floor(600 / 6));
      expect(
        config.options.plugins.tooltip.callbacks.label({ parsed: { y: null } })
      ).toBe('—');
      expect(
        config.options.plugins.tooltip.callbacks.label({
          parsed: { y: 12.345 }
        })
      ).toContain('12.35');
    }
  );
  it('keeps the qualified cumulative series and gaps unmodified', () => {
    const { component, config } = render(15, 'cumulative');
    expect(config.data.datasets[0].data).toEqual(
      component.points.map((p) => p.cumulative)
    );
    expect(config.data.datasets[0].spanGaps).toBe(false);
  });
});
