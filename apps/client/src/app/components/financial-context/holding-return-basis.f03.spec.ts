import { isAnnualizedHolding } from '@ghostfolio/ui/holdings-table/holding-return-basis';

describe('Authoritative position annualization', () => {
  it('labels individual MWR annualization without applying it to every method', () => {
    expect(isAnnualizedHolding({ returnTimeBasis: 'ANNUALIZED' })).toBe(true);
    expect(isAnnualizedHolding({ returnTimeBasis: 'PERIOD' })).toBe(false);
    expect(isAnnualizedHolding({})).toBe(false);
  });
});
