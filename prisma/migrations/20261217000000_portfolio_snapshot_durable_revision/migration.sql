-- Transactional, append-only revision markers for user financial writes.
BEGIN;
CREATE TABLE "PortfolioSnapshotRevision" (
  "scope" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  "token" UUID NOT NULL DEFAULT gen_random_uuid(),
  CONSTRAINT "PortfolioSnapshotRevision_pkey" PRIMARY KEY ("scope", "transactionId")
);
INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
VALUES ('global', 'initial:' || gen_random_uuid()::text);

CREATE FUNCTION portfolio_snapshot_revision_transaction_id()
RETURNS TEXT LANGUAGE SQL VOLATILE AS $$
  SELECT pg_current_xact_id()::text || ':' ||
    EXTRACT(EPOCH FROM transaction_timestamp())::text;
$$;

CREATE FUNCTION portfolio_snapshot_stage_revision(p_scope TEXT)
RETURNS VOID LANGUAGE SQL SET search_path FROM CURRENT AS $$
  INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
  VALUES (p_scope, portfolio_snapshot_revision_transaction_id())
  ON CONFLICT ("scope", "transactionId") DO NOTHING;
$$;

-- Transition tables coalesce bulk writes per owner, including cascades.
CREATE FUNCTION portfolio_snapshot_revision_user_rows()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_transaction_id TEXT := portfolio_snapshot_revision_transaction_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT DISTINCT COALESCE('user:' || "userId", 'global'), v_transaction_id
    FROM new_rows WHERE TRUE
    ON CONFLICT ("scope", "transactionId") DO NOTHING;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT DISTINCT COALESCE('user:' || "userId", 'global'), v_transaction_id
    FROM old_rows WHERE TRUE
    ON CONFLICT ("scope", "transactionId") DO NOTHING;
  ELSE
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT COALESCE('user:' || "userId", 'global'), v_transaction_id
    FROM (SELECT "userId" FROM old_rows UNION SELECT "userId" FROM new_rows) AS owners WHERE TRUE
    ON CONFLICT ("scope", "transactionId") DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION portfolio_snapshot_revision_user_identity()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM portfolio_snapshot_stage_revision('user:' || NEW."id");
  ELSE
    PERFORM portfolio_snapshot_stage_revision('user:' || OLD."id");
  END IF;
  RETURN NULL;
END;
$$;

-- A relation-only change does not necessarily update the Order row.
CREATE FUNCTION portfolio_snapshot_revision_order_tag()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_user_id TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT "userId" INTO v_user_id FROM "Order" WHERE "id" = OLD."A";
    IF FOUND THEN
      PERFORM portfolio_snapshot_stage_revision('user:' || v_user_id);
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT "userId" INTO v_user_id FROM "Order" WHERE "id" = NEW."A";
    IF FOUND THEN
      PERFORM portfolio_snapshot_stage_revision('user:' || v_user_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION portfolio_snapshot_revision_truncate()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  PERFORM portfolio_snapshot_stage_revision('global');
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'Account', 'AccountBalance', 'AccountCashState', 'CashEvent',
    'Order', 'Settings', 'Tag', 'TagsOnAccounts'
  ] LOOP
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_insert AFTER INSERT ON %I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_user_rows()', v_table);
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_update AFTER UPDATE ON %I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_user_rows()', v_table);
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_delete AFTER DELETE ON %I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_user_rows()', v_table);
  END LOOP;
  FOREACH v_table IN ARRAY ARRAY[
    'Account', 'AccountBalance', 'AccountCashState', 'CashEvent',
    'Order', 'Settings', 'Tag', 'TagsOnAccounts', 'User', '_OrderToTag'
  ] LOOP
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_truncate AFTER TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_truncate()', v_table);
  END LOOP;
END;
$$;

CREATE TRIGGER portfolio_snapshot_revision_user_identity
AFTER INSERT OR DELETE ON "User"
FOR EACH ROW EXECUTE FUNCTION portfolio_snapshot_revision_user_identity();
CREATE TRIGGER portfolio_snapshot_revision_order_tag
AFTER INSERT OR UPDATE OR DELETE ON "_OrderToTag"
FOR EACH ROW EXECUTE FUNCTION portfolio_snapshot_revision_order_tag();

-- Maintenance only: replace visible markers with a fresh token atomically.
-- Concurrent financial transactions do not acquire this advisory lock.
CREATE FUNCTION portfolio_snapshot_compact_revision(p_scope TEXT, p_limit INTEGER DEFAULT 128)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_transaction_id TEXT;
BEGIN
  IF p_limit < 1 THEN
    RAISE EXCEPTION 'Portfolio snapshot revision limit must be positive';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('portfolio-snapshot-revision:' || p_scope, 0)) THEN
    RETURN FALSE;
  END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM "PortfolioSnapshotRevision" WHERE "scope" = p_scope LIMIT p_limit + 1) AS bounded) <= p_limit THEN
    RETURN FALSE;
  END IF;
  v_transaction_id := portfolio_snapshot_revision_transaction_id();
  PERFORM portfolio_snapshot_stage_revision(p_scope);
  DELETE FROM "PortfolioSnapshotRevision"
  WHERE "scope" = p_scope AND "transactionId" <> v_transaction_id;
  RETURN TRUE;
END;
$$;
COMMIT;
