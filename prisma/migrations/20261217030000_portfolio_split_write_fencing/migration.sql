BEGIN;

ALTER TABLE "PortfolioSplitAdjustment" ADD COLUMN "lastAttemptAt" TIMESTAMP(3);
CREATE INDEX "PortfolioSplitAdjustment_pending_lastAttemptAt_idx"
  ON "PortfolioSplitAdjustment" ("pending", "lastAttemptAt");

-- A distinct advisory-lock namespace, shared by ordinary price writers and
-- split mutations. Lock order is deterministic for batches; no network I/O
-- is performed by a caller while holding these transaction-scoped locks.
CREATE FUNCTION portfolio_snapshot_lock_market_basis(p_instruments JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_lock BIGINT;
BEGIN
  FOR v_lock IN
    SELECT DISTINCT hashtextextended(
      'split-basis:' || portfolio_snapshot_market_scope(i."dataSource", i.symbol), 0
    ) AS lock_key
    FROM jsonb_to_recordset(p_instruments) AS i("dataSource" TEXT, symbol TEXT)
    ORDER BY lock_key
  LOOP
    PERFORM pg_advisory_xact_lock(v_lock);
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION portfolio_snapshot_mark_split_pending(p_profile TEXT)
RETURNS VOID LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_source TEXT;
  v_symbol TEXT;
BEGIN
  SELECT "dataSource"::text, "symbol" INTO v_source, v_symbol
  FROM "SymbolProfile" WHERE "id" = p_profile;
  IF FOUND THEN
    PERFORM portfolio_snapshot_lock_market_basis(jsonb_build_array(
      jsonb_build_object('dataSource', v_source, 'symbol', v_symbol)
    ));
  END IF;

  PERFORM portfolio_snapshot_stage_revision('asset:' || p_profile);
  INSERT INTO "PortfolioSplitAdjustment" ("symbolProfileId", "generation", "pending", "changedAt")
  SELECT "id", gen_random_uuid(), true, clock_timestamp()
  FROM "SymbolProfile" WHERE "id" = p_profile
  ON CONFLICT ("symbolProfileId") DO UPDATE SET
    "generation" = EXCLUDED."generation",
    "pending" = true,
    "changedAt" = EXCLUDED."changedAt",
    "lastAttemptAt" = NULL;
END;
$$;

COMMIT;
