-- A split mutation changes the basis of the activity history, before the
-- asynchronous historical-price refresh can complete. Persist the transition
-- separately from the compactable snapshot revision markers.
BEGIN;

CREATE TABLE "PortfolioSplitAdjustment" (
  "symbolProfileId" TEXT NOT NULL,
  "generation" UUID NOT NULL DEFAULT gen_random_uuid(),
  "pending" BOOLEAN NOT NULL DEFAULT true,
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PortfolioSplitAdjustment_pkey" PRIMARY KEY ("symbolProfileId"),
  CONSTRAINT "PortfolioSplitAdjustment_symbolProfileId_fkey"
    FOREIGN KEY ("symbolProfileId") REFERENCES "SymbolProfile"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PortfolioSplitAdjustment_pending_changedAt_idx"
  ON "PortfolioSplitAdjustment"("pending", "changedAt");

CREATE FUNCTION portfolio_snapshot_mark_split_pending(p_profile TEXT)
RETURNS VOID LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  -- Invalidate the affected asset in the same transaction, including cascades.
  PERFORM portfolio_snapshot_stage_revision('asset:' || p_profile);

  -- When a profile is being cascade-deleted there is no remaining asset to
  -- repair. Do not recreate its pending row or violate its foreign key.
  INSERT INTO "PortfolioSplitAdjustment" ("symbolProfileId", "generation", "pending", "changedAt")
  SELECT "id", gen_random_uuid(), true, clock_timestamp()
  FROM "SymbolProfile" WHERE "id" = p_profile
  ON CONFLICT ("symbolProfileId") DO UPDATE SET
    "generation" = EXCLUDED."generation",
    "pending" = true,
    "changedAt" = EXCLUDED."changedAt";
END;
$$;

CREATE FUNCTION portfolio_snapshot_revision_split_rows()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_profile TEXT;
BEGIN
  -- Sort scopes so a bulk mutation obtains generation-row locks consistently.
  IF TG_OP = 'INSERT' THEN
    FOR v_profile IN SELECT DISTINCT "symbolProfileId" FROM new_rows ORDER BY 1 LOOP
      PERFORM portfolio_snapshot_mark_split_pending(v_profile);
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR v_profile IN SELECT DISTINCT "symbolProfileId" FROM old_rows ORDER BY 1 LOOP
      PERFORM portfolio_snapshot_mark_split_pending(v_profile);
    END LOOP;
  ELSE
    FOR v_profile IN
      SELECT "symbolProfileId" FROM old_rows
      UNION SELECT "symbolProfileId" FROM new_rows ORDER BY 1
    LOOP
      PERFORM portfolio_snapshot_mark_split_pending(v_profile);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER portfolio_snapshot_revision_split_insert
  AFTER INSERT ON "AssetProfileSplit"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_split_rows();
CREATE TRIGGER portfolio_snapshot_revision_split_update
  AFTER UPDATE ON "AssetProfileSplit"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_split_rows();
CREATE TRIGGER portfolio_snapshot_revision_split_delete
  AFTER DELETE ON "AssetProfileSplit"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_split_rows();

CREATE FUNCTION portfolio_snapshot_revision_split_truncate()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_profile TEXT;
BEGIN
  -- Before truncation the old asset identifiers are still available.
  FOR v_profile IN SELECT DISTINCT "symbolProfileId" FROM "AssetProfileSplit" ORDER BY 1 LOOP
    PERFORM portfolio_snapshot_mark_split_pending(v_profile);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER portfolio_snapshot_revision_split_truncate
  BEFORE TRUNCATE ON "AssetProfileSplit"
  FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_split_truncate();

-- Compare-and-set primitive for the future historical-data coordinator.
-- The caller MUST validate the fetched history, persist it and call this
-- function inside the same transaction. On false it MUST abort that transaction.
-- This function alone cannot certify the economic correctness of prices.
CREATE FUNCTION portfolio_snapshot_complete_split_adjustment(p_profile TEXT, p_generation UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE "PortfolioSplitAdjustment" SET "pending" = false
  WHERE "symbolProfileId" = p_profile AND "generation" = p_generation AND "pending";
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count = 1 THEN
    PERFORM portfolio_snapshot_stage_revision('asset:' || p_profile);
    RETURN true;
  END IF;
  RETURN false;
END;
$$;

-- Rotate the existing namespace once at migration installation. Existing splits
-- are not retroactively certified or marked pending: there is no reliable
-- historic evidence of whether their data-gathering jobs completed.
SELECT portfolio_snapshot_stage_revision('global');
COMMIT;
