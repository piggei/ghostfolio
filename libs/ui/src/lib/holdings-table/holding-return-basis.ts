export function isAnnualizedHolding(value: {
  returnTimeBasis?: 'PERIOD' | 'ANNUALIZED';
}): boolean {
  return value.returnTimeBasis === 'ANNUALIZED';
}
