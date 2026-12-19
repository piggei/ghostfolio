BEGIN;

-- A durable identity survives the removal of both prices and SymbolProfile.
-- Rows are created on explicit coordinated identity/destructive mutations,
-- not on ordinary market observations. Never compact them as revision markers.
CREATE TABLE "PortfolioMarketSeriesGeneration" (
  "dataSource" TEXT NOT NULL,
  "symbol" TEXT NOT NULL,
  "generation" UUID NOT NULL DEFAULT gen_random_uuid(),
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PortfolioMarketSeriesGeneration_pkey" PRIMARY KEY ("dataSource", "symbol")
);

-- Callers already hold the same sorted market basis locks before changing
-- identities or removing prices. Reacquiring them is transaction-reentrant.
-- Stage the market revision even for a series that had no stored prices.
CREATE FUNCTION portfolio_snapshot_rotate_market_series(p_instruments JSONB)
RETURNS VOID LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_scope TEXT;
BEGIN
  PERFORM portfolio_snapshot_lock_market_basis(p_instruments);
  INSERT INTO "PortfolioMarketSeriesGeneration" ("dataSource", "symbol", "generation", "changedAt")
  SELECT i."dataSource", i.symbol, gen_random_uuid(), clock_timestamp()
  FROM (
    SELECT DISTINCT r."dataSource", r.symbol
    FROM jsonb_to_recordset(p_instruments) AS r("dataSource" TEXT, symbol TEXT)
  ) AS i
  WHERE TRUE
  ORDER BY i."dataSource", i.symbol
  ON CONFLICT ("dataSource", "symbol") DO UPDATE SET
    "generation" = EXCLUDED."generation",
    "changedAt" = EXCLUDED."changedAt";

  FOR v_scope IN
    SELECT DISTINCT portfolio_snapshot_market_scope(i."dataSource", i.symbol)
    FROM jsonb_to_recordset(p_instruments) AS i("dataSource" TEXT, symbol TEXT)
  LOOP
    PERFORM portfolio_snapshot_stage_revision(v_scope);
  END LOOP;
END;
$$;

COMMIT;
