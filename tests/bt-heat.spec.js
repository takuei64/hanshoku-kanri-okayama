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

test('390pxの履歴修正で発情兆候を取り消し、同日同値の別BTを残したまま再起動できる', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const card = { info: { sowNo: '940' }, currentPen: '1', timeline: [
    { event: '繁殖管理', date, _bt: 40, _penNo: '', _status: '', heatSign: true, detail: 'BT 40 ♥' },
    { event: '繁殖管理', date, _bt: 40, _penNo: '', _status: '', detail: 'BT 40' }
  ] };
  const seeded = JSON.parse(JSON.stringify(snapshot));
  seeded.morningList[0].btHistory = [{ date, bt: 40, heatSign: true }, { date, bt: 40 }];
  seeded.sowCards = { '940': card };
  try {
    await context.addInitScript(({ namespace, seeded }) => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      if (localStorage.getItem(namespace + ':heat-edit-fixture')) return;
      localStorage.setItem(namespace + ':auth-token', 'fixture-token');
      localStorage.setItem(namespace + ':data-snapshot', JSON.stringify(seeded));
      localStorage.setItem(namespace + ':heat-edit-fixture', '1');
    }, { namespace, seeded });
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
    const openCard = async () => {
      await page.locator('[data-page="location"]').click();
      await page.locator('#location-search').fill('940');
      await page.locator('#location-list .list-item').click();
      await page.getByRole('button', { name: '個体情報', exact: true }).click();
    };
    await openCard();
    await page.locator('.tl-item').filter({ has: page.locator('.bt-heat-mark') }).click();
    const toggle = page.locator('#history-edit-heat');
    await expect(toggle).toHaveText('発情兆候');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const layout = await page.locator('#history-edit-fields').evaluate(el => {
      const input = el.querySelector('#history-edit-bt').getBoundingClientRect();
      const button = el.querySelector('#history-edit-heat').getBoundingClientRect();
      return { inputRight: input.right, buttonLeft: button.left, topGap: Math.abs(input.top - button.top), buttonRight: button.right, viewport: innerWidth };
    });
    expect(layout.buttonLeft).toBeGreaterThan(layout.inputRight);
    expect(layout.topGap).toBeLessThan(2);
    expect(layout.buttonRight).toBeLessThanOrEqual(layout.viewport);
    await toggle.click();
    await page.locator('#history-edit-bt').fill('41');
    await page.locator('#history-edit-date').fill('2026-12-10');
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '修正を保存', exact: true }).click();
    await expect(page.locator('#history-edit-modal')).not.toBeVisible();
    await expect(page.locator('#card-result .bt-heat-mark')).toHaveCount(0);
    await expect(page.locator('.tl-item').filter({ hasText: 'BT 40' })).toHaveCount(1);
    await expect(page.locator('.tl-item').filter({ hasText: 'BT 41' })).toHaveCount(1);
    const read = () => page.evaluate(async () => ({ queue: OfflineSync.loadQueue().map(op => [op.type, op.args]),
      background: (await PwaSyncStore.getOperations()).map(op => [op.type, op.args]) }));
    await expect.poll(async () => (await read()).background.length).toBe(1);
    const saved = await read();
    expect(saved.queue).toEqual([['updateBTRecord', ['940', date, 40, '2026-12-10', 41,
      { oldHeatSign: true, oldPenNo: '', oldStatus: '', heatSign: false }]]]);
    expect(saved.background).toEqual(saved.queue);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openCard();
    await expect(page.locator('#card-result .bt-heat-mark')).toHaveCount(0);
    await expect(page.locator('.tl-item').filter({ hasText: 'BT 40' })).toHaveCount(1);
    await expect(page.locator('.tl-item').filter({ hasText: 'BT 41' })).toHaveCount(1);
    expect(await read()).toEqual(saved);
  } finally { await context.close(); }
});
