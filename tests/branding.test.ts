import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import { InstallDialog } from "../src/components/install-app";
import { loadCachedDrafts } from "../src/lib/drafts";
import { createDefaultWorkspace, loadLocalWorkspace, parseBackupJson } from "../src/lib/local-store";
import { workspaceKey } from "../src/lib/sync-client";

test("the application and install dialog display the Optigen brand", () => {
  const app = renderToStaticMarkup(createElement(App));
  const install = renderToStaticMarkup(createElement(InstallDialog, { onClose: () => {} }));
  assert.match(app, /<h1 class="app-brand-name">Optigen<\/h1>/);
  assert.match(install, /Install Optigen/);
  assert.doesNotMatch(app + install, /Prompt Gen/);
});

test("browser and PWA metadata use Optigen consistently", () => {
  const html = readFileSync("index.html", "utf8");
  const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
  const icon = readFileSync("public/icons/icon.svg", "utf8");
  assert.match(html, /<title>Optigen<\/title>/);
  assert.match(html, /name="apple-mobile-web-app-title" content="Optigen"/);
  assert.equal(manifest.name, "Optigen");
  assert.equal(manifest.short_name, "Optigen");
  assert.match(icon, /aria-label="Optigen"/);
});

test("legacy and Optigen backups restore the same workspace", () => {
  const data = createDefaultWorkspace();
  data.settings.nextInvoice = 4123;
  const legacy = parseBackupJson(JSON.stringify({ app: "prompt-gen", ...data }));
  const renamed = parseBackupJson(JSON.stringify({ app: "optigen", ...data }));
  assert.deepEqual(legacy, renamed);
  assert.equal(renamed.settings.nextInvoice, 4123);
});

test("existing browser workspaces, keys, and drafts remain readable", async () => {
  const data = createDefaultWorkspace();
  data.settings.nextInvoice = 4123;
  const values = new Map([
    ["optigen_workspace_v1", JSON.stringify({ ...data, rev: 1 })],
    ["promptgen-workspace-key", "existing-key"],
    ["prompt-gen:typed-drafts:v1:existing-key", JSON.stringify({ singleName: "SAVED BUYER", batchText: "", importText: "" })],
  ]);
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  Object.defineProperty(globalThis, "window", { value: { localStorage }, configurable: true });
  try {
    assert.equal((await loadLocalWorkspace()).settings.nextInvoice, 4123);
    assert.equal(workspaceKey(), "existing-key");
    assert.equal(loadCachedDrafts("existing-key")?.singleName, "SAVED BUYER");
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});