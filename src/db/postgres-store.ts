import { db } from "@/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { prescriptionQueue, promptGenerations, workspaceSettings } from "./schema";
import { sharedWorkspaces } from "./shared-schema";
import type { WorkspaceStore } from "./workspace-store";
import { createDefaultWorkspace, normalizeWorkspace } from "../lib/local-store";
import { rowToPrescription } from "../lib/server-workspace";

export function postgresStore(): WorkspaceStore | null {
  if (!db) return null;
  const database = db;
  return {
    kind: "postgres",
    async ping() { await database.execute(sql`select 1`); },
    async peek(key) {
      const [row] = await database.select({ revision: sharedWorkspaces.revision }).from(sharedWorkspaces).where(eq(sharedWorkspaces.id, key)).limit(1);
      return row?.revision ?? null;
    },
    async read(key) {
      const [row] = await database.select().from(sharedWorkspaces).where(eq(sharedWorkspaces.id, key)).limit(1);
      if (row) return { data: normalizeWorkspace(row.data), revision: row.revision, updatedAt: row.updatedAt.toISOString() };
      if (key !== "personal") return null;
      // Preserve all data from earlier versions of this app, exactly once.
      const [settings] = await database.select().from(workspaceSettings).where(eq(workspaceSettings.id, 1));
      if (!settings) return null;
      const [queue, history] = await Promise.all([
        database.select().from(prescriptionQueue).orderBy(asc(prescriptionQueue.id)),
        database.select().from(promptGenerations).orderBy(desc(promptGenerations.id)),
      ]);
      const data = normalizeWorkspace({
        settings,
        queue: queue.map((item) => ({ id: item.id, isSample: item.isSample, prescription: rowToPrescription(item) })),
        history: history.map((item) => ({ ...item, createdAt: item.createdAt.toISOString() })),
      });
      const inserted = await database.insert(sharedWorkspaces).values({ id: key, data, revision: 1 }).onConflictDoNothing().returning({ id: sharedWorkspaces.id });
      if (inserted.length) return { data, revision: 1, updatedAt: new Date().toISOString() };
      const [saved] = await database.select().from(sharedWorkspaces).where(eq(sharedWorkspaces.id, key));
      return saved ? { data: normalizeWorkspace(saved.data), revision: saved.revision, updatedAt: saved.updatedAt.toISOString() } : null;
    },
    async insert(key, data) {
      const rows = await database.insert(sharedWorkspaces).values({ id: key, data: normalizeWorkspace(data), revision: 1 }).onConflictDoNothing().returning({ id: sharedWorkspaces.id });
      return rows.length > 0;
    },
    async update(key, revision, data) {
      const rows = await database.update(sharedWorkspaces).set({ data: normalizeWorkspace(data), revision: revision + 1, updatedAt: new Date() })
        .where(and(eq(sharedWorkspaces.id, key), eq(sharedWorkspaces.revision, revision))).returning({ id: sharedWorkspaces.id });
      return rows.length > 0;
    },
  };
}

export function initialWorkspace() {
  return createDefaultWorkspace();
}
