const { test, expect } = require('@playwright/test');

const appUrl = 'http://127.0.0.1:8765/hanshoku-kanri-okayama/';
const namespace = 'hanshoku-kanri-okayama-v1';
const date = '2026-12-11';
const snapshot = {
  morningList: ['940', '941'].map((sowNo, i) => ({ sowNo, penNo: String(i + 1), reason: '育成', btHistory: [] })),
  locationList: ['940', '941'].map((sowNo, i) => ({ sowNo, penNo: String(i + 1), area: '繁殖舎', status: '' })),
  postMatingList: [], reheatCheckList: [], pregnancyCheckList: [], farrowingList: [], nursingList: [],
  penTaskList: [], accidentList: [], matingPlanList: [], penList: []
};

test('BT横の発情兆候をワンタップで選び、BT値と同じ記録で圏外保存し再起動後もハートを表示する', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await context.addInitScript(({ namespace, snapshot }) => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      if (localStorage.getItem(namespace + ':heat-fixture')) return;
      localStorage.setItem(namespace + ':auth-token', 'fixture-token');
      localStorage.setItem(namespace + ':data-snapshot', JSON.stringify(snapshot));
      localStorage.setItem(namespace + ':heat-fixture', '1');
    }, { namespace, snapshot });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1' || url.pathname === '/mock-backend') return route.abort('internetdisconnected');
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(appUrl);
    await expect(page.locator('#card-940')).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await context.setOffline(true);
    await page.locator('#card-940 .btn-bt').click();
    const toggle = page.getByRole('button', { name: '発情兆候', exact: true });
    await expect(toggle).toHaveText('発情兆候');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#bt-value').fill('40');
    await page.locator('#bt-date').fill(date);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const positions = await page.locator('#bt-modal').evaluate(el => {
      const input = el.querySelector('#bt-value').getBoundingClientRect();
      const button = el.querySelector('#bt-heat-sign').getBoundingClientRect();
      return { inputRight: input.right, buttonLeft: button.left, inputTop: input.top, buttonTop: button.top, buttonRight: button.right, viewport: innerWidth };
    });
    expect(positions.buttonLeft).toBeGreaterThan(positions.inputRight);
    expect(Math.abs(positions.buttonTop - positions.inputTop)).toBeLessThan(2);
    expect(positions.buttonRight).toBeLessThanOrEqual(positions.viewport);
    await page.locator('#bt-modal .submit-btn').click();
    await expect(page.locator('#card-940 .bt-heat-mark')).toHaveText('♥');
    await expect(page.locator('#card-940 .bt-chip')).toContainText('40');
    await page.locator('#card-941 .btn-bt').click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await toggle.click();
    await page.locator('#bt-value').fill('40');
    await page.locator('#bt-date').fill(date);
    await page.locator('#bt-modal .submit-btn').click();
    await expect(page.locator('#card-941 .bt-heat-mark')).toHaveCount(0);
    const read = () => page.evaluate(async () => ({
      queue: OfflineSync.loadQueue().map(op => [op.type, op.args]),
      background: (await PwaSyncStore.getOperations()).map(op => [op.type, op.args]).sort((a, b) => String(a[1][0]).localeCompare(String(b[1][0]))),
      readings: Breeding.list.map(s => s.btHistory[0])
    }));
    const expected = [
      ['recordBTValue', ['940', 40, date, true]],
      ['recordBTValue', ['941', 40, date]]
    ];
    await expect.poll(async () => (await read()).background.length).toBe(2);
    const before = await read();
    expect(before.queue).toEqual(expected);
    expect(before.background).toEqual(expected);
    expect(before.readings).toEqual([{ date, bt: 40, heatSign: true }, { date, bt: 40 }]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#card-940 .bt-heat-mark')).toHaveText('♥');
    await expect(page.locator('#card-941 .bt-heat-mark')).toHaveCount(0);
    expect(await read()).toEqual(before);
  } finally { await context.close(); }
});
