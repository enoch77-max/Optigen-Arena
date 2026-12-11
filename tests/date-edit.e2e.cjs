/* Static preview only. PLAYWRIGHT_DIR=/path/to/playwright node tests/date-edit.e2e.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_DIR || 'playwright');

const base = process.env.BASE_URL || 'http://127.0.0.1:4190';
const seed = JSON.parse(fs.readFileSync('src/preview/demo-workspace.json', 'utf8'));
const screenshots = process.env.SCREENSHOT_DIR;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, message) {
  for (let i = 0; i < 120; i++) { if (await check()) return; await sleep(100); }
  throw new Error(`Timed out: ${message}`);
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const errors = [];

  async function open(width = 1440) {
    const context = await browser.newContext({
      viewport: { width, height: 1000 },
      timezoneId: 'UTC',
      permissions: ['clipboard-read', 'clipboard-write'],
      serviceWorkers: 'block',
    });
    const workspace = {
      ...seed,
      settings: { ...seed.settings, date: '2026-11-23', nextInvoice: 8100 },
      queue: Array.from({ length: 8 }, (_, i) => ({ ...seed.queue[0], id: 20000 + i })),
    };
    const header = JSON.stringify({
      format: 'entries-v1',
      settings: workspace.settings,
      historyOrder: workspace.history.map(({ id }) => id),
      queueOrder: workspace.queue.map(({ id }) => id),
    });
    const entries = [
      ...workspace.history.map((item) => [`h:${item.id}`, JSON.stringify(item)]),
      ...workspace.queue.map((item) => [`q:${item.id}`, JSON.stringify(item)]),
    ];
    const database = JSON.stringify({ personal: { revision: 1, header, entries, updatedAt: '2026-12-05T09:00:00.000Z' } });
    await context.addInitScript((data) => {
      if (!localStorage.getItem('date-edit-e2e-seeded')) {
        localStorage.setItem('prompt-gen:preview-d1:v1', data);
        localStorage.setItem('optigen_prefs_v1', JSON.stringify({ autoCopy: false, dbSeen: true }));
        localStorage.setItem('date-edit-e2e-seeded', '1');
      }
    }, database);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.locator('.conn-pill.is-shared').waitFor();
    return { page, context };
  }

  async function shot(page, name) {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(screenshots, name), fullPage: true });
  }

  try {
    // 1. Desktop: Single prompt result date edit, History row edit (both name & date), Batch edit, Bulk edit, Reload persistence
    {
      const { page, context } = await open(1440);

      // The app lands on Records; switch to Add to generate.
      await page.locator('.view-tabs.top .view-tab').nth(1).click();
      // Generate a single invoice (#8100, 23/11/2026)
      await page.locator('#buyer-name').fill('DATE TEST BUYER');
      await page.getByRole('button', { name: /Generate #8100/ }).click();
      await until(async () => await page.locator('#invoice').inputValue() === '8101', 'single invoice generated');
      assert.match(await page.locator('#prompt-1').innerText(), /231120268100/);
      assert.match(await page.locator('#prompt-1').innerText(), /Invoice Date : 23\/11\/2026/);
      assert.match(await page.locator('#prompt-2').innerText(), /Date : 23-11-26/);

      // Edit date right from the single result bar using the date pill
      await page.getByRole('button', { name: 'Edit prompt date 23/11/2026' }).click();
      const singleDate = page.getByLabel('Edit prompt date');
      await singleDate.fill('2026-12-15');
      await singleDate.press('Enter');
      await until(async () => (await page.locator('#prompt-1').innerText()).includes('Invoice Date : 15/12/2026'), 'prompt 1 date rebuilt on single bar');
      assert.match(await page.locator('#prompt-1').innerText(), /151220268100/);
      assert.match(await page.locator('#prompt-2').innerText(), /Date : 15-12-26/);
      assert.equal(await page.getByRole('button', { name: 'Edit prompt date 15/12/2026' }).count(), 1);

      // Switch to History and verify the updated date is shown, then click the row's Edit button to update both name and date
      await page.locator('.view-tabs.top .view-tab').nth(0).click(); // Records is the first tab
      const row = page.locator('.hist-row[data-invoice="8100"]');
      await row.waitFor();
      assert.equal((await row.locator('.hist-date').innerText()).trim(), '15/12/2026');

      await row.hover();
      await row.getByRole('button', { name: 'Edit name and date for DATE TEST BUYER' }).click();
      await row.getByRole('textbox', { name: 'Edit buyer name' }).fill('UPDATED BUYER');
      await row.getByLabel('Edit prompt date').fill('2026-12-20');
      await shot(page, 'history-inline-edit-desktop.png');
      await row.getByRole('button', { name: 'Save changes' }).click();
      await until(async () => (await row.locator('.hist-name').innerText()).includes('UPDATED BUYER'), 'history name updated');
      await until(async () => (await row.locator('.hist-date').innerText()).trim() === '20/12/2026', 'history date updated');

      // Open prompts from History and verify both name and date rebuilt in Prompt 1 and Prompt 2
      await row.locator('.hist-name').click();
      await page.locator('#prompt-1').waitFor();
      assert.match(await page.locator('#prompt-1').innerText(), /Buyer: MD AMAN ULLAH to Buyer: UPDATED BUYER/);
      assert.match(await page.locator('#prompt-1').innerText(), /201220268100/);
      assert.match(await page.locator('#prompt-1').innerText(), /Invoice Date : 20\/12\/2026/);
      assert.match(await page.locator('#prompt-2').innerText(), /Name: MD AMAN ULLAH to UPDATED BUYER/);
      assert.match(await page.locator('#prompt-2').innerText(), /Date : 20-12-26/);

      // Batch generation + inline batch edit + bulk date edit
      await page.locator('.seg.mode').getByRole('button', { name: 'Batch', exact: true }).click();
      await page.getByRole('textbox', { name: 'Buyer names, one per line' }).fill('BATCH ONE\nBATCH TWO');
      await page.getByRole('button', { name: 'Generate 2 prompts', exact: true }).click();
      await until(async () => await page.locator('.batch-item').count() === 2, 'batch generated');

      // Edit first batch row inline
      const firstBatch = page.locator('.batch-item').first();
      await firstBatch.getByRole('button', { name: 'Edit name and date for BATCH ONE' }).click();
      await firstBatch.getByLabel('Edit prompt date').fill('2026-12-24');
      await firstBatch.getByRole('button', { name: 'Save changes' }).click();
      await firstBatch.locator('.batch-open').click();
      await until(async () => (await firstBatch.locator('.batch-pre').first().innerText()).includes('Invoice Date : 24/12/2026'), 'batch row prompt 1 updated');
      assert.match(await firstBatch.locator('.batch-pre').nth(1).innerText(), /Date : 24-12-26/);

      // Bulk update all batch records via BatchActions More -> Edit prompt date…
      await page.locator('.batch-card').getByLabel(/Select all in batch/).check();
      await page.locator('.batch-card').getByRole('button', { name: 'More selection actions' }).click();
      await page.getByRole('button', { name: 'Edit prompt date…' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('New prompt date').fill('2026-12-28');
      await dialog.getByRole('button', { name: 'Update date' }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('.toast', { hasText: 'Date updated on 2 invoices' }).waitFor();
      await until(async () => (await firstBatch.locator('.batch-pre').first().innerText()).includes('Invoice Date : 28/12/2026'), 'bulk date update applied to batch');
      const secondBatch = page.locator('.batch-item').nth(1);
      await secondBatch.locator('.batch-open').click();
      assert.match(await secondBatch.locator('.batch-pre').first().innerText(), /Invoice Date : 28\/12\/2026/);
      assert.match(await secondBatch.locator('.batch-pre').nth(1).innerText(), /Date : 28-12-26/);

      // Reload page and confirm persistence
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.conn-pill.is-shared').waitFor();
      await page.locator('.view-tabs.top .view-tab').nth(0).click(); // Records is the first tab
      await until(async () => (await page.locator('.hist-row[data-invoice="8100"] .hist-date').innerText()).trim() === '20/12/2026', 'persisted date after reload');
      assert.equal((await page.locator('.hist-row[data-invoice="8101"] .hist-date').innerText()).trim(), '28/12/2026');
      assert.equal((await page.locator('.hist-row[data-invoice="8102"] .hist-date').innerText()).trim(), '28/12/2026');

      // Also verify clicking the date directly in a History row opens the editor focused on date
      const row2 = page.locator('.hist-row[data-invoice="8102"]');
      await row2.getByRole('button', { name: 'Edit prompt date 28/12/2026 for invoice 8102' }).click();
      const dateInput2 = row2.getByLabel('Edit prompt date', { exact: true });
      await dateInput2.waitFor();
      await dateInput2.fill('2026-12-30');
      await dateInput2.press('Enter');
      await page.locator('.toast', { hasText: 'Date updated · prompts rebuilt' }).waitFor();
      assert.equal((await row2.locator('.hist-date').innerText()).trim(), '30/12/2026');

      await context.close();
      console.log('PASS: desktop single, history, batch inline, and bulk prompt date updates + reload persistence');
    }

    // 2. Mobile (390px): Edit date via row ⋯ bottom sheet, zero overflow, prompt rebuilt
    {
      const { page, context } = await open(390);
      await page.locator('.view-tabs.bottom .view-tab').nth(0).click(); // Records is the first tab
      const row = page.locator('.hist-row[data-invoice="3780"]');
      await row.waitFor();
      await row.getByRole('button', { name: 'More actions for invoice 3780' }).click();
      await page.getByRole('menuitem', { name: /Edit date/ }).click();
      await row.getByLabel('Edit prompt date').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'mobile inline editor has no horizontal overflow');
      await row.getByLabel('Edit prompt date').fill('2026-12-31');
      await shot(page, 'history-inline-edit-mobile.png');
      await row.getByRole('button', { name: 'Save changes' }).click();
      await until(async () => (await row.locator('.hist-date').innerText()).trim() === '31/12/2026', 'mobile date updated');
      await row.locator('.hist-name').click();
      await page.locator('#prompt-1').waitFor();
      assert.match(await page.locator('#prompt-1').innerText(), /311220263780/);
      assert.match(await page.locator('#prompt-1').innerText(), /Invoice Date : 31\/12\/2026/);
      assert.match(await page.locator('#prompt-2').innerText(), /Date : 31-12-26/);
      await context.close();
      console.log('PASS: mobile bottom-sheet Edit date… and zero overflow');
    }

    assert.deepEqual(errors, [], 'no uncaught runtime errors');
    console.log('All date-edit browser checks passed.');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
