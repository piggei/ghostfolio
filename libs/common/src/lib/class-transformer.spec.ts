import { Big } from 'big.js';
import { plainToClass } from 'class-transformer';
import 'reflect-metadata';

import { transformToMapOfBig } from './class-transformer';
import { PortfolioSnapshotHolding } from './models/portfolio-snapshot-holding';

describe('transformToMapOfBig', () => {
  it('preserves unavailable performance maps', () => {
    expect(transformToMapOfBig({ value: null })).toBeNull();
  });

  it('preserves empty performance maps', () => {
    expect(transformToMapOfBig({ value: {} })).toEqual({});
  });

  it('preserves available zero returns', () => {
    expect(transformToMapOfBig({ value: { max: '0' } })).toEqual({
      max: new Big(0)
    });
  });

  it('preserves positive and negative decimal values', () => {
    expect(
      transformToMapOfBig({
        value: {
          max: '123.4567890123456789',
          ytd: '-0.1234567890123456789'
        }
      })
    ).toEqual({
      max: new Big('123.4567890123456789'),
      ytd: new Big('-0.1234567890123456789')
    });
  });
});

describe('PortfolioSnapshotHolding serialization', () => {
  it.each([
    null,
    {},
    { max: '0' },
    { max: '123.4567890123456789', ytd: '-0.125' }
  ])('preserves performance maps across JSON round trips (%j)', (map) => {
    const original = {
      netPerformancePercentageWithCurrencyEffectMap: map,
      netPerformanceWithCurrencyEffectMap: map
    };

    const restored = plainToClass(
      PortfolioSnapshotHolding,
      JSON.parse(JSON.stringify(original))
    );

    expect(JSON.parse(JSON.stringify(restored))).toEqual(original);

    if (map === null) {
      expect(restored.netPerformancePercentageWithCurrencyEffectMap).toBeNull();

      expect(restored.netPerformanceWithCurrencyEffectMap).toBeNull();
    }
  });
});
