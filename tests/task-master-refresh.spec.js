const { test, expect } = require('@playwright/test');

const appUrl = 'http://127.0.0.1:8765/hanshoku-kanri-okayama/';
const namespace = 'hanshoku-kanri-okayama-v1';
const types = ['ポーシリスSTREPSUIS　1回目', 'ポーシリスSTREPSUIS　2回目', 'ARBP'];
const master = { farrowingTypes: [], breedingTypes: types, days: { [types[0]]: 79, [types[1]]: 93, [types[2]]: 93 } };
const day = delta => new Date(Date.now() + 9 * 3600000 + delta * 86400000).toISOString().slice(0, 10);
const completedDate = day(-2);
const queue = [
  { id: 'fixture-task-master-pending', type: 'recordPenTasks', args: ['1', [types[0]], completedDate], state: 'pending',
    createdAt: new Date().toISOString(), attempts: 0, nextAttemptAt: Date.now() + 600000 },
  { id: 'fixture-task-master-review', type: 'recordBTValue', args: ['900', 40, day(-1)], state: 'rejected',
    createdAt: new Date().toISOString(), attempts: 1, error: '記録を確認してください', errorKind: 'permanent', retryable: false }
];

async function expectSilentMasterRefresh(page) {
  await expect.poll(() => page.evaluate(() => PenTask.masterCheckedAt > 0 && !PenTask.masterRefreshing)).toBe(true);
  for (const id of ['pentask-master-status', 'pentask-modal-master-status']) {
    await expect(page.locator('#' + id)).toHaveText('');
    await expect(page.locator('#' + id)).toHaveJSProperty('hidden', true);
  }
}

function snapshot(config, done = true) {
  return {
    morningList: [{ sowNo: '900', penNo: '1', reason: '確認', status: '通常', btHistory: [] }],
    locationList: [{ sowNo: '900', penNo: '1', area: '繁殖舎', latestMoveDate: day(-100), latestMatingDate: day(-90), status: '通常' }],
    postMatingList: [], reheatCheckList: [], pregnancyCheckList: [], farrowingList: [], nursingList: [], accidentList: [], matingPlanList: [],
    penList: [{ penNo: '1', area: '繁殖舎' }],
    penTaskConfig: config,
    penTaskList: [{ penNo: '1', sows: ['900'], areaType: 'breeding', startDate: day(-90), startSource: 'mating', ageDays: 90,
      taskTypes: [types[0]], tasks: { [types[0]]: { date: done ? completedDate : '', state: done ? 'done' : 'overdue', dueDay: 77 } } }]
  };
}

async function setup(browser, initial, options = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const control = { master, fail: false, requests: [], initialRequests: 0 };
  await context.addInitScript(({ namespace, initial, queue }) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => localStorage.getItem('task-master-offline') !== '1' });
    if (localStorage.getItem('task-master-seeded')) return;
    localStorage.setItem(namespace + ':auth-token', 'fixture-token');
    localStorage.setItem(namespace + ':data-snapshot', JSON.stringify(initial));
    localStorage.setItem(namespace + ':offline-queue', JSON.stringify(queue));
    localStorage.setItem('task-master-seeded', '1');
  }, { namespace, initial, queue });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort('internetdisconnected');
    if (url.pathname !== '/mock-backend') return route.continue();
    const method = url.searchParams.get('method');
    if (!method) return route.abort('internetdisconnected');
    control.requests.push({ method, token: url.searchParams.get('token') });
    let result;
    if (method === 'ping') result = { reachable: true, authenticated: true, status: 'online', protocolVersion: 2 };
    else if (method === 'getPenTaskMaster') result = control.master;
    else if (method === 'executeQueuedOperation') result = { success: false, retryable: true, errorKind: 'network', error: '試験用の通信待ち' };
    else { control.initialRequests++; result = initial; }
    const envelope = method === 'getPenTaskMaster' && control.fail
      ? { requestId: url.searchParams.get('requestId'), ok: false, errorKind: 'network', retryable: true, error: '設定の取得に失敗しました' }
      : { requestId: url.searchParams.get('requestId'), ok: true, result };
    const json = url.searchParams.get('transport') === 'json';
    await route.fulfill({ contentType: json ? 'application/json' : 'application/javascript',
      body: json ? JSON.stringify(envelope) : 'PwaJsonp.handle(' + JSON.stringify(envelope) + ');' });
  });
  if (options.fail) control.fail = true;
  const page = await context.newPage();
  await page.goto(appUrl);
  await expect(page.locator('#card-900')).toBeVisible();
  return { context, page, control };
}

test('未送信と要確認が残っても作業マスターだけ自動取得し、79/93/93日と実施記録を再起動後も保持する', async ({ browser }) => {
  const empty = { farrowingTypes: [], breedingTypes: [], days: {} };
  const { context, page, control } = await setup(browser, snapshot(empty));
  try {
    await page.locator('[data-page="pentask"]').click();
    for (const type of types) await expect(page.locator('#pentask-list')).toContainText(type);
    await expect.poll(() => page.evaluate(() => PenTask.dueDays)).toEqual(master.days);
    expect(control.requests.some(r => r.method === 'getPenTaskMaster' && r.token === 'fixture-token')).toBe(true);
    expect(control.initialRequests).toBe(0);
    const read = () => page.evaluate(({ namespace, first }) => ({
      task: PenTask.findPen('1').tasks[first],
      master: JSON.parse(localStorage.getItem(namespace + ':data-snapshot')).penTaskConfig,
      queue: OfflineSync.loadQueue().map(op => ({ id: op.id, type: op.type, args: op.args }))
    }), { namespace, first: types[0] });
    const saved = await read();
    expect(saved.task).toMatchObject({ state: 'done', date: completedDate, dueDay: 79 });
    expect(saved.master).toEqual(master);
    expect(saved.queue).toEqual(queue.map(({ id, type, args }) => ({ id, type, args })));
    await page.evaluate(() => localStorage.setItem('task-master-offline', '1'));
    await page.reload();
    await page.locator('[data-page="pentask"]').click();
    for (const type of types) await expect(page.locator('#pentask-list')).toContainText(type);
    expect(await read()).toEqual(saved);
  } finally { await context.close(); }
});

test('交配舎のワクチン3列が幅360pxに収まり、7日前・当日・翌日と接種済みを区別する', async ({ browser }) => {
  const initial = snapshot(master);
  const boundaries = [
    [8, 'pending', '－'],
    ...[7, 6, 5, 4, 3, 2, 1].map(days => [days, 'soon', 'あと' + days + '日']),
    [0, 'today', '本日'], [-1, 'overdue', '1日超過']
  ];
  // Pen 1には1回目の接種記録がある。ほかのペンは種付日だけで各境界を再現する。
  const cases = [];
  for (const [dueDay, columns] of [[79, [3]], [93, [4, 5]]]) {
    for (const [remaining, state, text] of boundaries) {
      const penNo = String(initial.locationList.length + 1);
      initial.penList.push({ penNo, area: '繁殖舎' });
      initial.locationList.push({ ...initial.locationList[0], penNo, sowNo: String(900 + Number(penNo)),
        latestMatingDate: day(remaining - dueDay) });
      cases.push({ penNo, columns, state, text });
    }
  }
  const { context, page } = await setup(browser, initial);
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.locator('[data-page="pentask"]').click();
    await expectSilentMasterRefresh(page);
    const table = page.locator('#pentask-list .pentask-table-breeding');
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(cases.length + 1);
    await expect(rows.first().locator('td.pt-done')).toHaveText(completedDate.slice(5));
    for (const { penNo, columns, state, text } of cases) {
      const cells = rows.nth(Number(penNo) - 1).locator('td');
      await expect(cells.first()).toHaveText(penNo);
      for (const column of columns) {
        await expect(cells.nth(column)).toHaveClass(new RegExp('\\bpt-' + state + '\\b'));
        await expect(cells.nth(column)).toHaveText(text);
      }
    }
    await expect(table.locator('th').last()).toHaveText('ARBP');
    expect(await table.evaluate(el => el.getBoundingClientRect().right <= innerWidth &&
      [...el.querySelectorAll('td')].every(cell => cell.scrollWidth <= cell.clientWidth + 1))).toBe(true);
  } finally { await context.close(); }
});

const weaningTypes = ['離乳後サーコ', '離乳後丹毒生'];
const legacyPigletConfig = { ...master, farrowingTypes: ['去勢', '豚熱', ...weaningTypes],
  days: { ...master.days, 去勢: 7, 豚熱: 3, 離乳後サーコ: 21, 離乳後丹毒生: 21 } };
const pigletConfig = { ...master, farrowingTypes: ['去勢', '豚熱'], weaningTypes,
  days: { ...master.days, 去勢: 7, 豚熱: 3, 離乳後サーコ: 7, 離乳後丹毒生: 7 } };

test('従来の設定が残っていても、離乳前の分娩舎には去勢と豚熱の2項目だけを表示する', async ({ browser }) => {
  const initial = snapshot(legacyPigletConfig);
  for (const [i, age] of [0, 3, 7, 8, 21, 22].entries()) {
    const penNo = String(1001 + i);
    initial.penList.push({ penNo, area: '分娩舎' });
    initial.locationList.push({ penNo, area: '分娩舎', sowNo: String(901 + age), latestFarrowingDate: day(-age) });
  }
  const { context, page, control } = await setup(browser, initial);
  control.master = legacyPigletConfig;
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.locator('[data-page="pentask"]').click();
    await expectSilentMasterRefresh(page);
    const headers = page.locator('#pentask-list .loc-group-header');
    await expect(headers.first()).toHaveText('分娩舎ペン 6件（最新分娩日からの日齢、子豚作業）');
    await expect(headers.last()).toContainText('種付日からの日数、母豚ワクチン');
    const table = page.locator('#pentask-list .pentask-table-farrowing');
    await expect(table.locator('th')).toHaveCount(5);
    await expect(table).not.toContainText(/サーコ|丹毒/);
    await expect(page.locator('.pentask-table-weaning tbody tr')).toHaveCount(0);
    const rows = table.locator('tbody tr');
    await expect(rows.nth(0).locator('.pt-soon')).toHaveText(['あと7日', 'あと3日']);
    await expect(rows.nth(1).locator('.pt-soon')).toHaveText('あと4日');
    await expect(rows.nth(1).locator('.pt-today')).toHaveText('×');
    await expect(rows.nth(2).locator('.pt-today')).toHaveText('×');
    await expect(rows.nth(2).locator('.pt-overdue')).toHaveText('×');
    await expect(rows.nth(3).locator('.pt-overdue')).toHaveText(['×', '×']);
    await expect(rows.nth(5).locator('.pt-overdue.pt-cross')).toHaveText(['×', '×']);
    await rows.nth(4).click();
    await expect(page.locator('#pentask-modal-master-status')).toBeHidden();
    await expect(page.locator('#pentask-checks input')).toHaveCount(2);
    await expect(page.locator('#pentask-checks .pt-deadline.pt-cross')).toHaveText(['×', '×']);
  } finally { await context.close(); }
});

test('離乳日でまとめた頭数と7日後の×が母豚移動後も残り、圏外で接種・再起動・取消ができる', async ({ browser }) => {
  const initial = snapshot(legacyPigletConfig);
  const today = '2026-12-24', key = '離乳:2026-12-17';
  // 母豚2頭が別々の繁殖ペンに移動済み。同じ日の離乳はひとまとめにし、導入前日の離乳は含めない。
  for (const [sowNo, penNo, date, weaned] of [
    ['77', '18', '2026-12-17', 6], ['72', '19', '2026-12-17', 9],
    ['83', '21', '2026-12-18', 10], ['84', '22', '2026-12-16', 12]
  ]) {
    initial.locationList.push({ sowNo, penNo, area: '繁殖舎', latestMoveDate: date,
      latestMatingDate: '2026-12-23', latestFarrowingDate: '2026-11-23', status: '通常' });
    initial.nursingList.push({ sowNo, penNo, area: '繁殖舎', farrowDate: '2026-11-23',
      weaning: { date, weaned, deaths: 0 }, currentCount: weaned, events: [] });
  }
  // 母豚がすでに一覧外の群はサーバーの記録を使う。元ペン・哺乳一覧には依存しない。
  initial.penTaskList.push({ penNo: '離乳:2026-12-19', areaType: 'weaning', startDate: '2026-12-19', startSource: 'weaning',
    sows: ['55'], counts: { 55: 5 }, headCount: 5, ageDays: 5, taskTypes: weaningTypes,
    tasks: { 離乳後サーコ: { state: 'done', date: '2026-12-23', dueDay: 7 }, 離乳後丹毒生: { state: 'pending', date: '', dueDay: 7 } } });
  const { context, page, control } = await setup(browser, initial);
  control.master = pigletConfig;
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    const tab = page.locator('[data-page="pentask"]');
    const openTasks = async () => {
      await page.evaluate(date => { App.today = () => date; }, today);
      await tab.click();
    };
    await openTasks();
    await expectSilentMasterRefresh(page);
    const table = page.locator('#pentask-list .pentask-table-weaning');
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(3);
    const before = rows.filter({ hasText: '10頭' });
    const due = rows.filter({ hasText: '15頭' });
    const previous = rows.filter({ has: page.getByRole('cell', { name: '5頭', exact: true }) });
    await expect(before.locator('.pt-pending')).toHaveText(['－', '－']);
    await expect(table.locator('.pt-soon')).toHaveCount(0);
    await expect(due.locator('td')).toHaveText(['12/17', '15頭', '12/24', '×', '×']);
    await expect(due.locator('.pt-today.pt-cross')).toHaveCount(2);
    await expect(previous.locator('.pt-done')).toHaveCount(1);
    await expect(previous.locator('.pt-pending')).toHaveText('－');
    expect(await table.evaluate(el => el.getBoundingClientRect().right <= innerWidth &&
      [...el.querySelectorAll('td')].every(cell => cell.scrollWidth <= cell.clientWidth + 1))).toBe(true);

    await page.evaluate(() => localStorage.setItem('task-master-offline', '1'));
    await due.click();
    const modal = page.locator('#pentask-modal');
    for (const text of ['2026-12-17', '15頭', '72', '77']) await expect(modal.locator('#pentask-pen-label')).toContainText(text);
    const vaccine = name => modal.locator('input[value="' + name + '"]');
    await vaccine(weaningTypes[0]).check();
    await modal.locator('#pentask-date').fill(today);
    await modal.locator('.submit-btn').click();
    await expect(modal).toBeHidden();
    const pending = () => page.evaluate(key => OfflineSync.loadQueue().filter(op => op.args[0] === key)
      .map(op => [op.type, op.args]), key);
    const recorded = ['recordPenTasks', [key, [weaningTypes[0]], today]];
    await expect.poll(pending).toEqual([recorded]);
    await page.reload();
    await openTasks();
    await expect(rows).toHaveCount(3);
    await expect(due.locator('.pt-done')).toHaveCount(1);
    await expect(due.locator('.pt-today.pt-cross')).toHaveText('×');
    await due.click();
    await expect(vaccine(weaningTypes[0])).toBeDisabled();
    await expect(vaccine(weaningTypes[1])).toBeEnabled();
    page.once('dialog', dialog => dialog.accept());
    await modal.locator('.pt-undo').click();
    await expect.poll(pending).toEqual([recorded, ['deletePenTask', [key, weaningTypes[0], today]]]);
    await expect(due.locator('.pt-today.pt-cross')).toHaveCount(2);
    await expect(previous.locator('.pt-done')).toHaveCount(1);
    await modal.locator('.modal-close').click();
    await page.evaluate(() => {
      App.today = () => '2026-12-25';
      window.dispatchEvent(new Event('focus'));
    });
    await expect(due.locator('.pt-overdue.pt-cross')).toHaveCount(2);
    await expect(before.locator('.pt-today.pt-cross')).toHaveCount(2);
    expect(control.initialRequests).toBe(0);
  } finally { await context.close(); }
});

test('圏外で日付が変わっても画面復帰時にARBPの残日数を更新し、チェックと入力日を保持する', async ({ browser }) => {
  const { context, page, control } = await setup(browser, snapshot(master));
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => localStorage.setItem('task-master-offline', '1'));
    await page.locator('[data-page="pentask"]').click();
    const row = page.locator('#pentask-list tbody tr');
    const arbp = row.locator('td').last();
    await expect(arbp).toHaveText('あと3日');
    await row.click();
    const label = page.locator('#pentask-checks label').filter({ hasText: 'ARBP' });
    await expect(label).toContainText('あと3日');
    const check = label.locator('input');
    await check.check();
    const entered = day(-1);
    await page.locator('#pentask-date').fill(entered);
    for (const [offset, text] of [[2, 'あと1日'], [3, '本日'], [4, '1日超過']]) {
      await page.evaluate(today => {
        App.today = () => today;
        window.dispatchEvent(new Event('focus'));
      }, day(offset));
      await expect(arbp).toHaveText(text);
      await expect(label).toContainText(text);
      await expect(check).toBeChecked();
      await expect(page.locator('#pentask-date')).toHaveValue(entered);
    }
    expect(control.requests.filter(r => r.method === 'getPenTaskMaster')).toHaveLength(0);
  } finally { await context.close(); }
});

test('作業モーダルで選択中の項目と実施日を保ったまま新しいマスター項目を反映する', async ({ browser }) => {
  const initialMaster = { farrowingTypes: [], breedingTypes: [types[0]], days: { [types[0]]: 79 } };
  const { context, page, control } = await setup(browser, snapshot(initialMaster, false));
  control.master = initialMaster;
  try {
    await page.locator('[data-page="pentask"]').click();
    await expect.poll(() => control.requests.filter(r => r.method === 'getPenTaskMaster').length).toBeGreaterThan(0);
    await page.locator('#pentask-list tbody tr').click();
    await expect(page.locator('#pentask-modal')).toBeVisible();
    const check = page.locator('input[name="pentask-type"]').filter({ visible: true });
    await check.check();
    await page.locator('#pentask-date').fill(day(-1));
    control.master = master;
    await page.evaluate(() => PenTask.refreshMaster(true));
    await expect(page.locator('#pentask-checks input[name="pentask-type"]')).toHaveCount(3);
    await expect(page.locator('#pentask-checks input[name="pentask-type"]').first()).toBeChecked();
    await expect(page.locator('#pentask-date')).toHaveValue(day(-1));
    await expect(page.locator('#pentask-modal')).toBeVisible();
  } finally { await context.close(); }
});

test('マスター取得失敗でも保存済み設定と作業を残し、未設定と誤表示しない', async ({ browser }) => {
  const { context, page } = await setup(browser, snapshot(master), { fail: true });
  try {
    await page.locator('[data-page="pentask"]').click();
    await expect(page.locator('#pentask-master-status')).toHaveText('最新設定を確認できませんでした。保存済みの設定を表示しています');
    await expect(page.locator('#pentask-master-status')).toBeVisible();
    await expect(page.locator('#pentask-master-status')).not.toContainText('未設定');
    for (const type of types) await expect(page.locator('#pentask-list')).toContainText(type);
    expect(await page.evaluate(() => PenTask.dueDays)).toEqual(master.days);
    expect(await page.evaluate(first => PenTask.findPen('1').tasks[first].date, types[0])).toBe(completedDate);
  } finally { await context.close(); }
});

test('取得失敗から30秒以内の通信復帰と画面復帰でもマスターをすぐ再取得する', async ({ browser }) => {
  const empty = { farrowingTypes: [], breedingTypes: [], days: {} };
  const { context, page, control } = await setup(browser, snapshot(empty), { fail: true });
  try {
    await page.locator('[data-page="pentask"]').click();
    await expect(page.locator('#pentask-master-status')).toHaveText('最新設定を確認できませんでした。保存済みの設定を表示しています');
    const failedRequests = control.requests.filter(r => r.method === 'getPenTaskMaster').length;
    control.fail = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => control.requests.filter(r => r.method === 'getPenTaskMaster').length).toBeGreaterThan(failedRequests);
    await expectSilentMasterRefresh(page);
    await expect.poll(() => page.evaluate(() => PenTask.dueDays)).toEqual(master.days);

    // Editing the Sheet and returning immediately must bypass the 30-second read throttle.
    const beforeFocus = control.requests.filter(r => r.method === 'getPenTaskMaster').length;
    const revised = { ...master, days: { ...master.days, [types[2]]: 95 } };
    control.master = revised;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => control.requests.filter(r => r.method === 'getPenTaskMaster').length).toBeGreaterThan(beforeFocus);
    await expect.poll(() => page.evaluate(() => PenTask.dueDays)).toEqual(revised.days);
    expect(control.initialRequests).toBe(0);
  } finally { await context.close(); }
});
