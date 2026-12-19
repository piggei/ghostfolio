import type { Prisma } from '@prisma/client';

/** A quote read from MANUAL storage is valid only for the durable state
 * captured before the acquisition. Include asset metadata and global changes
 * as well as ordinary market writes. A missing market scope is valid for a
 * newly created profile; a missing global marker is not a valid baseline.
 * Hash the visible tokens rather than MAX(token) (commit order can differ).
 */
export async function captureManualQuoteRevisions(
  prisma: Pick<Prisma.TransactionClient, '$queryRaw'>,
  symbols: readonly string[]
): Promise<ReadonlyMap<string, string>> {
  const requested = [...new Set(symbols)];
  if (requested.length === 0) return new Map();
  const rows = await prisma.$queryRaw<
    { symbol: string; revision: string; hasGlobal: boolean }[]
  >`
    WITH requested AS (
      SELECT jsonb_array_elements_text(${JSON.stringify(requested)}::jsonb) AS symbol
    )
    SELECT i.symbol,
      encode(sha256(convert_to(
        COALESCE(string_agg(r."token"::text, ',' ORDER BY r."token"), ''),
        'UTF8'
      )), 'hex') AS revision,
      count(*) FILTER (WHERE r.scope = 'global') > 0 AS "hasGlobal"
    FROM requested i
    LEFT JOIN "SymbolProfile" p ON p."dataSource"::text = 'MANUAL' AND p.symbol = i.symbol
    LEFT JOIN "PortfolioSnapshotRevision" r ON r.scope IN (
      'global', 'asset:' || p.id, portfolio_snapshot_market_scope('MANUAL', i.symbol)
    )
    GROUP BY i.symbol
  `;
  const result = new Map(
    rows.map(({ symbol, revision }) => [symbol, revision])
  );
  if (
    rows.length !== requested.length ||
    result.size !== requested.length ||
    requested.some((symbol) => !result.has(symbol)) ||
    rows.some(
      ({ revision, hasGlobal }) =>
        !hasGlobal || !/^[a-f0-9]{64}$/.test(revision)
    )
  ) {
    throw new Error('Persistent manual quote revision unavailable');
  }
  return result;
}
