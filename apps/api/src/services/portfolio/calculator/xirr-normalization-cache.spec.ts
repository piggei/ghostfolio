import { Big } from 'big.js';

import { calculatePreparedXirr, XirrNormalizationCache } from './xirr';

describe('Exact XIRR normalization cache', () => {
  it('preserves independent Big constructors', () => {
    const cache = new XirrNormalizationCache();

    const IndependentBig = Big();

    IndependentBig.DP = 2;
    IndependentBig.RM = 0;

    const value = new IndependentBig('2');
    const scale = new IndependentBig('3');

    cache.normalize(new Big('2'), new Big('3'));

    expect(cache.normalize(value, scale)).toBe(value.div(scale).toNumber());

    IndependentBig.DP = 10;

    expect(cache.normalize(value, scale)).toBe(value.div(scale).toNumber());
  });

  it('does not merge positive and negative zero', () => {
    const cache = new XirrNormalizationCache();
    const scale = new Big('100');

    for (const value of ['0', '-0', '0', '-0']) {
      const numerator = new Big(value);

      expect(cache.normalize(numerator, scale)).toBe(
        numerator.div(scale).toNumber()
      );
    }
  });

  it.each([
    ['100', '1000'],
    ['-100', '1000'],
    ['0.000000000001', '1000000000000'],
    ['1e-300', '1e300'],
    ['1e300', '1e300'],
    ['123456789.123456789', '987654321.987654321']
  ])('preserves normalization of %s by %s', (value, scale) => {
    const cache = new XirrNormalizationCache();

    const numerator = new Big(value);
    const denominator = new Big(scale);

    const expected = numerator.div(denominator).toNumber();

    expect(cache.normalize(numerator, denominator)).toBe(expected);
    expect(cache.normalize(numerator, denominator)).toBe(expected);
  });

  it('invalidates cached values when the scale changes', () => {
    const cache = new XirrNormalizationCache();
    const value = new Big(100);

    expect(cache.normalize(value, new Big(1000))).toBe(0.1);
    expect(cache.normalize(value, new Big(2000))).toBe(0.05);
    expect(cache.normalize(value, new Big(1000))).toBe(0.1);
  });

  it('preserves Big precision and rounding settings', () => {
    const saved = { DP: Big.DP, RM: Big.RM };

    const cache = new XirrNormalizationCache();
    const value = new Big(2);
    const scale = new Big(3);

    try {
      for (const precision of [0, 2, 10, 20, 40]) {
        Big.DP = precision;

        for (const rounding of [0, 1, 2, 3] as const) {
          Big.RM = rounding;

          expect(cache.normalize(value, scale)).toBe(
            value.div(scale).toNumber()
          );
        }
      }
    } finally {
      Big.DP = saved.DP;
      Big.RM = saved.RM;
    }
  });

  it('preserves exact solver results across cumulative periods', () => {
    const cache = new XirrNormalizationCache();

    const flows = [{ day: 0, value: new Big(-10000) }];

    for (let day = 1; day <= 365; day++) {
      flows.push({
        day,
        value: new Big(day % 4 === 0 ? 50 : -100)
      });

      const terminal = {
        day,
        value: new Big(10000 + day * 90)
      };

      expect(calculatePreparedXirr(flows, terminal, cache)).toEqual(
        calculatePreparedXirr(flows, terminal)
      );
    }
  });

  it.each([
    [-100, 230, -132],
    [-100, 199, -100],
    [-100, 100],
    [-100, 0],
    [-100, 1],
    [-100, 100000]
  ])('preserves boundary and multiple-root behavior: %j', (...values) => {
    const flows = values.map((value, index) => ({
      day: index * 365,
      value: new Big(value)
    }));

    expect(
      calculatePreparedXirr(flows, undefined, new XirrNormalizationCache())
    ).toEqual(calculatePreparedXirr(flows));
  });
});
