/* Run with PLAYWRIGHT_DIR=/path/to/playwright node tests/saved-batches.e2e.cjs.
 * BASE_URL defaults to the managed preview. Set BASE_URL for an isolated Cloudflare Pages/D1 preview.
 * Uses a random workspace key, never the personal workspace. */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_DIR || 'playwright');

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const key = `saved-batch-qa-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const hash = createHash('sha256').update(key).digest('hex');
const headers = { 'Content-Type': 'application/json', 'x-workspace-key': key };
const firstNames = ['ARUN KUMAR', 'BELA SEN', 'CHITRA DAS', 'DEEPA ROY', 'ESHA ALI', 'FARAH KHAN', 'GOPAL RAO', 'HIMA DAS', 'INDER SINGH'];
const secondNames = ['JAYA MENON', 'KIRAN ROY', 'LEELA NAIR', 'MEERA DAS', 'NAVEEN RAO', 'OMAR KHAN'];

async function api(path, method = 'GET', body) {
  const res = await fetch(`${base}/api/${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${path}: ${JSON.stringify(data)}`);
  return data;
}
async function until(check, message, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`Timed out: ${message}`);
}
const rows = (page) => page.locator('.history-row');
const historyNames = (page) => page.locator('.history-row .history-name > span:first-child').allTextContents();
const buttonMode = (page, mode) => page.locator('.bulk-mode').getByRole('button', { name: new RegExp(`^${mode}`) });

(async () => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const firstContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const a = await firstContext.newPage();
    const errors = [];
    a.on('pageerror', (error) => errors.push(error.message));
    const link = `${base}/#workspace=${encodeURIComponent(key)}`;
    await a.goto(link, { waitUntil: 'domcontentloaded' });
    await a.locator('.pill', { hasText: 'Shared' }).waitFor();
    assert.equal(await a.locator('#invoice').inputValue(), '3785');

    // Load real eye-value blocks through the Eye Value screen, exactly as the user does.
    const sets = Array.from({ length: 22 }, (_, i) => {
      const sph = (-0.25 * (i + 1)).toFixed(2), left = (-0.25 * (i + 2)).toFixed(2);
      return `R/E ${sph} +0.25 ${10 + i}\nL/E ${left} +0.50 ${20 + i}\nP.D ${60 + i % 5}`;
    }).join('\n\n');
    await a.locator('.tab').nth(1).click();
    await a.locator('.bulk').fill(sets);
    await a.locator('.parse.ok', { hasText: '22 sets ready' }).waitFor();
    await a.getByRole('button', { name: 'Add 22 sets' }).click();
    await a.locator('#buyer-name').waitFor();

    // Create a first batch of nine names through the real form.
    await a.locator('.seg.mode').getByRole('button', { name: 'Batch', exact: true }).click();
    await a.getByRole('textbox', { name: 'Buyer names, one per line' }).fill(firstNames.map((name) => name.toLowerCase()).join('\n'));
    await a.getByRole('button', { name: 'Generate 9 prompts' }).click();
    await until(async () => (await a.locator('.batch-item').count()) === 9, 'first batch results');
    assert.deepEqual(await a.locator('.batch-name').allTextContents(), firstNames, 'generated results retain entry order');
    assert.equal(await a.locator('#invoice').inputValue(), '3794');
    await a.getByRole('button', { name: 'All names', exact: true }).click();
    assert.equal(await a.evaluate(() => navigator.clipboard.readText()), firstNames.join('\n'));
    const firstState = await api('workspace');
    const firstRecords = firstState.history.filter((item) => firstNames.includes(item.name));
    assert.equal(new Set(firstRecords.map((item) => item.batchId)).size, 1, 'batch identity saved in database');
    assert.ok(firstRecords.every((item) => item.batchId && item.batchSize === 9));
    const firstBatchId = firstRecords[0].batchId;
    const byPosition = firstRecords.slice().sort((x, y) => x.batchPosition - y.batchPosition);
    assert.deepEqual(byPosition.map((item) => item.name), firstNames);
    assert.ok(byPosition[0].promptOne.includes('2578 to 3785') && !byPosition[0].promptOne.includes('P.D'));
    assert.ok(byPosition[0].promptTwo.includes('P.D') && byPosition[0].promptTwo.includes('60'));

    // Create another separate batch; both groups must remain accessible.
    await a.getByRole('textbox', { name: 'Buyer names, one per line' }).fill(secondNames.join('\n'));
    await a.getByRole('button', { name: 'Generate 6 prompts' }).click();
    await until(async () => (await a.locator('.batch-item').count()) === 6, 'second batch results');
    assert.deepEqual(await a.locator('.batch-name').allTextContents(), secondNames);
    await a.locator('.tab').nth(2).click();
    const chooser = a.getByLabel('Choose saved batch');
    await chooser.waitFor();
    assert.equal(await chooser.locator('option').count(), 2, 'both saved batches are listed');
    assert.deepEqual(await historyNames(a), secondNames, 'History shows latest batch in original order');
    assert.match(await a.locator('.bulk-count').textContent(), /6 selected/);
    const options = await chooser.locator('option').evaluateAll((els) => els.map((el) => ({ value: el.value, text: el.textContent })));
    assert.ok(options[0].text.includes('6 names') && options[1].text.includes('9 names'));
    await chooser.selectOption(firstBatchId);
    assert.deepEqual(await historyNames(a), firstNames, 'choosing previous batch restores the correct order');
    assert.match(await a.locator('.bulk-count').textContent(), /9 selected/);
    const search = a.getByRole('searchbox', { name: 'Search records' });
    await search.fill('HIMA');
    await until(async () => (await historyNames(a)).length === 1, 'search within chosen batch');
    assert.deepEqual(await historyNames(a), ['HIMA DAS']);
    assert.match(await a.locator('.bulk-hidden').textContent(), /8 outside this view/, 'filtered batch retains and clearly reports hidden selections');
    await search.fill('');
    await until(async () => (await historyNames(a)).length === 9, 'clear batch search');
    await a.getByRole('button', { name: 'Copy names', exact: true }).click();
    assert.equal(await a.evaluate(() => navigator.clipboard.readText()), firstNames.join('\n'), 'copy names follows batch order');
    await a.getByRole('button', { name: 'Copy prompt 1', exact: true }).click();
    const promptCopy = await a.evaluate(() => navigator.clipboard.readText());
    assert.equal(promptCopy.split('\n\n---\n\n').length, 9);
    assert.ok(promptCopy.indexOf('ARUN KUMAR') < promptCopy.indexOf('INDER SINGH'));

    // Reload and open a completely separate browser: Batch never resets to zero.
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.locator('.pill', { hasText: 'Shared' }).waitFor();
    await a.locator('.tab').nth(2).click();
    await buttonMode(a, 'Batch').click();
    await a.getByLabel('Choose saved batch').waitFor();
    assert.equal(await a.getByLabel('Choose saved batch').locator('option').count(), 2);
    assert.deepEqual(await historyNames(a), secondNames, 'reload defaults to most recent saved batch');
    assert.match(await buttonMode(a, 'Batch').textContent(), /6/);
    const secondContext = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const b = await secondContext.newPage();
    b.on('pageerror', (error) => errors.push(error.message));
    await b.goto(link, { waitUntil: 'domcontentloaded' });
    await b.locator('.pill', { hasText: 'Shared' }).waitFor();
    await b.locator('.tab').nth(2).click();
    await buttonMode(b, 'Batch').click();
    await b.getByLabel('Choose saved batch').waitFor();
    assert.deepEqual(await historyNames(b), secondNames, 'other device sees same latest batch');
    await b.getByLabel('Choose saved batch').selectOption(firstBatchId);
    assert.deepEqual(await historyNames(b), firstNames, 'other device can open older batch');

    // A new batch created elsewhere must not change the batch currently selected for bulk actions.
    await api('generate', 'POST', { names: ['REMOTE FIRST', 'REMOTE SECOND'], date: '2026-11-23', remark: 'Photochromic', generationMode: 'batch', requestId: 'other-device-batch' });
    await until(async () => await b.getByLabel('Choose saved batch').locator('option').count() === 3, 'other device sees the new batch');
    assert.equal(await b.getByLabel('Choose saved batch').inputValue(), firstBatchId, 'current selection stays pinned');
    assert.deepEqual(await historyNames(b), firstNames, 'new batches cannot silently change bulk-action targets');

    // Update a batch status, rename one saved member, and verify group membership and activity persist.
    const oldFirst = a.locator('.history-row[data-invoice="3785"]');
    await a.getByLabel('Choose saved batch').selectOption(firstBatchId);
    await oldFirst.getByRole('button', { name: 'Mark invoice 3785 as done' }).click();
    await until(async () => (await api('workspace')).history.find((item) => item.invoiceNumber === 3785)?.done === true, 'status saved');
    await oldFirst.getByRole('button', { name: 'Edit name ARUN KUMAR' }).click();
    const editor = a.getByRole('textbox', { name: 'Edit buyer name' });
    await editor.fill('arun kumar corrected');
    await editor.press('Enter');
    await until(async () => (await api('workspace')).history.find((item) => item.invoiceNumber === 3785)?.name === 'ARUN KUMAR CORRECTED', 'rename saved');
    let edited = (await api('workspace')).history.find((item) => item.invoiceNumber === 3785);
    assert.equal(edited.batchId, firstBatchId);
    assert.equal(edited.done, true);
    assert.ok(edited.promptOne.includes('ARUN KUMAR CORRECTED') && edited.promptTwo.includes('ARUN KUMAR CORRECTED'));
    await until(async () => (await historyNames(b))[0] === 'ARUN KUMAR CORRECTED', 'second device sees batch rename');

    // Remove one member; the rest must still be a saved batch after another reload.
    a.once('dialog', (dialog) => dialog.accept());
    await oldFirst.getByRole('button', { name: 'Delete invoice 3785 from history' }).click();
    await until(async () => !(await api('workspace')).history.some((item) => item.invoiceNumber === 3785), 'deleted member removed');
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.locator('.pill', { hasText: 'Shared' }).waitFor();
    await a.locator('.tab').nth(2).click();
    await buttonMode(a, 'Batch').click();
    await a.getByLabel('Choose saved batch').selectOption(firstBatchId);
    assert.equal(await rows(a).count(), 8, 'batch keeps surviving members');
    assert.deepEqual(await historyNames(a), firstNames.slice(1));

    // Older ungrouped records can be explicitly saved as a batch, without changing their prompts or invoice counter.
    await api('generate', 'POST', { names: ['SOLO OLDER'], date: '2026-11-23', remark: 'Photochromic', generationMode: 'single', requestId: 'manual-old-1' });
    await api('generate', 'POST', { names: ['SOLO NEWER'], date: '2026-11-23', remark: 'Photochromic', generationMode: 'single', requestId: 'manual-old-2' });
    await a.getByRole('button', { name: 'Refresh data' }).click();
    await buttonMode(a, 'Custom').click();
    if (await a.getByRole('button', { name: 'Clear selection' }).count()) await a.getByRole('button', { name: 'Clear selection' }).click();
    await a.locator('.history-row[data-invoice="3802"]').waitFor();
    await a.locator('.history-row[data-invoice="3802"]').getByRole('checkbox', { name: /Select invoice/ }).check();
    await a.locator('.history-row[data-invoice="3803"]').getByRole('checkbox', { name: /Select invoice/ }).check();
    await a.getByRole('button', { name: 'Save as batch' }).click();
    await a.locator('.toast', { hasText: 'Saved batch of 2 names' }).waitFor();
    assert.deepEqual(await historyNames(a), ['SOLO OLDER', 'SOLO NEWER']);
    const afterManual = await api('workspace');
    const manual = afterManual.history.filter((item) => item.name.startsWith('SOLO '));
    assert.equal(new Set(manual.map((item) => item.batchId)).size, 1);
    assert.ok(manual[0].batchId.startsWith('manual:'));
    assert.equal(afterManual.settings.nextInvoice, 3804, 'grouping does not allocate an invoice');
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.locator('.pill', { hasText: 'Shared' }).waitFor();
    await a.locator('.tab').nth(2).click();
    await buttonMode(a, 'Batch').click();
    assert.deepEqual(await historyNames(a), ['SOLO OLDER', 'SOLO NEWER'], 'manual group persists as the latest saved batch');
    assert.equal(await a.getByLabel('Choose saved batch').locator('option').count(), 4);

    // If another device deletes the pinned batch, never silently select a different one.
    const manualIds = manual.map((item) => item.id);
    await api('history', 'DELETE', { ids: manualIds });
    await a.getByText('This batch is no longer available.', { exact: false }).waitFor({ timeout: 12000 });
    assert.equal(await a.locator('.bulk-count').count(), 0, 'removed batch cannot leave unrelated records selected');
    assert.equal(await a.getByLabel('Choose saved batch').inputValue(), '', 'another batch is not silently chosen');
    await a.getByLabel('Choose saved batch').selectOption(firstBatchId);
    assert.equal(await rows(a).count(), 8, 'another saved batch can still be selected explicitly');

    // A batch made from a single name is still a batch, even after reopening.
    await a.locator('.tab').first().click();
    await a.locator('.seg.mode').getByRole('button', { name: 'Batch', exact: true }).click();
    await a.getByRole('textbox', { name: 'Buyer names, one per line' }).fill('SINGLE BATCH NAME');
    await a.getByRole('button', { name: 'Generate 1 prompt' }).click();
    await until(async () => (await a.locator('.batch-name').allTextContents()).join() === 'SINGLE BATCH NAME', 'one-name batch generated');
    await a.reload({ waitUntil: 'domcontentloaded' });
    await a.locator('.pill', { hasText: 'Shared' }).waitFor();
    await a.locator('.tab').nth(2).click();
    await buttonMode(a, 'Batch').click();
    assert.deepEqual(await historyNames(a), ['SINGLE BATCH NAME']);
    assert.match(await buttonMode(a, 'Batch').textContent(), /1/, 'single-name batch is not confused with a single-generation record');

    // Responsive picker and row controls stay usable on mobile.
    await a.setViewportSize({ width: 390, height: 844 });
    assert.equal(await a.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    if (process.env.BATCH_SCREENSHOT) await a.screenshot({ path: process.env.BATCH_SCREENSHOT, fullPage: true });
    assert.deepEqual(errors, [], `browser errors: ${errors.join('; ')}`);
    console.log('PASS: 9-name and 6-name batches; saved counts and order after reload; two devices; copy; rename/status/delete; manually grouped older records.');
  } finally {
    if (browser) await browser.close();
    if (!process.env.BASE_URL) execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:5432/app_db', '-q', '-c', `DELETE FROM shared_workspaces WHERE id = '${hash}';`], { stdio: 'ignore' });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
