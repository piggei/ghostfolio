-- NG: access to personal scratchpad content requires explicit consent.
-- Preserve the original upstream migration and its checksum.
-- Existing MCP credentials retain all other permissions.
-- Scratchpad content and OAuth token records remain unchanged.

BEGIN;

UPDATE "Access"
SET "scopes" = array_remove("scopes", 'scratchpad:read')
WHERE "type" = 'MCP'
  AND 'scratchpad:read' = ANY("scopes");

COMMIT;
