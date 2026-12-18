// Launched by check_browser.py with an isolated browser and disposable server.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const [, , port, folder] = process.argv;

async function check(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const find = selector => page.locator(selector);
  const click = selector => find(selector).click();
  const wait = (selector, text) => find(selector).filter({hasText: text}).waitFor();
  async function download(selector, name) {
    const [file] = await Promise.all([page.waitForEvent('download'), click(selector)]);
    await file.saveAs(path.join(folder, name));
  }
  async function navigate(view) {
    const button = find(`nav [data-view="${view}"]`);
    if (!await button.isVisible()) await click('#menu-toggle');
    await button.click();
    await find('#' + view).waitFor();
  }
  async function fits() {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), page.url());
  }

  await page.goto(`http://127.0.0.1:${port}/#quality`);
  await wait('#quality-page-info', '71 matching');
  await find('#quality-search').fill('V-100');
  await wait('#quality-page-info', '1 matching issue ·');
  await click('#quality-next-issue');
  await find('#editor-tab-1[aria-selected=true]').waitFor();
  await click('#close');
  await click('#quality-reset');
  await wait('#quality-page-info', '71 matching');
  await click('[aria-controls=exclusion-panel]');
  await click('#excluded-next');
  await wait('#excluded-page-info', '2 of 2');
  assert.match(await find('#quality-page-info').textContent(), /1 of 2/);
  await click('[aria-controls=snapshot-panel]');
  await find('#snapshot-name').fill('Synthetic register');
  await download('#snapshot-create', 'snapshot.json');
  const snapshot = JSON.parse(fs.readFileSync(path.join(folder, 'snapshot.json'), 'utf8'));
  assert.equal(snapshot.assets.length, 84);
  assert.equal(snapshot.excluded.length, 71);

  await navigate('yearly');
  await wait('.plan-caption', '183 scheduled');
  assert.equal(await find('#yearly tbody tr').count(), 100);
  await page.getByRole('button', {name: '19 December inspections', exact: true}).click();
  assert.match(await find('#yearly tr:has(:focus) td:first-child').innerText(), /-12$/);
  await find('#year-carry').check();
  await wait('.plan-caption', '28 earlier');
  await download('#year-xlsx', 'annual.xlsx');
  await download('#year-csv', 'annual.csv');
  await page.evaluate(() => window.addEventListener('beforeprint', () => {
    window.printRows = document.querySelectorAll('#yearly tbody tr').length;
  }));
  await page.pdf({format: 'A4'});
  assert.equal(await page.evaluate(() => window.printRows), 211);
  await page.waitForFunction(() => document.querySelectorAll('#yearly tbody tr').length === 100);

  await navigate('assets');
  await wait('#asset-count', '155 assets');
  await find('#search').fill('scrubber');
  await wait('#asset-count', '26 assets');
  await download('#register-xlsx', 'register.xlsx');
  await download('#csv', 'register.csv');

  // Simulate changing the selection while the preview is in flight.
  const pick = find('#asset-rows input[type=checkbox]').first();
  await pick.check();
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  await page.route('**/api/verification/bulk/preview', async route => {
    await hold;
    await route.continue();
  }, {times: 1});
  await click('#verify-selected');
  await pick.uncheck();
  release();
  await wait('#message', 'Selection changed');
  assert.equal(await find('#batch-verification-dialog').isVisible(), false);
  await click('[data-open-excel]');
  await find('#excel-mode').waitFor();
  await click('#backup');
  await wait('#message', 'Recovery copy saved');
  await click('#import nav button:has-text("Recovery")');
  await download('#recovery-download', 'recovery.zip');

  await page.emulateMedia({colorScheme: 'dark'});
  await navigate('assets');
  await wait('#asset-count', '26 assets');
  for (const width of [768, 375]) {
    await page.setViewportSize({width, height: 812});
    await fits();
  }
  await navigate('reconciliation');
  for (const name of ['batch0.xlsx', 'batch1.xlsx']) {
    await find('#recon-file').setInputFiles(path.join(folder, name));
    if (name === 'batch1.xlsx') {
      await wait('#recon-file-status', name);
      await wait('#recon-file-status', 'batch0.xlsx');
      page.once('dialog', dialog => dialog.accept());
    }
    await click('#recon-import');
    await wait('#recon-saved', name);
    await fits();
    assert.equal(await find('#recon-search').inputValue(), '');
    await find('#recon-search').fill('No results');
  }
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await chromium.launch({channel: 'chrome', headless: true});
  try {
    await check(await browser.newPage({viewport: {width: 1440, height: 900}, colorScheme: 'light'}));
  } finally {
    await browser.close();
  }
})();
