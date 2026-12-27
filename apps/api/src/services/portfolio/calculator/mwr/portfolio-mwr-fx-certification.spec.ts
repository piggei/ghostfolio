import {
  buildCumulativeFxCertification,
  certifyMwrFxDay,
  MwrFxCertificationInput
} from './portfolio-mwr-fx-certification';

function fixture(
  overrides: Partial<MwrFxCertificationInput> = {}
): MwrFxCertificationInput {
  return {
    date: '2025-01-02',
    classificationVerified: true,
    hasForeignCurrency: false,
    hasInternalCurrencyConversion: false,
    hasUnverifiedSettlement: false,
    ...overrides
  };
}

describe('Portfolio MWR FX certification', () => {
  it('certifies a base-currency portfolio', () => {
    expect(certifyMwrFxDay(fixture())).toBe('VERIFIED');
  });

  it('certifies passive foreign currency exposure', () => {
    expect(certifyMwrFxDay(fixture({ hasForeignCurrency: true }))).toBe(
      'VERIFIED'
    );
  });

  it('rejects incomplete financial classification', () => {
    expect(certifyMwrFxDay(fixture({ classificationVerified: false }))).toBe(
      'UNVERIFIED'
    );
  });

  it('rejects internal cross-currency conversions', () => {
    expect(
      certifyMwrFxDay(
        fixture({
          hasForeignCurrency: true,
          hasInternalCurrencyConversion: true
        })
      )
    ).toBe('CROSS_CURRENCY');
  });

  it('rejects a conversion even without closing foreign exposure', () => {
    expect(
      certifyMwrFxDay(
        fixture({
          hasForeignCurrency: false,
          hasInternalCurrencyConversion: true
        })
      )
    ).toBe('CROSS_CURRENCY');
  });

  it('rejects unverified foreign currency settlement', () => {
    expect(
      certifyMwrFxDay(
        fixture({
          hasForeignCurrency: true,
          hasUnverifiedSettlement: true
        })
      )
    ).toBe('UNVERIFIED');
  });

  it('rejects unverified base-currency settlement', () => {
    expect(certifyMwrFxDay(fixture({ hasUnverifiedSettlement: true }))).toBe(
      'UNVERIFIED'
    );
  });

  it('prioritizes incomplete financial classification', () => {
    expect(
      certifyMwrFxDay(
        fixture({
          classificationVerified: false,
          hasInternalCurrencyConversion: true
        })
      )
    ).toBe('UNVERIFIED');
  });

  it('preserves cumulative verified periods', () => {
    const result = buildCumulativeFxCertification([
      fixture(),
      fixture({ date: '2025-01-03' })
    ]);

    expect(result.map(({ status }) => status)).toEqual([
      'VERIFIED',
      'VERIFIED'
    ]);
  });

  it('does not recover after an internal currency conversion', () => {
    const result = buildCumulativeFxCertification([
      fixture(),
      fixture({
        date: '2025-01-03',
        hasInternalCurrencyConversion: true
      }),
      fixture({ date: '2025-01-04' })
    ]);

    expect(result.map(({ status }) => status)).toEqual([
      'VERIFIED',
      'CROSS_CURRENCY',
      'CROSS_CURRENCY'
    ]);
  });

  it('does not recover after incomplete classification', () => {
    const result = buildCumulativeFxCertification([
      fixture({ classificationVerified: false }),
      fixture({ date: '2025-01-03' })
    ]);

    expect(result.map(({ status }) => status)).toEqual([
      'UNVERIFIED',
      'UNVERIFIED'
    ]);
  });

  it('preserves subsequent classification failures', () => {
    const result = buildCumulativeFxCertification([
      fixture({ hasInternalCurrencyConversion: true }),
      fixture({
        date: '2025-01-03',
        classificationVerified: false
      })
    ]);

    expect(result.map(({ status }) => status)).toEqual([
      'CROSS_CURRENCY',
      'UNVERIFIED'
    ]);
  });

  it('preserves an empty interval', () => {
    expect(buildCumulativeFxCertification([])).toEqual([]);
  });

  it('does not mutate the supplied observations', () => {
    const input = [fixture(), fixture({ date: '2025-01-03' })];

    const before = JSON.stringify(input);

    buildCumulativeFxCertification(input);

    expect(JSON.stringify(input)).toBe(before);
  });
});
