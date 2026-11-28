import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { WorkspaceData } from "../lib/local-store";

export const sharedWorkspaces = pgTable("shared_workspaces", {
  id: text("id").primaryKey(),
  data: jsonb("data").$type<WorkspaceData>().notNull(),
  revision: integer("revision").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
