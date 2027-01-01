import {
  formatGroupedDate,
  getTooltipOptions,
  transformTickToAbbreviation
} from './chart-helper';
import { getDateFnsLocale } from './helper';

describe('getTooltipOptions', () => {
  const getLabel = ({
    currency,
    locale,
    unit,
    y
  }: {
    currency?: string;
    locale: string;
    unit?: string;
    y: number;
  }) => {
    const { callbacks } = getTooltipOptions({
      currency,
      locale,
      unit,
      colorScheme: 'LIGHT'
    });

    return (callbacks?.label as (context: unknown) => string)({
      dataset: { label: 'Performance' },
      parsed: { y, x: 0 }
    });
  };

  it('formats the value with the locale for a currency', () => {
    expect(getLabel({ currency: 'EUR', locale: 'en-US', y: 1234.5 })).toBe(
      'Performance: 1,234.50 EUR'
    );
  });

  it('formats the value with the locale for a unit', () => {
    expect(getLabel({ locale: 'fr', unit: '%', y: 0.86 })).toBe(
      'Performance: 0,86 %'
    );
  });

  it('formats the value with the locale and grouping for a unit', () => {
    expect(getLabel({ locale: 'de', unit: '%', y: 1234.5 })).toBe(
      'Performance: 1.234,50 %'
    );
  });

  it('formats the value with the locale without a unit', () => {
    expect(getLabel({ locale: 'de', y: 1234.5 })).toBe('Performance: 1.234,50');
  });
});

describe('transformTickToAbbreviation', () => {
  it('should return 0 for zero', () => {
    expect(transformTickToAbbreviation({ locale: 'en-US', value: 0 })).toBe(
      '0'
    );
  });

  it('should format small values with two decimals', () => {
    expect(transformTickToAbbreviation({ locale: 'de', value: 0.1 })).toBe(
      '0,10'
    );
    expect(transformTickToAbbreviation({ locale: 'de', value: -999 })).toBe(
      '-999,00'
    );
    expect(transformTickToAbbreviation({ locale: 'en-US', value: 0.1 })).toBe(
      '0.10'
    );
  });

  it('should abbreviate thousands', () => {
    expect(transformTickToAbbreviation({ locale: 'de', value: 1500 })).toBe(
      '1,5K'
    );
    expect(transformTickToAbbreviation({ locale: 'de', value: 250000 })).toBe(
      '250K'
    );
    expect(transformTickToAbbreviation({ locale: 'de', value: 5000.5 })).toBe(
      '5,0005K'
    );
    expect(transformTickToAbbreviation({ locale: 'en-US', value: 1500 })).toBe(
      '1.5K'
    );
  });

  it('should abbreviate millions', () => {
    expect(transformTickToAbbreviation({ locale: 'de', value: 2500000 })).toBe(
      '2,5M'
    );
    expect(
      transformTickToAbbreviation({ locale: 'de', value: 1500000000 })
    ).toBe('1500M');
    expect(
      transformTickToAbbreviation({ locale: 'en-US', value: 2500000 })
    ).toBe('2.5M');
    expect(
      transformTickToAbbreviation({ locale: 'en-US', value: 1200500 })
    ).toBe('1.2005M');
  });
});

describe('localized chart dates', () => {
  const date = new Date(2026, 0, 15, 12).getTime();

  it.each(['en-US', 'it-IT', 'ru-RU'])(
    'formats the monthly tooltip in %s',
    (locale) => {
      const expected = new Intl.DateTimeFormat(locale, {
        month: 'long',
        year: 'numeric'
      }).format(date);
      expect(formatGroupedDate({ date, groupBy: 'month', locale })).toBe(
        expected
      );

      const { callbacks } = getTooltipOptions({
        colorScheme: 'LIGHT',
        groupBy: 'month',
        locale
      });
      expect(
        (callbacks?.title as (contexts: unknown) => string)([
          { parsed: { x: date, y: 1 }, label: 'fallback' }
        ])
      ).toBe(expected);
    }
  );

  it('uses the Russian date-fns locale', () => {
    expect(getDateFnsLocale('ru')?.code).toBe('ru');
  });

  it('preserves the year format and ungrouped tooltip label', () => {
    expect(formatGroupedDate({ date, groupBy: 'year', locale: 'ru-RU' })).toBe(
      '2026'
    );
    const { callbacks } = getTooltipOptions({
      colorScheme: 'LIGHT',
      locale: 'ru-RU'
    });
    expect(
      (callbacks?.title as (contexts: unknown) => string)([
        { parsed: { x: date, y: 1 }, label: 'original date' }
      ])
    ).toBe('original date');
  });

  it('formats Russian numeric tooltip values without changing precision', () => {
    const { callbacks } = getTooltipOptions({
      colorScheme: 'LIGHT',
      locale: 'ru-RU',
      unit: '%'
    });
    expect(
      (callbacks?.label as (context: unknown) => string)({
        dataset: { label: 'Performance' },
        parsed: { x: date, y: -1234.5 }
      })
    ).toBe('Performance: -1\u00a0234,50 %');
  });
});
