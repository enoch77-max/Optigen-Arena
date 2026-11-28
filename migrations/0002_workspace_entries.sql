-- Additive: old JSON workspaces remain readable and are moved on their next successful save.
CREATE TABLE IF NOT EXISTS workspace_entries (
  workspace TEXT NOT NULL REFERENCES shared_workspaces(id) ON DELETE CASCADE,
  entry_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (workspace, entry_key)
);
