import assert from "node:assert/strict";
import test from "node:test";
import {
  applyGenerationReceipt,
  type GenerationApiResult,
  type GenerationReceipt,
} from "../src/lib/generation";
import { createDefaultWorkspace, parseBackupJson, type WorkspaceData } from "../src/lib/local-store";

test("a backup round trip keeps the drafts the user was typing", () => {
  const data = createDefaultWorkspace();
  data.drafts = {
    singleName: "HALF TYPED BUYER",
    batchText: "ALPHA ONE\nBETA TWO",
    importText: "R/E -0.75 +0.25 115\nL/E -1.00 +0.50 110\nP.D 62.5",
  };
  const backup = JSON.stringify({ app: "optigen", exportedAt: new Date().toISOString(), ...data });
  const restored = parseBackupJson(backup);
  assert.deepEqual(restored.drafts, data.drafts, "restoring a backup must not lose drafts");
  assert.equal(restored.settings.nextInvoice, data.settings.nextInvoice);
});

test("a backup without drafts still restores cleanly", () => {
  const legacy = JSON.stringify({ app: "prompt-gen", settings: createDefaultWorkspace().settings, queue: [], history: [] });
  assert.deepEqual(parseBackupJson(legacy).drafts, undefined);
});

test("replaying an already applied generation receipt never reorders history", () => {
  const base = createDefaultWorkspace();
  const older = { id: 1, invoiceNumber: 3785, name: "OLDER" } as WorkspaceData["history"][number];
  const newer = { id: 2, invoiceNumber: 3786, name: "NEWER" } as WorkspaceData["history"][number];
  const current: WorkspaceData = { ...base, queue: [], history: [newer, older] };

  const receipt: GenerationReceipt = { baseRevision: 7, revision: 7, consumedQueueIds: [], replayed: true };
  const replay: GenerationApiResult = {
    generations: [{ ...older }],
    generation: { ...older },
    settings: base.settings,
    replayed: true,
    receipt,
  };
  const after = applyGenerationReceipt(current, replay, 7);
  assert.equal(after, current, "a replay of rows already in history is a no-op");
  assert.deepEqual(after.history.map((item) => item.invoiceNumber), [3786, 3785]);

  // A genuine receipt still applies, and stays idempotent if the same rows arrive twice.
  const added = { id: 3, invoiceNumber: 3787, name: "ADDED" } as WorkspaceData["history"][number];
  const fresh: GenerationApiResult = {
    generations: [{ ...added }],
    generation: { ...added },
    settings: base.settings,
    replayed: false,
    receipt: { baseRevision: 7, revision: 8, consumedQueueIds: [11], replayed: false },
  };
  const queued = { id: 11, isSample: false, prescription: base.queue[0].prescription };
  const withQueue: WorkspaceData = { ...current, queue: [queued] };
  const applied = applyGenerationReceipt(withQueue, fresh, 7);
  assert.deepEqual(applied.history.map((item) => item.invoiceNumber), [3787, 3786, 3785]);
  assert.deepEqual(applied.queue, [], "the consumed queue row is removed");

  // A duplicate delivery must neither add a second copy nor drop the record it repeats.
  const alreadyApplied: WorkspaceData = { ...withQueue, history: [{ ...added }, newer, older] };
  const duplicated = applyGenerationReceipt(alreadyApplied, fresh, 7);
  assert.deepEqual(duplicated.history.map((item) => item.invoiceNumber), [3787, 3786, 3785]);
  assert.deepEqual(duplicated.queue, [], "the consumed queue row is still removed");

  // Once the workspace moves past the receipt's revision it must be rejected, not applied.
  assert.throws(() => applyGenerationReceipt(applied, fresh, 8), /does not match this workspace/);
});
