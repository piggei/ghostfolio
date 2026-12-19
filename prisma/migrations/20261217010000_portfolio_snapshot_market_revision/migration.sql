BEGIN;
CREATE FUNCTION portfolio_snapshot_market_scope(p_source TEXT, p_symbol TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE STRICT AS $$
  SELECT 'market:' || jsonb_build_array(p_source, p_symbol)::text;
$$;

CREATE FUNCTION portfolio_snapshot_revision_market_rows()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_transaction_id TEXT := portfolio_snapshot_revision_transaction_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT DISTINCT portfolio_snapshot_market_scope("dataSource"::text, "symbol"), v_transaction_id
    FROM new_rows WHERE TRUE ON CONFLICT ("scope", "transactionId") DO NOTHING;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT DISTINCT portfolio_snapshot_market_scope("dataSource"::text, "symbol"), v_transaction_id
    FROM old_rows WHERE TRUE ON CONFLICT ("scope", "transactionId") DO NOTHING;
  ELSE
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT portfolio_snapshot_market_scope("dataSource"::text, "symbol"), v_transaction_id
    FROM (SELECT "dataSource", "symbol" FROM old_rows UNION SELECT "dataSource", "symbol" FROM new_rows) AS instruments
    WHERE TRUE ON CONFLICT ("scope", "transactionId") DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION portfolio_snapshot_revision_profile_rows()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  v_transaction_id TEXT := portfolio_snapshot_revision_transaction_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT DISTINCT 'asset:' || "id", v_transaction_id FROM new_rows WHERE TRUE
    ON CONFLICT ("scope", "transactionId") DO NOTHING;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT DISTINCT 'asset:' || "id", v_transaction_id FROM old_rows WHERE TRUE
    ON CONFLICT ("scope", "transactionId") DO NOTHING;
  ELSE
    INSERT INTO "PortfolioSnapshotRevision" ("scope", "transactionId")
    SELECT 'asset:' || "id", v_transaction_id
    FROM (SELECT "id" FROM old_rows UNION SELECT "id" FROM new_rows) AS profiles
    WHERE TRUE ON CONFLICT ("scope", "transactionId") DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  v_table TEXT;
  v_function TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['MarketData', 'SymbolProfile'] LOOP
    v_function := CASE WHEN v_table = 'MarketData' THEN 'portfolio_snapshot_revision_market_rows' ELSE 'portfolio_snapshot_revision_profile_rows' END;
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_insert AFTER INSERT ON %I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION %I()', v_table, v_function);
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_update AFTER UPDATE ON %I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION %I()', v_table, v_function);
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_delete AFTER DELETE ON %I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION %I()', v_table, v_function);
    EXECUTE format('CREATE TRIGGER portfolio_snapshot_revision_truncate AFTER TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION portfolio_snapshot_revision_truncate()', v_table);
  END LOOP;
END;
$$;
COMMIT;
