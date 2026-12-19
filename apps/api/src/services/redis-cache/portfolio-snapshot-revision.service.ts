import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import {
  DEFAULT_CURRENCY,
  DERIVED_CURRENCIES
} from '@ghostfolio/common/config';

import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from '@prisma/client';

@Injectable()
export class PortfolioSnapshotRevisionService {
  private sharedCompactionInProgress = false;

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly configurationService?: ConfigurationService
  ) {}

  public async getRevision(
    userId: string,
    userCurrency = DEFAULT_CURRENCY,
    requireReady = false
  ): Promise<string> {
    // The configuration module supplies the provider in Nest. The default is
    // also used by standalone revision readers constructed in tests.
    const fxDataSource = this.configurationService
      ? this.configurationService.get('DATA_SOURCE_EXCHANGE_RATES')
      : DataSource.YAHOO;

    if (!Object.values(DataSource).some((source) => source === fxDataSource)) {
      throw new Error('Persistent portfolio FX data source unavailable');
    }

    const derivedRoots = JSON.stringify(
      Object.fromEntries(
        DERIVED_CURRENCIES.map(({ currency, rootCurrency }) => [
          currency,
          rootCurrency
        ])
      )
    );

    // One MVCC statement. Hash the visible set, not MAX(sequence), because
    // independent transactions may commit in a different order.
    const [result] = await this.prismaService.$queryRaw<
      { revision: string; hasGlobal: boolean; hasPendingSplit: boolean }[]
    >`
      WITH profiles AS (
        SELECT DISTINCT p."id", p."dataSource", p."symbol",
          p."currency" AS "profileCurrency", o."currency" AS "orderCurrency"
        FROM "Order" o JOIN "SymbolProfile" p ON p."id" = o."symbolProfileId"
        WHERE o."userId" = ${userId}
      ), accounts AS (
        SELECT "id", "currency" FROM "Account" WHERE "userId" = ${userId}
      ), native_currencies AS (
        SELECT ${userCurrency}::text AS currency
        UNION SELECT "profileCurrency" FROM profiles
        UNION SELECT "orderCurrency" FROM profiles
        UNION SELECT "currency" FROM accounts
        UNION SELECT s."currency" FROM accounts a
          JOIN "AccountCashState" s ON s."accountId" = a."id" AND s."userId" = ${userId}
        UNION SELECT "transferCounterpartyCurrency" FROM "CashEvent"
          WHERE "userId" = ${userId} AND "transferCounterpartyCurrency" IS NOT NULL
      ), normalized_currencies AS (
        -- Keep raw currencies too: legacy FX and activity conversion may use
        -- their raw pairs, while historical MWR uses normalized root pairs.
        SELECT currency FROM native_currencies
        WHERE currency IS NOT NULL AND currency <> ''
        UNION
        SELECT mapping.root FROM native_currencies n
        JOIN jsonb_each_text(${derivedRoots}::jsonb) AS mapping(derived, root)
          ON mapping.derived = n.currency
      ), fx_currencies AS (
        SELECT currency FROM normalized_currencies
        UNION SELECT ${DEFAULT_CURRENCY}::text
          WHERE (SELECT count(*) FROM normalized_currencies) > 1
      ), scopes AS (
        SELECT 'global' AS scope UNION SELECT ${`user:${userId}`}
        UNION SELECT 'asset:' || "id" FROM profiles
        UNION SELECT portfolio_snapshot_market_scope("dataSource"::text, "symbol") FROM profiles
        -- Both directions, all native cross-pairs (order/profile conversions),
        -- and the USD triangulation legs. Same-currency-only portfolios do
        -- not acquire unrelated FX dependencies.
        UNION SELECT portfolio_snapshot_market_scope(${fxDataSource}::text, f.currency || t.currency)
        FROM fx_currencies f CROSS JOIN fx_currencies t
        WHERE f.currency <> t.currency
      )
      SELECT
        encode(sha256(convert_to(
          COALESCE(string_agg("token"::text, ',' ORDER BY "token"), ''),
          'UTF8'
        )), 'hex') AS revision,
        count(*) FILTER (WHERE "scope" = 'global') > 0 AS "hasGlobal",
        CASE WHEN ${requireReady}::boolean THEN EXISTS (
          SELECT 1 FROM "PortfolioSplitAdjustment" a
          JOIN "SymbolProfile" p ON p."id" = a."symbolProfileId"
          WHERE a."pending" AND (
            'asset:' || p."id" IN (SELECT scope FROM scopes) OR
            portfolio_snapshot_market_scope(p."dataSource"::text, p."symbol") IN (SELECT scope FROM scopes)
          )
        ) ELSE false END AS "hasPendingSplit"
      FROM "PortfolioSnapshotRevision"
      WHERE "scope" IN (SELECT scope FROM scopes)
    `;

    if (!result?.hasGlobal || !/^[a-f0-9]{64}$/.test(result.revision)) {
      throw new Error('Persistent portfolio snapshot revision unavailable');
    }

    if (requireReady && result.hasPendingSplit !== false) {
      throw new ServiceUnavailableException(
        'Portfolio split adjustment pending'
      );
    }
    // The opt-in guarded namespace must never reuse unguarded snapshots.
    return `durable-${requireReady ? 'v5' : 'v4'}-${fxDataSource}-${result.revision}`;
  }

  // Maintenance is independent of user mutations, so unused instruments and
  // historical FX pairs can be compacted too. Each scope is compacted in its
  // own transaction using the existing advisory-lock protected SQL function.
  public async compactSharedScopes(): Promise<void> {
    if (this.sharedCompactionInProgress) {
      return;
    }

    this.sharedCompactionInProgress = true;
    try {
      const scopes = await this.prismaService.$queryRaw<{ scope: string }[]>`
        SELECT "scope"
        FROM "PortfolioSnapshotRevision"
        WHERE "scope" LIKE 'asset:%' OR "scope" LIKE 'market:%'
        GROUP BY "scope"
        HAVING count(*) > 128
        ORDER BY count(*) DESC, "scope"
        LIMIT 32
      `;

      for (const { scope } of scopes) {
        await this.prismaService.$queryRaw`
          SELECT portfolio_snapshot_compact_revision(${scope})
        `;
      }
    } finally {
      this.sharedCompactionInProgress = false;
    }
  }

  public async compact(userId: string): Promise<void> {
    for (const scope of [`user:${userId}`, 'global']) {
      await this.prismaService.$queryRaw`
        SELECT portfolio_snapshot_compact_revision(${scope})
      `;
    }
  }
}
