import type { WorkspaceData } from "./local-store";
import { MAX_BATCH, parsePrescriptions, type Prescription } from "./prescriptions";

/** The seven values of one prescription, in the order they are written and typed. */
export const EYE_FIELDS = ["right.sph", "right.cyl", "right.axis", "left.sph", "left.cyl", "left.axis", "pd"] as const;
export type EyeField = (typeof EYE_FIELDS)[number];
export type EyeUpdate = { id: number; prescription: Prescription };
/** Lets the browser accept a saved edit without downloading the whole workspace again. */
export type EyeReceipt = { baseRevision: number; revision: number };

export const MAX_EYE_UPDATES = MAX_BATCH;

export const EYE_FIELD_LABELS: Record<EyeField, string> = {
  "right.sph": "R/E SPH",
  "right.cyl": "R/E CYL",
  "right.axis": "R/E AXIS",
  "left.sph": "L/E SPH",
  "left.cyl": "L/E CYL",
  "left.axis": "L/E AXIS",
  pd: "P.D",
};

export function getEyeField(prescription: Prescription, field: EyeField): string {
  if (field === "pd") return prescription.pd;
  const [side, key] = field.split(".") as ["right" | "left", "sph" | "cyl" | "axis"];
  return prescription[side][key];
}

export function setEyeField(prescription: Prescription, field: EyeField, value: string): Prescription {
  if (field === "pd") return { ...prescription, pd: value };
  const [side, key] = field.split(".") as ["right" | "left", "sph" | "cyl" | "axis"];
  const eye = { ...prescription[side], [key]: value };
  return side === "right" ? { ...prescription, right: eye } : { ...prescription, left: eye };
}

export function samePrescription(a: Prescription, b: Prescription): boolean {
  return EYE_FIELDS.every((field) => getEyeField(a, field) === getEyeField(b, field));
}

const tidy = (value: unknown) => (typeof value === "string" ? value.replace(/[−–—]/g, "-").trim() : "");

/**
 * Checks typed eye values with the very parser the queue import uses, so the two can never
 * disagree about what is valid. Returns the cleaned prescription, or null when it cannot be used.
 */
export function readPrescription(value: unknown): Prescription | null {
  if (!value || typeof value !== "object") return null;
  const { right, left, pd } = value as { right?: Record<string, unknown>; left?: Record<string, unknown>; pd?: unknown };
  const cells = [right?.sph, right?.cyl, right?.axis, left?.sph, left?.cyl, left?.axis].map(tidy);
  const distance = tidy(pd).replace(/\s*\/\s*/g, "/");
  // One token per cell: nothing typed into a box may spill into another value or start a second set.
  if (cells.some((cell) => !cell || cell.length > 12 || /\s/.test(cell))) return null;
  if (!distance || distance.length > 20 || /\s/.test(distance)) return null;
  const { items, errors } = parsePrescriptions(
    `R/E ${cells.slice(0, 3).join(" ")}\nL/E ${cells.slice(3).join(" ")}\nP.D ${distance}`,
  );
  return errors.length === 0 && items.length === 1 ? items[0] : null;
}

const FILLER: Prescription = {
  right: { sph: "0.00", cyl: "0.00", axis: "0" },
  left: { sph: "0.00", cyl: "0.00", axis: "0" },
  pd: "60",
};

/** Which boxes hold something that cannot be used yet (each one is tested on its own). */
export function invalidEyeFields(prescription: Prescription): EyeField[] {
  return EYE_FIELDS.filter((field) => readPrescription(setEyeField(FILLER, field, getEyeField(prescription, field))) === null);
}

/**
 * Replaces the values of queued sets. Shared by the browser-only store and the API, like the other
 * workspace mutations. An edited set is the user's own data, so it stops being the built-in sample.
 */
export function applyEyeUpdates(workspace: WorkspaceData, updates: readonly EyeUpdate[]): WorkspaceData {
  const next = new Map(updates.map((update) => [update.id, update.prescription]));
  let found = 0;
  const queue = workspace.queue.map((entry) => {
    const prescription = next.get(entry.id);
    if (!prescription) return entry;
    found += 1;
    return { ...entry, isSample: false, prescription };
  });
  if (found !== next.size) throw new Error("Those eye values were already used or removed on another device. Refresh and try again.");
  return { ...workspace, queue };
}
