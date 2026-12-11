/* Static preview only. PLAYWRIGHT_DIR=/path/to/playwright node tests/history-groups.e2e.cjs
 * Each scenario uses isolated browser storage; this never mutates a live D1 workspace. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_DIR || 'playwright');
const base = process.env.BASE_URL || 'http://127.0.0.1:4173';
const seed = JSON.parse(fs.readFileSync('src/preview/demo-workspace.json', 'utf8'));
const screenshots = process.env.SCREENSHOT_DIR;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, message) {
  for (let i = 0; i < 120; i++) { if (await check()) return; await sleep(100); }
  throw new Error(`Timed out: ${message}`);
}
const clean = (value) => value.replace(/\s+/g, ' ').trim();
const text = async (locator) => clean(await locator.innerText());

function record(id, patch = {}) {
  return { ...seed.history[0], id, invoiceNumber: 6000 + id, name: `BUYER ${id}`,
    done: false, paid: false, tags: [], activity: [], note: '',
    createdAt: '2026-12-05T09:00:00.000Z', ...patch };
}
function batch(start, count, stamp = '2026-12-05T09:00:00.000Z') {
  return Array.from({ length: count }, (_, position) => record(start + position, {
    batchId: `batch:${start}`, batchPosition: position, batchSize: count, createdAt: stamp, batchCreatedAt: stamp,
  }));
}
function detailedFixture() {
  const first = batch(1, 5, '2026-12-05T08:00:00.000Z');
  const names = ['POMBO FIRST', 'DRIVER FIRST', 'JUBAIR BUYER', 'DRIVER SECOND', 'POMBO SECOND'];
  const tags = [['Pombo'], ['Driver', 'Rush'], ['Jubair'], ['driver', 'rush'], ['Pombo']];
  first.forEach((item, index) => { item.name = names[index]; item.tags = tags[index]; });
  first[3].done = true;
  const single = record(6, { name: 'SOLO DRIVER', requestId: 'single-six', createdAt: '2026-12-05T08:30:00.000Z', tags: ['Driver', 'Rush'] });
  const latest = batch(7, 2);
  latest[0].name = 'LATEST FIRST'; latest[1].name = 'LATEST SECOND'; latest[0].done = true;
  return [...latest.reverse(), single, ...first.reverse()];
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const errors = [];
  async function open(records, width = 1440) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, timezoneId: 'UTC',
      permissions: ['clipboard-read', 'clipboard-write'], serviceWorkers: 'block' });
    const workspace = { ...seed, settings: { ...seed.settings, nextInvoice: 8000,
      tagLibrary: [{ name: 'Driver', hue: 218 }, { name: 'Jubair', hue: 158 }, { name: 'Pombo', hue: 330 }, { name: 'Rush', hue: 28 }] },
    history: records, queue: Array.from({ length: 12 }, (_, i) => ({ ...seed.queue[0], id: 10000 + i })) };
    const header = JSON.stringify({ format: 'entries-v1', settings: workspace.settings,
      historyOrder: records.map(({ id }) => id), queueOrder: workspace.queue.map(({ id }) => id) });
    const entries = [ ...records.map((item) => [`h:${item.id}`, JSON.stringify(item)]),
      ...workspace.queue.map((item) => [`q:${item.id}`, JSON.stringify(item)]) ];
    const database = JSON.stringify({ personal: { revision: 1, header, entries, updatedAt: '2026-12-05T09:00:00.000Z' } });
    await context.addInitScript((data) => {
      if (!localStorage.getItem('history-group-test-seeded')) {
        localStorage.setItem('prompt-gen:preview-d1:v1', data);
        localStorage.setItem('optigen_prefs_v1', JSON.stringify({ autoCopy: false, dbSeen: true }));
        localStorage.setItem('history-group-test-seeded', '1');
      }
    }, database);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(() => window.__promptGenPreviewD1__), true, 'only run against the isolated Vite preview');
    await page.locator('.conn-pill.is-shared').waitFor();
    return { page, context };
  }
  async function history(page) {
    const bar = page.viewportSize().width < 800 ? '.view-tabs.bottom' : '.view-tabs.top';
    await page.locator(`${bar} .view-tab`).nth(0).click(); // Records is the first tab
    await page.getByRole('table', { name: 'Saved records' }).waitFor();
  }
  async function batchesView(page) {
    const button = page.getByRole('group', { name: 'Records view', exact: true }).getByRole('button', { name: /Record stack/ });
    // A toast or sticky heading can briefly sit over the switcher; one bounded retry is enough.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await button.click({ timeout: 4000 });
        await page.waitForTimeout(120);
        return;
      } catch (error) {
        if (attempt === 1) throw error;
      }
    }
  }
  const summary = (page) => page.getByTestId('history-result-count');
  const footer = (page) => page.getByTestId('history-page-count');
  const rowIds = (page) => page.locator('.hist-row').evaluateAll((rows) => rows.map((row) => Number(row.dataset.selectId)));
  const selectedIds = (page) => page.locator('.hist-row.is-selected').evaluateAll((rows) => [...new Set(rows.map((row) => Number(row.dataset.selectId)))]);
  const refresh = (page) => page.getByRole('button', { name: 'Refresh data', exact: true }).click();
  const api = (page, endpoint, body) => page.evaluate(async ({ endpoint, body }) => {
    const response = await fetch(`/api/${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  }, { endpoint, body });
  async function shot(page, name) {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(screenshots, name), fullPage: true });
  }
  async function shotLanding(page, name) {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, { recursive: true });
    const landing = page.getByTestId('record-stack-landing');
    await landing.scrollIntoViewIfNeeded();
    await landing.screenshot({ path: path.join(screenshots, name) });
    await page.evaluate(() => window.scrollTo(0, 0));
  }

  try {
    {
      const { page, context } = await open(Array.from({ length: 19 }, (_, i) => batch(i * 2 + 1, 2)).flat().reverse());
      await history(page);
      assert.equal(await page.getByRole('group', { name: 'Records view', exact: true }).getByRole('button', { name: 'All records', exact: true }).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.getByRole('group', { name: 'Records view', exact: true }).getByRole('button', { name: /Record stack/ }).getAttribute('aria-pressed'), 'false');
      assert.equal(await page.locator('.hist-generation-heading').count(), 0);
      assert.equal(await page.locator('.hist-row').count(), 38);
      assert.equal(await text(summary(page)), '38 records');
      assert.equal(await page.locator('.hist-row.is-selected').count(), 0);
      await batchesView(page);
      const landing = page.getByTestId('record-stack-landing');
      await landing.waitFor();
      const landingText = await landing.innerText();
      assert.match(landingText, /record stack/i, 'the landing page is labelled Record Stack');
      assert.equal(await page.locator('.stack-eyebrow').getAttribute('class'), 'stack-eyebrow');
      assert.match(landingText, /Every record keeps the stack it was generated in\./);
      assert.match(landingText, /Names generated together stay together\./);
      assert.equal(await page.locator('.stack-card').count(), 5, 'hero shows the five newest records');
      assert.equal(await page.locator('.stack-tile').count(), 6, 'stack grid caps at six with an overflow control');
      await shotLanding(page, 'record-stack-landing-desktop.png');
      assert.match(landingText, /Show all 19 stacks/);
      assert.deepEqual(await page.locator('.stack-stat-value').allInnerTexts(), ['38', '19', '0', '0']);
      const tabsText = await page.locator('.view-tabs.top').innerText();
      assert.match(tabsText, /Add/);
      assert.match(tabsText, /Eye Value/);
      assert.match(tabsText, /Records/);
      await page.getByRole('searchbox', { name: 'Search records' }).fill('BUYER 1');
      await page.waitForTimeout(150);
      assert.equal(await page.getByTestId('record-stack-landing').count(), 0, 'the landing page yields to active search results');
      await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
      await landing.waitFor();
      assert.equal(await page.locator('.hist-generation-heading').count(), 19);
      assert.equal(await page.locator('.hist-row').count(), 38);
      assert.equal(await text(summary(page)), '38 records · 19 batches');
      assert.equal(await text(footer(page)), 'Showing all 38 records in 19 batches');
      assert.equal(await page.getByLabel('Choose saved batch').count(), 0);
      await page.getByRole('group', { name: 'Records view', exact: true }).getByRole('button', { name: 'All records', exact: true }).click();
      assert.equal(await page.locator('.hist-generation-heading').count(), 0);
      assert.equal(await page.locator('.hist-row').count(), 38);
      await context.close();
      console.log('PASS: Records opens in All records by default; Record stack shows all 19 groups and 38 records');
    }
    {
      const { page, context } = await open(detailedFixture());
      await history(page);
      assert.deepEqual(await rowIds(page), [8, 7, 6, 5, 4, 3, 2, 1], 'Records defaults to All records');
      await batchesView(page);
      assert.deepEqual(await rowIds(page), [7, 8, 6, 1, 2, 3, 4, 5]);
      await page.getByLabel('Group records').selectOption('tags');
      assert.deepEqual(await rowIds(page), [6, 2, 4, 3, 1, 5, 6, 2, 4, 7, 8]);
      assert.equal(await text(summary(page)), '8 records · 3 batches · 5 tag groups');
      assert.equal(await page.locator('.hist-tag-heading').count(), 5);
      assert.equal(await page.locator('.hist-tag-heading').nth(3).getAttribute('data-tag-section'), 'rush');
      assert.equal(await page.locator('.hist-tag-batch-heading').count(), 7);
      assert.deepEqual((await rowIds(page)).slice(6, 9), [6, 2, 4], 'Rush invoices from differently dated generations stay adjacent');
      await shot(page, 'batches-desktop.png');

      await page.locator('.hist-tag-heading').nth(0).getByRole('checkbox').check();
      assert.equal(new Set(await selectedIds(page)).size, 3);
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      await page.locator('.hist-row[data-select-id="2"] input').first().click();
      await page.locator('.hist-row[data-select-id="3"] input').click({ modifiers: ['Shift'] });
      assert.deepEqual(await selectedIds(page), [2, 4, 3]);
      await page.getByRole('button', { name: 'Copy selected buyer names', exact: true }).click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'DRIVER FIRST\nDRIVER SECOND\nJUBAIR BUYER');
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();

      await page.getByLabel('Filter by tag', { exact: true }).selectOption('tag:rush');
      assert.deepEqual(await rowIds(page), [6, 2, 4]);
      assert.equal(await text(summary(page)), '3 of 8 records · 2 of 3 batches · 1 tag group');
      assert.equal(await text(page.locator('.hist-tag-heading')), 'Rush 3 records');
      await page.locator('.hist-tag-batch-heading').last().getByRole('checkbox').check();
      assert.deepEqual(await selectedIds(page), [2, 4], 'filtered generation subgroup selection never selects hidden members');
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      await page.getByRole('group', { name: 'Filter by status', exact: true }).getByRole('button', { name: /^Done/ }).click();
      assert.deepEqual(await rowIds(page), [4]);
      assert.equal(await text(summary(page)), '1 of 8 records · 1 of 3 batches · 1 tag group');
      await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
      assert.equal(await page.locator('.hist-tag-heading').count(), 5);
      assert.equal(await page.getByLabel('Group records').inputValue(), 'tags');

      await page.getByRole('searchbox', { name: 'Search records' }).fill('#6005');
      await until(async () => (await rowIds(page)).length === 1, 'invoice search');
      assert.deepEqual(await rowIds(page), [5]);
      assert.match(await text(page.locator('.hist-tag-batch-heading')), /1 record/);
      await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
      await until(async () => (await rowIds(page)).length === 11, 'clear search');

      await page.getByRole('group', { name: 'Records view', exact: true }).getByRole('button', { name: 'All records', exact: true }).click();
      await page.getByRole('button', { name: 'More actions for invoice 6001', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Show its batch', exact: true }).click();
      await until(async () => await page.locator('.hist-tag-batch-heading:focus').count() === 1, 'jump to its batch');
      assert.equal(await page.locator('.hist-tag-heading').count(), 5, 'jumping into a generation scrolls without filtering other tags');
      assert.equal(await page.locator('.hist-row').count(), 11);

      await api(page, 'tags', { updates: [{ id: 3, add: ['Driver'], remove: [] }] });
      await refresh(page);
      await until(async () => (await rowIds(page)).join(',') === '6,2,3,4,3,1,5,6,2,4,7,8', 'tag update regrouping');
      assert.equal(await text(summary(page)), '8 records · 3 batches · 5 tag groups');
      await api(page, 'status', { updates: [{ id: 2, archived: true }, { id: 4, archived: true }] });
      await refresh(page);
      await until(async () => new Set(await rowIds(page)).size === 6, 'archived records removed from active groups');
      assert.equal(await text(summary(page)), '6 records · 3 batches · 5 tag groups');
      await api(page, 'status', { updates: [{ id: 2, archived: false }, { id: 4, archived: false }] });
      await refresh(page);
      await until(async () => new Set(await rowIds(page)).size === 8, 'restored records return to original group');

      await page.locator('.hist-row[data-select-id="2"] input').first().check();
      await page.locator('.hist-row[data-select-id="4"] input').first().check();
      await page.getByRole('button', { name: 'Tag selected invoices', exact: true }).click();
      const editor = page.getByRole('dialog', { name: 'Edit tags on 2 invoices', exact: true });
      await editor.getByRole('textbox').fill('Jubair');
      await editor.getByRole('button', { name: 'Add to selected', exact: true }).click();
      await editor.waitFor({ state: 'hidden' });
      await until(async () => (await rowIds(page)).join(',') === '6,2,3,4,2,3,4,1,5,6,2,4,7,8', 'multi-tag records appear in every global matching section');
      assert.equal(new Set(await rowIds(page)).size, 8, 'multi-tag records still count as one invoice');
      assert.equal(await text(summary(page)), '8 records · 3 batches · 5 tag groups');
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.conn-pill.is-shared').waitFor();
      await history(page);
      assert.deepEqual(await rowIds(page), [8, 7, 6, 5, 4, 3, 2, 1], 'reload opens Records in All records by default');
      await batchesView(page);
      assert.deepEqual(await rowIds(page), [7, 8, 6, 1, 2, 3, 4, 5]);
      await context.close();
      console.log('PASS: tag stacks, counts, Shift selection/copy, filtered selection, batch navigation, multi-tag editing, archive/restore and reload');
    }
    {
      const { page, context } = await open([]);
      await page.locator('.view-tabs.top .view-tab').nth(1).click(); // open the Add section first
      await page.locator('.seg.mode').getByRole('button', { name: 'Batch', exact: true }).click();
      await page.getByRole('textbox', { name: 'Buyer names, one per line' }).fill('ARUN KUMAR\nBELA SEN\nCHITRA DAS\nDEEPA ROY\nESHA ALI');
      await page.getByRole('button', { name: 'Generate 5 prompts', exact: true }).click();
      await until(async () => await page.locator('.batch-item').count() === 5, 'generated batch results');
      await history(page);
      assert.equal(await text(summary(page)), '5 records');
      await batchesView(page);
      assert.equal(await text(summary(page)), '5 records · 1 batch');
      await page.locator('.view-tabs.top .view-tab').nth(1).click(); // Add is the second tab
      await page.locator('.seg.mode').getByRole('button', { name: 'Single', exact: true }).click();
      await page.locator('#buyer-name').fill('SOLO BUYER');
      await page.getByRole('button', { name: /Generate #8005/ }).click();
      await until(async () => await page.locator('#invoice').inputValue() === '8006', 'single generation');
      await history(page);
      assert.equal(await text(summary(page)), '6 records · 2 batches');
      assert.match(await text(page.locator('.hist-generation-heading').first()), /Single generation.*1 record/);
      assert.match(await text(page.locator('.hist-generation-heading').last()), /Generated together.*5 records/);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.conn-pill.is-shared').waitFor();
      await history(page);
      assert.equal(await text(summary(page)), '6 records');
      await batchesView(page);
      assert.equal(await text(summary(page)), '6 records · 2 batches');
      await context.close();
      console.log('PASS: a real five-name generation followed by a single stays in two groups after reload');
    }
    {
      const { page, context } = await open(Array.from({ length: 19 }, (_, i) => batch(i * 9 + 1, 9)).flat().reverse());
      await history(page);
      await batchesView(page);
      assert.equal(await text(summary(page)), '171 records · 19 batches');
      assert.equal(await page.locator('.hist-row').count(), 108);
      assert.equal(await text(footer(page)), 'Showing 108 of 171 records in 12 of 19 batches');
      await page.getByRole('button', { name: /Show more/ }).click();
      assert.equal(await page.locator('.hist-row').count(), 171);
      assert.equal(await text(footer(page)), 'Showing all 171 records in 19 batches');
      assert.equal(new Set(await rowIds(page)).size, 171);
      await context.close();
      console.log('PASS: pagination keeps entire groups and clearly distinguishes loaded versus total records');
    }
    {
      const { page, context } = await open(detailedFixture(), 390);
      await history(page);
      await batchesView(page);
      await page.getByLabel('Group records').selectOption('tags');
      assert.equal(await text(summary(page)), '8 records · 3 batches · 5 tag groups');
      await page.locator('.hist-tag-heading').nth(0).getByRole('checkbox').check();
      assert.equal(new Set(await selectedIds(page)).size, 3);
      await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'phone layout has no horizontal overflow');
      await shot(page, 'batches-mobile.png');
      await context.close();
      console.log('PASS: mobile grouping, group selection and layout');
    }
    assert.deepEqual(errors, [], 'no uncaught runtime errors');
    console.log('All stacked history browser checks passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });