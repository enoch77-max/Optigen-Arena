/* PLAYWRIGHT_DIR=/path/to/playwright node tests/tags.e2e.cjs
 * BASE_URL can be a local Pages + D1 server. Uses a random workspace, never personal. */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_DIR || 'playwright');

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const key = `tags-qa-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const hash = createHash('sha256').update(key).digest('hex');
const headers = { 'Content-Type': 'application/json', 'x-workspace-key': key };
const rx = { right: { sph: '-0.75', cyl: '+0.25', axis: '115' }, left: { sph: '-1.00', cyl: '+0.50', axis: '110' }, pd: '62.5' };

async function api(path, method = 'GET', body) {
  const res = await fetch(`${base}/api/${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${path}: ${JSON.stringify(data)}`);
  return data;
}
async function until(check, message) {
  const end = Date.now() + 20000;
  while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`Timed out: ${message}`);
}
const editor = (page) => page.getByRole('dialog').filter({ has: page.locator('.tags-dialog-head') });
async function typeTag(dialog, name, stage = true) {
  const input = dialog.getByRole('textbox');
  await input.fill(name);
  if (stage) await input.press('Enter');
}
async function submit(page, label) {
  await editor(page).getByRole('button', { name: label, exact: true }).click();
  await editor(page).waitFor({ state: 'hidden' });
}
const row = (page, invoice) => page.locator(`.history-row[data-invoice="${invoice}"]`);
const labels = (locator) => locator.locator('.invoice-tag-group .tag-pill').allTextContents();
const readTags = async (invoice) => (await api('workspace')).history.find((item) => item.invoiceNumber === invoice)?.tags ?? [];

(async () => {
  let browser;
  try {
    // 205 archived invoices exercise D1 parameter limits and client chunking without touching personal data.
    await api('workspace', 'PUT', {
      initial: true, settings: { date: '2026-11-23', nextInvoice: 6000, remark: 'Photochromic', remarkPresets: ['Photochromic'] },
      queue: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, isSample: false, prescription: rx })),
      history: Array.from({ length: 205 }, (_, i) => ({ id: i + 1, invoiceNumber: 5000 + i, name: `ARCHIVE ${i}`, tags: ['Archive'],
        date: '2026-11-23', createdAt: '2026-11-23T09:00:00.000Z', remark: 'Photochromic', prescription: rx,
        promptOne: `Saved 1 ${i}`, promptTwo: `Saved 2 ${i}`, done: true, paid: false, note: 'Keep memo' })).reverse(),
    });
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const a = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
    const b = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    const errors = [];
    a.on('pageerror', (err) => errors.push(err.message)); b.on('pageerror', (err) => errors.push(err.message));
    const url = `${base}/#workspace=${encodeURIComponent(key)}`;
    await a.goto(url, { waitUntil: 'domcontentloaded' });
    await a.locator('.pill', { hasText: 'Shared' }).waitFor();
    await a.getByRole('textbox', { name: /Buyer name/ }).fill('SINGLE TAG BUYER');
    await a.getByRole('button', { name: 'Edit tags for this buyer', exact: true }).click();
    await typeTag(editor(a), 'Expedite', false);
    await editor(a).getByRole('button', { name: 'Create “Expedite”' }).click();
    // Save also applies a typed label even if the user didn't press Enter again.
    await typeTag(editor(a), 'Morning pickup', false);
    await submit(a, 'Use tags');
    await until(async () => (await api('workspace')).drafts?.tags?.single?.length === 2, 'single tag draft persisted');
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.locator('.pill', { hasText: 'Shared' }).waitFor();
    assert.deepEqual(await a.locator('.tag-composer .tag-pill').allTextContents(), ['Expedite', 'Morning pickup']);
    await a.getByRole('button', { name: /Generate #6000/ }).click();
    await until(async () => (await readTags(6000)).length === 2, 'single generation includes tags');
    await until(async () => (await labels(a.locator('.status.ready'))).length === 2, 'pill on single result');
    const styles = await a.locator('.status.ready .tag-pill').evaluateAll((nodes) => nodes.map((node) => {
      const style = getComputedStyle(node); return [style.backgroundColor, style.borderWidth, style.borderRadius];
    }));
    assert.notEqual(styles[0][0], styles[1][0]);
    assert.ok(styles.every(([, border, radius]) => border === '0px' && parseFloat(radius) >= 99), 'different-colored borderless capsules');
    assert.equal(await a.locator('.tag-composer .tag-pill').count(), 0, 'single draft tags cleared after generation');

    await a.locator('.seg.mode').getByRole('button', { name: 'Batch', exact: true }).click();
    await a.getByRole('textbox', { name: 'Buyer names, one per line' }).fill('LINA SINGH\nDEV PATEL\nJUNE WONG');
    await a.getByRole('button', { name: 'Edit shared batch tags' }).click();
    await editor(a).getByRole('button', { name: 'Expedite', exact: true }).click();
    await submit(a, 'Use tags');
    await a.getByRole('button', { name: 'Tags for DEV PATEL', exact: true }).click();
    assert.ok(await editor(a).getByText('Shared with this batch').isVisible());
    await typeTag(editor(a), 'Call first');
    await submit(a, 'Use tags');
    await a.getByRole('button', { name: 'Generate 3 prompts' }).click();
    await a.locator('.batch-item').nth(2).waitFor();
    await until(async () => a.locator('#invoice').inputValue().then((v) => v === '6004'), 'batch saved');
    assert.deepEqual(await readTags(6001), ['Expedite']);
    assert.deepEqual(await readTags(6002), ['Expedite', 'Call first']);
    assert.deepEqual(await readTags(6003), ['Expedite']);
    await a.getByRole('button', { name: 'Edit tags for invoice 6001', exact: true }).click();
    await typeTag(editor(a), 'After generation');
    await submit(a, 'Save tags');
    assert.deepEqual(await labels(a.locator('.batch-item').first()), ['Expedite', 'After generation']);

    // A failed post-generation edit retains the picker and label; a retry saves it once.
    await a.locator('.tab').nth(2).click();
    await row(a, 6002).getByRole('button', { name: 'Edit tags for invoice 6002', exact: true }).click();
    await typeTag(editor(a), 'Ready to bill');
    await a.route('**/api/tags', (route) => route.fulfill({ status: 400, json: { error: 'Simulated tag save failure' } }));
    await editor(a).getByRole('button', { name: 'Save tags' }).click();
    await editor(a).getByRole('alert').filter({ hasText: 'Simulated tag save failure' }).waitFor();
    assert.ok(await editor(a).getByRole('button', { name: 'Deselect tag Ready to bill' }).isVisible());
    await a.unroute('**/api/tags'); await submit(a, 'Save tags');
    assert.deepEqual(await readTags(6002), ['Expedite', 'Call first', 'Ready to bill']);

    // Update a complete saved batch; tags not selected for removal stay in place.
    await a.getByRole('button', { name: 'Edit tags', exact: true }).click();
    await editor(a).getByRole('button', { name: 'Remove tags', exact: true }).click();
    await editor(a).getByRole('button', { name: 'Expedite', exact: true }).click();
    await submit(a, 'Remove from selected');
    assert.deepEqual(await readTags(6000), ['Expedite', 'Morning pickup']);
    assert.deepEqual(await readTags(6001), ['After generation']);
    assert.deepEqual(await readTags(6002), ['Call first', 'Ready to bill']);
    assert.deepEqual(await readTags(6003), []);
    await a.getByRole('button', { name: 'Clear selection' }).click();
    await a.getByRole('combobox', { name: 'Filter by tag' }).selectOption('tag:archive');
    await a.getByRole('checkbox', { name: 'Select all matching (205)' }).check();
    await a.getByRole('button', { name: 'Edit tags', exact: true }).click();
    await typeTag(editor(a), 'Reviewed');
    const writes = [];
    a.on('request', (request) => { if (request.url().endsWith('/api/tags')) writes.push(request.postDataJSON().updates.length); });
    await submit(a, 'Add to selected');
    assert.deepEqual(writes, [200, 5]);
    const saved = await api('workspace');
    const old = saved.history.filter((record) => record.invoiceNumber < 6000);
    assert.equal(old.length, 205);
    assert.ok(old.every((record) => record.tags.includes('Reviewed') && record.tags.includes('Archive') && record.done && record.note === 'Keep memo' && record.promptOne.startsWith('Saved 1')));
    assert.equal(saved.settings.nextInvoice, 6004);
    assert.equal(saved.queue.length, 6);

    await b.goto(url, { waitUntil: 'domcontentloaded' });
    await b.locator('.pill', { hasText: 'Shared' }).waitFor();
    await b.locator('.tab').nth(2).click();
    await row(b, 6002).waitFor();
    assert.deepEqual(await labels(row(b, 6002)), ['Call first', 'Ready to bill']);
    await row(b, 6002).getByRole('button', { name: 'Edit tags for invoice 6002', exact: true }).click();
    const box = await editor(b).boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 391, 'mobile dialog fits');
    await b.keyboard.press('Escape');
    await editor(b).waitFor({ state: 'hidden' });
    assert.equal(await b.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.deepEqual(errors, []);
    console.log('PASS: saved tag colors, draft reload, Single and Batch generation, per-buyer tags, post-generation editing, failed-save retry, bulk update of 205 invoices, and cross-device/mobile display.');
  } finally {
    if (browser) await browser.close();
    if (!process.env.BASE_URL) execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:5432/app_db', '-q', '-c', `DELETE FROM shared_workspaces WHERE id = '${hash}';`], { stdio: 'ignore' });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
