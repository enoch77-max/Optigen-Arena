import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const cloudWorkspaces = sqliteTable("shared_workspaces", {
  id: text("id").primaryKey(),
  data: text("data").notNull(),
  revision: integer("revision").notNull().default(1),
  updatedAt: text("updated_at").notNull(),
});

// Each invoice and queue entry is a separate row. The parent keeps settings and ordering.
export const workspaceEntries = sqliteTable("workspace_entries", {
  workspace: text("workspace").notNull().references(() => cloudWorkspaces.id, { onDelete: "cascade" }),
  entryKey: text("entry_key").notNull(),
  payload: text("payload").notNull(),
}, (table) => [primaryKey({ columns: [table.workspace, table.entryKey] })]);
