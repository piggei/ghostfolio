import { Big } from 'big.js';
import { performance as clock } from 'node:perf_hooks';

import {
  normalizeXirrValue,
  prepareXirrNormalization
} from './xirr-exact-normalization';

describe('Production exact XIRR normalization', () => {
  const original = {
    DP: Big.DP,
    RM: Big.RM,
    strict: Big.strict
  };

  afterEach(() => {
    Big.DP = original.DP;
    Big.RM = original.RM;
    Big.strict = original.strict;
  });

  it('preserves decimal rounding and numerical boundaries', () => {
    Big.strict = false;

    const values = [
      ['1', '3'],
      ['2', '3'],
      ['1', '8'],
      ['3', '8'],
      ['-1', '8'],
      ['-3', '8'],
      ['100', '1000'],
      ['-100', '1000'],
      ['1e-300', '1e300'],
      ['1e300', '1e300'],
      ['1e300', '1e-300'],
      ['123456789.123456789', '987654321.987654321'],
      ['0.000000000001', '1000000000000']
    ];

    for (const precision of [0, 2, 10, 20, 40]) {
      Big.DP = precision;

      for (const rounding of [0, 1, 2, 3] as const) {
        Big.RM = rounding;

        for (const [value, scale] of values) {
          const numerator = new Big(value);
          const denominator = new Big(scale);

          const expected = numerator.div(denominator).toNumber();

          const actual = normalizeXirrValue(numerator, denominator);

          expect(actual).toBe(expected);
        }
      }
    }
  });

  it('preserves deterministic variable monetary values', () => {
    Big.strict = false;

    let comparisons = 0;

    for (const precision of [2, 10, 20, 40]) {
      Big.DP = precision;

      for (const rounding of [0, 1, 2, 3] as const) {
        Big.RM = rounding;

        for (let index = 1; index <= 1000; index++) {
          const numerator = new Big(
            `${index % 4 === 0 ? '-' : ''}${10000 + index * 37}.${index % 1000}`
          );

          const denominator = new Big(`${100000 + index * 7919}.123456789`);

          expect(normalizeXirrValue(numerator, denominator)).toBe(
            numerator.div(denominator).toNumber()
          );

          comparisons++;
        }
      }
    }

    console.info(`Exact normalization comparisons: ${comparisons}`);
  });

  it('preserves signed zero', () => {
    Big.strict = false;

    for (const value of ['0', '-0']) {
      const numerator = new Big(value);
      const denominator = new Big(100);

      expect(normalizeXirrValue(numerator, denominator)).toBe(
        numerator.div(denominator).toNumber()
      );
    }
  });

  it('preserves division by zero errors', () => {
    expect(() => normalizeXirrValue(new Big(1), new Big(0))).toThrow();
  });

  it('preserves unsupported decimal precision', () => {
    Big.DP = 80;
    Big.strict = false;

    const value = new Big(2);
    const scale = new Big(3);

    expect(normalizeXirrValue(value, scale)).toBe(value.div(scale).toNumber());
  });

  it('preserves strict conversion errors', () => {
    Big.strict = true;

    const value = new Big('1');
    const scale = new Big('3');

    expect(() => normalizeXirrValue(value, scale)).toThrow();
  });

  it('benchmarks 100000 variable normalizations', () => {
    Big.strict = false;
    Big.DP = 20;
    Big.RM = 1;

    const count = 100000;

    const values = Array.from(
      { length: count },
      (_, index) => new Big(`${10000 + index * 37}.${index % 1000}`)
    );

    const scale = new Big('987654321.123456789');

    let start = clock.now();

    const expected = values.map((value) => value.div(scale).toNumber());

    const bigElapsed = clock.now() - start;

    start = clock.now();

    const normalize = prepareXirrNormalization(scale);

    const actual = values.map(normalize);

    const exactElapsed = clock.now() - start;

    expect(actual).toEqual(expected);

    console.info(`Big.div benchmark: ${bigElapsed.toFixed(2)} ms`);

    console.info(`BigInt exact benchmark: ${exactElapsed.toFixed(2)} ms`);

    console.info(
      `Exact division speedup: ` + `${(bigElapsed / exactElapsed).toFixed(2)}x`
    );
  }, 60000);
});
