-- Fast idempotent generation receipts: match only history rows for this request ID.
-- The query remains correct without the index, but production should run migrations before deploy.
CREATE INDEX IF NOT EXISTS workspace_entries_generation_request
ON workspace_entries(workspace, json_extract(payload, '$.requestId'))
WHERE entry_key LIKE 'h:%';
