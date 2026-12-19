import {
  HistoricalCloseLookup,
  HistoricalCloseObservation,
  resolveHistoricalClose
} from './historical-close-resolver';
import { resolveHistoricalFx } from './historical-fx-resolver';

function civilDate(offset: number): string {
  const date = new Date('2000-01-01T00:00:00.000Z');

  date.setUTCDate(date.getUTCDate() + offset);

  return date.toISOString().slice(0, 10);
}

function close(
  offset: number,
  marketPrice: number,
  isCarriedForward = false
): HistoricalCloseObservation {
  return {
    date: civilDate(offset),
    marketPrice,
    state: 'CLOSE',
    isCarriedForward
  };
}

describe('Indexed historical close equivalence', () => {
  it.each(
    [
      [],
      [close(10, 100)],
      [close(10, 100, true)],
      [close(10, 100), close(10, 200)],
      [close(10, 100), close(10, 0)],
      [close(10, 0), close(10, 100)],
      [close(10, 100), close(11, Number.NaN)],
      [close(10, 100), close(11, -1)],
      [close(10, 100), close(11, Number.POSITIVE_INFINITY)],
      [close(10, 100), close(11, 100, true)],
      [close(12, 150), close(10, 100), close(11, 125)],
      [
        {
          ...close(10, 100),
          state: 'INTRADAY' as const
        }
      ]
    ].map((observations, index) => ({
      observations,
      index
    }))
  )('matches edge case $index', ({ observations }) => {
    const lookup = new HistoricalCloseLookup();

    for (let offset = 0; offset < 25; offset++) {
      for (const maxAgeDays of [0, 1, 7, 30]) {
        const input = {
          date: civilDate(offset),
          observations,
          maxAgeDays
        };

        expect(resolveHistoricalClose({ ...input, lookup })).toEqual(
          resolveHistoricalClose(input)
        );
      }
    }
  });

  it('rejects invalid future observations', () => {
    const input = {
      date: civilDate(0),
      observations: [close(0, 100), { ...close(100, 200), date: '2026-02-30' }],
      maxAgeDays: 7
    };

    expect(() => resolveHistoricalClose(input)).toThrow(RangeError);

    expect(() =>
      resolveHistoricalClose({
        ...input,
        lookup: new HistoricalCloseLookup()
      })
    ).toThrow(RangeError);
  });

  it('matches a deterministic twenty-year history', () => {
    const observations = Array.from({ length: 7305 }, (_, index) => ({
      ...close(index, 100 + (index % 127) / 13, index % 7 === 0),
      state: index % 19 === 0 ? ('INTRADAY' as const) : ('CLOSE' as const)
    })).reverse();

    const lookup = new HistoricalCloseLookup();

    const before = JSON.stringify(observations);

    for (let offset = 0; offset < 7305; offset += 19) {
      const input = {
        date: civilDate(offset),
        observations,
        maxAgeDays: offset % 8
      };

      expect(resolveHistoricalClose({ ...input, lookup })).toEqual(
        resolveHistoricalClose(input)
      );
    }

    expect(JSON.stringify(observations)).toBe(before);
  });

  it('keeps independent observation arrays isolated', () => {
    const lookup = new HistoricalCloseLookup();

    for (const marketPrice of [100, 200, 300]) {
      expect(
        resolveHistoricalClose({
          date: civilDate(0),
          observations: [close(0, marketPrice)],
          maxAgeDays: 7,
          lookup
        })
      ).toEqual({
        status: 'available',
        price: String(marketPrice),
        sourceDate: civilDate(0)
      });
    }
  });
});

describe('Indexed historical FX equivalence', () => {
  it('preserves direct, inverse and triangulated rates', () => {
    const lookup = new HistoricalCloseLookup();

    const observationsByPair = {
      EURUSD: [close(0, 1.13), close(5, 1.17)],
      GBPUSD: [close(0, 1.27), close(5, 1.31)],
      USDEUR: [close(0, 0.88), close(5, 0.85)]
    };

    for (const fromCurrency of ['EUR', 'USD', 'GBP', 'GBp', 'JPY']) {
      for (const toCurrency of ['EUR', 'USD', 'GBP', 'GBp', 'JPY']) {
        for (let offset = 0; offset < 15; offset++) {
          const input = {
            date: civilDate(offset),
            fromCurrency,
            toCurrency,
            observationsByPair,
            maxAgeDays: 7
          };

          expect(resolveHistoricalFx({ ...input, lookup })).toEqual(
            resolveHistoricalFx(input)
          );
        }
      }
    }
  });
});
