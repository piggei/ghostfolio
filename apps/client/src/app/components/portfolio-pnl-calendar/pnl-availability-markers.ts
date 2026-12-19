/** Select only decorative zero/missing markers; financial datasets are never sampled. */
export function selectAvailabilityMarkers(
  values: readonly (number | null)[],
  width: number
): number[] {
  const bins = Math.max(1, Math.floor(Math.max(0, width) / 10));
  if (values.length <= bins)
    return values.flatMap((value, index) =>
      value === 0 || value === null ? [index] : []
    );
  const seen = new Set<number>();
  const result: number[] = [];
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    if (value !== null && value !== 0) continue;
    const bin = Math.min(bins - 1, Math.floor((index * bins) / values.length));
    const key = bin * 2 + (value === null ? 1 : 0);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(index);
    }
  }
  return result;
}
