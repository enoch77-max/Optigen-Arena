import { boolean, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { DEFAULT_REMARK_PRESETS, type Prescription } from "@/lib/prescriptions";
export { sharedWorkspaces } from "./shared-schema";

export const workspaceSettings = pgTable("workspace_settings", {
  id: integer("id").primaryKey().default(1),
  date: text("date").notNull().default("2026-11-23"),
  nextInvoice: integer("next_invoice").notNull().default(2992),
  remark: text("remark").notNull().default("Photochromic"),
  remarkPresets: jsonb("remark_presets").$type<string[]>().notNull().default(DEFAULT_REMARK_PRESETS),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const prescriptionQueue = pgTable("prescription_queue", {
  id: serial("id").primaryKey(),
  rightSph: text("right_sph").notNull(),
  rightCyl: text("right_cyl").notNull(),
  rightAxis: text("right_axis").notNull(),
  leftSph: text("left_sph").notNull(),
  leftCyl: text("left_cyl").notNull(),
  leftAxis: text("left_axis").notNull(),
  pd: text("pd").notNull(),
  isSample: boolean("is_sample").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const promptGenerations = pgTable("prompt_generations", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  date: text("date").notNull(),
  invoiceNumber: integer("invoice_number").notNull(),
  remark: text("remark").notNull(),
  prescription: jsonb("prescription").$type<Prescription>().notNull(),
  promptOne: text("prompt_one").notNull(),
  promptTwo: text("prompt_two").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
