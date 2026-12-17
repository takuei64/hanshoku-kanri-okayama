const { test, expect, chromium } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const appUrl = 'http://127.0.0.1:8765/hanshoku-kanri-okayama/';
const namespace = 'hanshoku-kanri-okayama-v1';
const recordDate = '2026-12-11';
const snapshot = {
  morningList: ['900', '903'].map((sowNo, i) => ({
    sowNo, penNo: String(i + 1), reason: '育成', status: '', btHistory: []
  })),
  locationList: [
    { sowNo: '900', penNo: '1', area: '繁殖舎', latestMoveDate: '2026-12-01', status: '', info: '育成' },
    { sowNo: '903', penNo: '2', area: '繁殖舎', latestMoveDate: '2026-12-01', status: '', info: '育成' },
    { sowNo: '901', penNo: '1001', area: '分娩舎', latestMoveDate: '2026-12-01', status: '', info: '分娩予定' },
    { sowNo: '902', penNo: '1002', area: '分娩舎', latestMoveDate: '2026-12-01', status: '', info: '哺乳中' }
  ],
  farrowingList: [
    { sowNo: '901', penNo: '1001', matingDate: '2026-08-24', daysSinceMate: 109, dueDate: '2026-12-16',
      semenMaker: '全農デュロック', semenMakerColor: 'blue' },
    { sowNo: '904', penNo: '1003', matingDate: '2026-08-24', daysSinceMate: 109, dueDate: '2026-12-16',
      semenMaker: 'ハイポーデュロック', semenMakerColor: 'orange', semenMakers: [
        { name: 'ハイポーデュロック', color: 'orange' }, { name: '全農デュロック', color: 'blue' }
      ] }
  ],
  nursingList: [{ sowNo: '902', penNo: '1002', area: '分娩舎', farrowDate: '2026-12-01', ageDays: 10,
    totalBorn: 13, stillBorn: 1, liveBorn: 12, groupCount: null, sizeClass: '', groupDate: '', groupMemo: '',
    fosterIn: 0, fosterOut: 0, deaths: 0, currentCount: 12, events: [], weaning: null }],
  semenMakers: [
    { name: '全農デュロック', color: 'blue', active: true },
    { name: 'ハイポーデュロック', color: 'orange', active: true }
  ],
  postMatingList: [], accidentList: [], reheatCheckList: [], pregnancyCheckList: [], penTaskList: [], matingPlanList: [],
  penList: [
    ...['1', '2', '12', '58'].map(penNo => ({ penNo, area: '繁殖舎' })),
    ...['1001', '1002', '1003', '1011'].map(penNo => ({ penNo, area: '分娩舎' }))
  ],
  penTaskConfig: { breedingTypes: ['ワクチン'], farrowingTypes: ['鉄剤'], days: { 'ワクチン': 21, '鉄剤': 3 } },
  sowCards: { '903': { info: { sowNo: '903', earTag: '' }, currentPen: '2', timeline: [] } }
};

async function openOffline(browser, serviceWorkers = 'allow', initialData = snapshot) {
  const context = await browser.newContext({ serviceWorkers });
  await context.addInitScript(({ namespace, snapshot }) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    if (localStorage.getItem(namespace + ':kibi-fixture-seeded')) return;
    localStorage.setItem(namespace + ':auth-token', 'fixture-token');
    localStorage.setItem(namespace + ':data-snapshot', JSON.stringify(snapshot));
    localStorage.setItem(namespace + ':kibi-fixture-seeded', '1');
  }, { namespace, snapshot: initialData });
  // The test server rewrites the backend URL, and this additional boundary blocks
  // every non-local request even if an asset accidentally contains a live URL.
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname === '/mock-backend') {
      return route.abort('internetdisconnected');
    }
    return route.continue();
  });
  const page = await context.newPage();
  await page.goto(appUrl);
  await expect(page.locator('#card-900')).toBeVisible();
  if (serviceWorkers === 'allow') {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  }
  await context.setOffline(true);
  return { context, page };
}

async function durableState(page) {
  return page.evaluate(async () => ({
    queue: OfflineSync.loadQueue(),
    backgroundQueue: await PwaSyncStore.getOperations(),
    nursing: Nursing.list,
    locations: SowLocation.list,
    accidents: Farrowing.accidentList
  }));
}

async function expectDurableCount(page, count) {
  await expect.poll(async () => (await durableState(page)).queue.length).toBe(count);
  await expect.poll(async () => (await durableState(page)).backgroundQueue.length).toBe(count);
  await expect(page.locator('#sync-status')).toHaveText('通信待ち ' + count);
}

function nursingCard(page, sowNo) {
  // Both cards can show the other sow's number in a transfer memo.
  return page.locator('#nursing-list .nursing-card').filter({ has: page.locator('.sow-no', { hasText: 'No.' + sowNo }) });
}

async function showNursing(page) {
  await page.locator('[data-page="farrowing"]').click();
  await page.locator('#farrow-subtab-nursing').click();
  await expect(nursingCard(page, '902')).toBeVisible();
}

test('連携元で管理する母豚情報は編集先を案内し、再起動後も新しい保存待ちを作らず既存記録を保つ', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.locator('#card-900 .btn-bt').click();
    await page.locator('#bt-value').fill('40');
    await page.locator('#bt-date').fill(recordDate);
    await page.locator('#bt-modal .submit-btn').click();
    await expectDurableCount(page, 1);
    const before = (await durableState(page)).queue;
    await page.evaluate(() => App.applyData(Object.assign(App.snapshotData(), { sowMasterReadOnly: true }), true, true));
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('[data-page="location"]').click();
      await expect(page.locator('.btn-register-sm')).toHaveText('母豚情報の編集先');
      await page.locator('.btn-register-sm').click();
      await expect(page.locator('#sow-master-modal')).toBeHidden();
      await expect(page.locator('#toast')).toHaveText('母豚情報は連携元のスプレッドシートで編集してください');
      await page.evaluate(() => App.navigateTo('sowcard', { sowNo: '903' }));
      await page.locator('#card-result').getByRole('button', { name: '生年月日編集', exact: true }).click();
      await expect(page.locator('#sow-master-modal')).toBeHidden();
      await expectDurableCount(page, 1);
      expect((await durableState(page)).queue.map(op => [op.id, op.type, op.args])).toEqual(before.map(op => [op.id, op.type, op.args]));
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem(App.snapshotKey)).sowMasterReadOnly)).toBe(true);
    }
  } finally { await context.close(); }
});

test('スマホ幅でも繁殖カードの番号が大きく、発情兆候と当日枠を含めBT履歴が5列に収まる', async ({ browser }) => {
  const data = structuredClone(snapshot);
  const btHistory = Array.from({ length: 10 }, (_, i) => ({
    date: '2026-12-' + String(11 - i).padStart(2, '0'), bt: i === 2 ? 38.5 : 29 + i, heatSign: i % 2 === 0
  }));
  data.morningList[0].btHistory = btHistory.slice(0, 7);
  data.reheatCheckList.push({ sowNo: '4169', penNo: '1011', mateDate: '2026-11-21', days: 20, btHistory });
  const { context, page } = await openOffline(browser, 'allow', data);
  try {
    await page.evaluate(() => {
      App.today = () => '2026-12-11';
      Breeding.render();
    });
    for (const width of [320, 360, 384, 393, 412]) {
      await page.setViewportSize({ width, height: 840 });
      for (const [name, n] of [['#card-900', 7], ['#reheat-4169', 10]]) {
        const card = page.locator(name);
        await expect(card.locator('.bt-today .bt-heat-mark')).toHaveText('♥');
        await expect(card.locator('.bt-reading').nth(2)).toContainText('38.5');
        const layout = await card.evaluate(el => {
          const header = el.querySelector('.card-header');
          const sow = header.querySelector('.sow-no'), pen = header.querySelector('.pen-no');
          const chips = [...el.querySelectorAll('.bt-chip')];
          const tops = chips.map(node => Math.round(node.getBoundingClientRect().top));
          return {
            sowSize: parseFloat(getComputedStyle(sow).fontSize), penSize: parseFloat(getComputedStyle(pen).fontSize),
            headerAligned: Math.abs(sow.getBoundingClientRect().top - pen.getBoundingClientRect().top) < 6,
            historyHeight: el.querySelector('.bt-history').offsetHeight,
            dateSize: parseFloat(getComputedStyle(chips[0].querySelector('.bt-day')).fontSize),
            valueSize: parseFloat(getComputedStyle(chips[0].querySelector('.bt-reading')).fontSize),
            rows: [...new Set(tops)].map(top => tops.filter(y => y === top).length),
            fits: header.scrollWidth <= header.clientWidth && chips.every(chip =>
              chip.scrollWidth <= chip.clientWidth + 1 && chip.getBoundingClientRect().right <= innerWidth &&
              chip.offsetWidth >= 48 && chip.offsetHeight >= 38 && chip.offsetHeight <= 40)
          };
        });
        expect(layout.sowSize).toBeGreaterThanOrEqual(23);
        expect(layout.penSize).toBeGreaterThanOrEqual(21);
        expect(layout.headerAligned).toBe(true);
        expect(layout.dateSize).toBeGreaterThanOrEqual(12);
        expect(layout.valueSize).toBeGreaterThanOrEqual(width < 350 ? 15 : 16);
        expect(layout.historyHeight).toBeLessThanOrEqual(80);
        expect(layout.rows).toEqual(n === 7 ? [5, 2] : [5, 5]);
        expect(layout.fits).toBe(true);
      }
      if (width === 360) {
        let message = '';
        page.once('dialog', async dialog => { message = dialog.message(); await dialog.dismiss(); });
        await page.locator('#card-900 .bt-chip').nth(4).click();
        expect(message).toBe('BT値 33（2026-12-07）を削除しますか？');
        await expect(page.locator('#card-900 .bt-chip')).toHaveCount(7);
      }
    }
  } finally { await context.close(); }
});

test('BT値はスマホの改行通知とフォーム送信でも発情兆候を含めて一度だけ記録する', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    const input = page.locator('#bt-value');
    for (const [i, trigger] of ['insertLineBreak', 'submit'].entries()) {
      await page.locator('#card-900 .btn-bt').click();
      await page.locator('#bt-date').fill(recordDate);
      await input.fill(String(30 + i));
      await page.locator('#bt-heat-sign').click();
      await input.focus();
      if (trigger === 'submit') {
        await input.evaluate(el => el.form.requestSubmit());
      } else {
        await input.evaluate(el => {
          el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertLineBreak', cancelable: true }));
          el.form.requestSubmit();
        });
      }
      await expect(page.locator('#bt-modal')).toBeHidden();
      await expectDurableCount(page, i + 1);
    }
    const saved = await durableState(page);
    expect(saved.queue.map(op => op.args)).toEqual([['900', 30, recordDate, true], ['900', 31, recordDate, true]]);
  } finally { await context.close(); }
});

test('BT値のキーボード送信は無効値や変換中に反応せず、連打でも発情兆候と一緒に1件だけ保存する', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.setViewportSize({ width: 360, height: 840 });
    const modal = page.locator('#bt-modal');
    const input = modal.locator('#bt-value');
    const date = modal.locator('#bt-date');
    await page.locator('#card-900 .btn-bt').click();
    await expect(input).toHaveAttribute('enterkeyhint', 'send');
    await expect(input).toHaveAttribute('inputmode', 'numeric');
    await date.fill(recordDate);
    await input.fill('0');
    await input.press('Enter');
    await expect(modal).toBeVisible();
    await date.fill('');
    await input.fill('31');
    await input.press('Enter');
    await expect(modal).toBeVisible();
    await date.fill(recordDate);
    await modal.locator('#bt-heat-sign').click();
    await input.focus();
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
    await expect(modal).toBeVisible();
    expect((await durableState(page)).queue).toEqual([]);

    // 端末の保存完了までを制御し、送信の連打が処理中に重なるケースを再現する。
    await page.evaluate(() => {
      const enqueue = OfflineSync.enqueueDurably.bind(OfflineSync);
      const gate = new Promise(resolve => { window.releaseBtSave = resolve; });
      window.btSaveCalls = 0;
      OfflineSync.enqueueDurably = async (...args) => {
        window.btSaveCalls++;
        await gate;
        return enqueue(...args);
      };
    });
    await input.press('Enter');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => window.btSaveCalls)).toBe(1);
    await page.evaluate(() => window.releaseBtSave());
    await expect(modal).toBeHidden();
    await expectDurableCount(page, 1);
    await expect(page.locator('#card-900 .bt-heat-mark')).toHaveText('♥');

    await page.locator('#card-903 .btn-bt').click();
    await expect(modal.locator('#bt-heat-sign')).toHaveAttribute('aria-pressed', 'false');
    await date.fill(recordDate);
    await input.fill('28');
    await modal.locator('.submit-btn').click();
    await expect(modal).toBeHidden();
    await expectDurableCount(page, 2);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectDurableCount(page, 2);
    const saved = await durableState(page);
    const expected = [
      ['recordBTValue', ['900', 31, recordDate, true]],
      ['recordBTValue', ['903', 28, recordDate]]
    ];
    expect(saved.queue.map(op => [op.type, op.args])).toEqual(expected);
    expect(saved.backgroundQueue.sort((a, b) => a.args[0].localeCompare(b.args[0])).map(op => [op.type, op.args])).toEqual(expected);
    await expect(page.locator('#card-900 .bt-chip')).toHaveCount(1);
    await expect(page.locator('#card-900 .bt-heat-mark')).toHaveText('♥');
    await expect(page.locator('#card-903 .bt-heat-mark')).toHaveCount(0);
  } finally { await context.close(); }
});

test('妊娠鑑定で番号を少し拡大しても、スマホで種付日・合格・流産・空胎が収まる', async ({ browser }) => {
  const data = structuredClone(snapshot);
  data.pregnancyCheckList = [{ sowNo: '4169', penNo: '1011', mateDate: '2026-11-10', days: 35 }];
  const { context, page } = await openOffline(browser, 'allow', data);
  try {
    await page.locator('[data-page="pregcheck"]').click();
    const row = page.locator('#preg-4169');
    await expect(row.locator('.preg-sow')).toHaveText('No.4169');
    await expect(row.locator('.preg-pen')).toHaveText('Pen 1011');
    await expect(row.locator('.btn-move-sm')).toHaveText(['合格', '流産', '空胎']);
    await expect(row).toContainText('種付35日目（2026-11-10）');
    for (const width of [320, 360, 393, 412]) {
      await page.setViewportSize({ width, height: 800 });
      const layout = await row.evaluate(el => {
        const sow = el.querySelector('.preg-sow'), pen = el.querySelector('.preg-pen');
        const buttons = [...el.querySelectorAll('button')];
        return {
          sizes: [sow, pen].map(node => parseFloat(getComputedStyle(node).fontSize)),
          sameLine: Math.abs(sow.getBoundingClientRect().top - pen.getBoundingClientRect().top) < 5,
          fits: el.scrollWidth <= el.clientWidth && buttons.every(node => node.getBoundingClientRect().right <= innerWidth),
          onRow: buttons[0].getBoundingClientRect().top <= pen.getBoundingClientRect().bottom
        };
      });
      expect(layout.sizes).toEqual([17, 15]);
      expect(layout.sameLine).toBe(true);
      expect(layout.fits).toBe(true);
      expect(layout.onRow).toBe(true);
    }
  } finally { await context.close(); }
});

test('火曜に月曜採取の自動選択と前週金曜の手動選択を使い分け、圏外からの復帰後も正しい日齢を送る', async ({ browser }) => {
  const { context, page } = await openOffline(browser, 'block');
  try {
    await page.setViewportSize({ width: 360, height: 820 });
    for (const no of ['900', '903']) {
      await page.locator('#card-' + no + ' .btn-mate').click();
      await page.locator('#status-date').fill('2026-12-15');
      const chips = page.locator('#status-semen-chips');
      const summary = chips.locator('.semen-summary');
      await expect(summary).toContainText('自動選択');
      await expect(summary).toContainText('2026-12-14（1日齢）');
      await expect(chips.locator('.selected')).toContainText('1日前（月）');
      if (no === '903') {
        await chips.getByRole('button', { name: /4日前（金）/ }).click();
        await expect(summary).toContainText('手動選択');
        await expect(summary).toContainText('2026-12-11（4日齢）');
        await expect(chips.locator('.selected')).toContainText('4日前（金）');
      }
      await page.locator('#status-modal .submit-btn').click();
      await expect(page.locator('#status-modal')).toBeHidden();
    }
    await expectDurableCount(page, 2);
    const delivered = [];
    await context.route('**/mock-backend**', route => fulfillMock(route, delivered));
    await context.setOffline(false);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      window.dispatchEvent(new Event('online'));
    });
    await expect(page.locator('#sync-status')).toHaveText('同期済');
    expect(delivered.map(op => [op.args, op.semenCollectionDate, op.semenAgeDays])).toEqual([
      [['900', '2026-12-15'], '2026-12-14', 1],
      [['903', '2026-12-15'], '2026-12-11', 4]
    ]);
  } finally { await context.close(); }
});

test('両方の種付入口で直近の火曜・土曜入荷分の採精日を自動選択し、手動変更なしで圏外保存できる', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    const week = [
      ['2026-12-05', '2026-12-04', 1], // 土曜入荷
      ['2026-12-06', '2026-12-04', 2],
      ['2026-12-07', '2026-12-04', 3],
      ['2026-12-08', '2026-12-07', 1], // 火曜入荷
      ['2026-12-09', '2026-12-07', 2],
      ['2026-12-10', '2026-12-07', 3],
      ['2026-12-11', '2026-12-07', 4]
    ];
    for (const form of ['status', 'mating']) {
      if (form === 'status') await page.locator('#card-900 .btn-mate').click();
      else {
        await page.evaluate(() => App.navigateTo('sowcard', { sowNo: '903' }));
        await page.locator('#card-result').getByRole('button', { name: '種付登録', exact: true }).click();
      }
      const date = page.locator('#' + form + '-date');
      const chips = page.locator('#' + form + '-semen-chips');
      const selected = chips.locator('.semen-chip.selected');
      await expect(selected).toHaveCount(1);
      await expect(chips.locator('.semen-summary')).toContainText('自動選択');
      for (const [mating, collected, age] of form === 'status' ? week : [...week].reverse()) {
        await date.fill(mating);
        await expect(selected).toHaveAttribute('data-age', String(age));
        await expect(chips.locator('.semen-summary')).toContainText(collected);
      }
      await page.locator('#' + form + '-modal .submit-btn').click();
      await expect(page.locator('#' + form + '-modal')).toBeHidden();
      await expectDurableCount(page, form === 'status' ? 1 : 2);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectDurableCount(page, 2);
    const saved = await durableState(page);
    const expected = [
      ['recordMating', ['900', '2026-12-11'], '2026-12-07', 4, '全農デュロック'],
      ['recordMating', ['903', '2026-12-05'], '2026-12-04', 1, '全農デュロック']
    ];
    const fields = op => [op.type, op.args, op.semenCollectionDate, op.semenAgeDays, op.semenMaker];
    expect(saved.queue.map(fields)).toEqual(expected);
    expect(saved.backgroundQueue.sort((a, b) => a.args[0].localeCompare(b.args[0])).map(fields)).toEqual(expected);
  } finally { await context.close(); }
});

test('両方の種付入口で全農が初期選択され、選んだメーカーを圏外でも二重保存して再起動後に保つ', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.locator('#card-900 .btn-mate').click();
    await expect(page.locator('#status-maker-chips .maker-chip.selected')).toHaveText('全農デュロック');
    await expect(page.locator('#status-maker-chips .maker-chip')).toHaveText(['全農デュロック', 'ハイポーデュロック']);
    await page.locator('#status-date').fill(recordDate);
    expect(await page.locator('#status-semen-chips .semen-chip').evaluateAll(buttons => buttons.map(button => button.dataset.age))).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    await page.locator('#status-semen-chips button[data-age="8"]').click();
    await expect(page.locator('#status-semen-chips .semen-chip.selected')).toHaveAttribute('data-age', '8');
    await expect(page.locator('#status-semen-chips .semen-summary')).not.toContainText('自動選択');
    await page.locator('#status-modal .submit-btn').click();
    await expect(page.locator('#status-modal')).toBeHidden();
    await expectDurableCount(page, 1);

    await page.evaluate(() => App.navigateTo('sowcard', { sowNo: '903' }));
    await page.locator('#card-result').getByRole('button', { name: '種付登録', exact: true }).click();
    await expect(page.locator('#mating-maker-chips .maker-chip.selected')).toHaveText('全農デュロック');
    await expect(page.locator('#mating-maker-chips .maker-chip')).toHaveText(['全農デュロック', 'ハイポーデュロック']);
    await page.locator('#mating-maker-chips').getByRole('button', { name: 'ハイポーデュロック', exact: true }).click();
    await page.locator('#mating-date').fill(recordDate);
    expect(await page.locator('#mating-semen-chips .semen-chip').evaluateAll(buttons => buttons.map(button => button.dataset.age))).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    await page.locator('#mating-semen-chips button[data-age="0"]').click();
    await expect(page.locator('#mating-semen-chips .semen-chip.selected')).toHaveAttribute('data-age', '0');
    await expect(page.locator('#mating-semen-chips .semen-summary')).not.toContainText('自動選択');
    await page.locator('#mating-modal .submit-btn').click();
    await expect(page.locator('#mating-modal')).toBeHidden();
    await expectDurableCount(page, 2);

    const before = await durableState(page);
    expect(before.queue.map(op => ({ type: op.type, args: op.args, maker: op.semenMaker }))).toEqual([
      { type: 'recordMating', args: ['900', recordDate], maker: '全農デュロック' },
      { type: 'recordMating', args: ['903', recordDate], maker: 'ハイポーデュロック' }
    ]);
    expect(before.queue.map(op => [op.semenCollectionDate, op.semenAgeDays])).toEqual([['2026-12-03', 8], [recordDate, 0]]);
    expect(before.backgroundQueue.sort((a, b) => a.args[0].localeCompare(b.args[0])).map(op => [op.semenCollectionDate, op.semenAgeDays])).toEqual([['2026-12-03', 8], [recordDate, 0]]);
    expect(before.backgroundQueue.map(op => op.semenMaker).sort()).toEqual(['ハイポーデュロック', '全農デュロック'].sort());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectDurableCount(page, 2);
    expect((await durableState(page)).queue.map(op => [op.id, op.semenMaker])).toEqual(before.queue.map(op => [op.id, op.semenMaker]));

    await page.locator('#card-900 .btn-mate').click();
    await expect(page.locator('#status-maker-chips .maker-chip.selected')).toHaveText('全農デュロック');
  } finally { await context.close(); }
});

test('耳切りの識別に使うメーカー名と混在表示を分娩予定・分娩入力の両方で確認できる', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.locator('[data-page="farrowing"]').click();
    const single = page.locator('#farrowing-list tbody tr').filter({ hasText: '901' });
    const mixed = page.locator('#farrowing-list tbody tr').filter({ hasText: '904' });
    await expect(single.locator('.maker-badge')).toHaveText('全農デュロック');
    await expect(single.locator('.maker-cell')).toHaveCSS('box-shadow', /rgb\(25, 103, 210\)/);
    await expect(mixed.locator('.maker-badge')).toHaveText(['ハイポーデュロック', '全農デュロック']);
    await expect(mixed.locator('.maker-mixed')).toHaveText('混在');
    await mixed.getByRole('button', { name: '分娩', exact: true }).click();
    await expect(page.locator('#farrow-record-maker')).toBeVisible();
    await expect(page.locator('#farrow-record-maker')).toContainText('ハイポーデュロック');
    await expect(page.locator('#farrow-record-maker')).toContainText('全農デュロック');
    expect((await durableState(page)).queue).toEqual([]);
  } finally { await context.close(); }
});

test('死亡登録の体重欄がなく、従来の事故入口でも列位置を維持した空値で保存する', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await expect(page.locator('input[id*="weight"], input[name*="weight"]')).toHaveCount(0);
    await showNursing(page);
    await page.locator('#nursing-list .n-btn-death').click();
    await expect(page.locator('#nursing-death-modal')).toBeVisible();
    await expect(page.locator('#nursing-death-modal')).not.toContainText('体重');
    await page.locator('#nursing-death-modal .modal-close').click();

    await page.evaluate(() => SowLocation.openDeathModal('902'));
    await expect(page.locator('#death-modal')).not.toContainText('体重');
    await page.locator('#death-date').fill(recordDate);
    await page.locator('#death-count').fill('2');
    await page.locator('#death-cause').selectOption('圧死');
    await page.locator('#death-memo').fill('検証用の画面内記録');
    await page.locator('#death-submit').click();
    await expect(page.locator('#death-modal')).toBeHidden();
    await expectDurableCount(page, 1);
    expect((await durableState(page)).queue[0]).toMatchObject({
      type: 'recordNursingAccident', args: ['902', recordDate, 2, '圧死', '', '検証用の画面内記録']
    });
  } finally { await context.close(); }
});

test('旧画面の死亡2入口も哺乳頭数と離乳初期値へ反映され、圏外再起動で二重計上しない', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.locator('[data-page="location"]').click();
    await page.locator('#location-list .list-item').filter({ hasText: 'No.902' }).click();
    await page.locator('#loc-action-sheet').getByRole('button', { name: '死亡登録', exact: true }).click();
    await page.locator('#death-date').fill(recordDate);
    await page.locator('#death-count').fill('2');
    await page.locator('#death-cause').selectOption('圧死');
    await page.locator('#death-submit').click();
    await expect(page.locator('#death-modal')).toBeHidden();
    await expectDurableCount(page, 1);
    await showNursing(page);
    await expect(page.locator('#nursing-list .ns-now')).toHaveText('10頭');

    await page.locator('#farrow-subtab-schedule').click();
    await page.locator('#accident-section .section-toggle').click();
    await page.locator('#accident-date').fill(recordDate);
    await page.locator('#accident-sow').fill('902');
    await page.locator('#accident-count').fill('1');
    await page.locator('#accident-cause').selectOption('虚弱');
    await page.locator('#accident-submit').click();
    await expectDurableCount(page, 2);
    const before = await durableState(page);
    expect(before.queue.map(op => op.type)).toEqual(['recordNursingAccident', 'recordNursingAccident']);
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await page.reload({ waitUntil: 'domcontentloaded' });
      await expectDurableCount(page, 2);
      await showNursing(page);
      await expect(page.locator('#nursing-list .ns-now')).toHaveText('9頭');
      await page.locator('#nursing-list .n-btn-wean').click();
      await expect(page.locator('#wean-count')).toHaveValue('9');
      await page.locator('#nursing-weaning-modal .modal-close').click();
      const saved = await durableState(page);
      expect(saved.nursing[0]).toMatchObject({ deaths: 3, currentCount: 9 });
      expect(saved.nursing[0].events).toHaveLength(2);
      expect(saved.accidents).toHaveLength(2);
      expect(saved.queue.map(op => op.id)).toEqual(before.queue.map(op => op.id));
    }
  } finally { await context.close(); }
});

test('種付チェック後の廃用で計画と哺乳対象から消え、圏外再起動でも復活しない', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.locator('#card-900 .btn-plan').click();
    await expectDurableCount(page, 1);
    await expect(page.locator('#plan-toggle-label')).toContainText('1頭');
    page.on('dialog', dialog => dialog.accept());
    await page.locator('[data-page="location"]').click();
    for (const [index, sowNo] of ['900', '902'].entries()) {
      await page.locator('#location-list .list-item').filter({ hasText: 'No.' + sowNo }).click();
      await page.locator('#loc-action-sheet').getByRole('button', { name: '廃用', exact: true }).click();
      await expect(page.locator('#retirement-modal')).toBeVisible();
      await expect(page.locator('#retirement-date')).toHaveValue(await page.evaluate(() => App.today()));
      await expect(page.locator('#retirement-reason')).toHaveValue('老産');
      await page.locator('#retirement-submit').click();
      await expectDurableCount(page, index + 2);
      await expect(page.locator('#location-list .list-item').filter({ hasText: 'No.' + sowNo })).toHaveCount(0);
    }
    const before = await durableState(page);
    expect(before.queue.map(op => [op.type, op.args[0]])).toEqual([
      ['recordMatingPlan', '900'], ['recordStatusChange', '900'], ['recordStatusChange', '902']
    ]);
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await page.reload({ waitUntil: 'domcontentloaded' });
      await expectDurableCount(page, 3);
      expect(await page.evaluate(() => MatingPlan.list)).toEqual([]);
      const saved = await durableState(page);
      expect(saved.nursing).toEqual([]);
      expect(saved.locations.map(s => s.sowNo)).not.toContain('900');
      expect(saved.locations.map(s => s.sowNo)).not.toContain('902');
      expect(saved.queue.map(op => op.id)).toEqual(before.queue.map(op => op.id));
      await page.locator('[data-page="breeding"]').click();
      await expect(page.locator('#plan-toggle-label')).toContainText('0頭');
      await expect(page.locator('#card-900')).toHaveCount(0);
      await page.locator('[data-page="farrowing"]').click();
      await page.locator('#farrow-subtab-nursing').click();
      await expect(page.locator('#nursing-list .nursing-card')).toHaveCount(0);
    }
  } finally { await context.close(); }
});

function pairedSnapshot() {
  const data = structuredClone(snapshot);
  data.locationList.push({ sowNo: '905', penNo: '1011', area: '分娩舎', latestMoveDate: '2026-12-01', status: '', info: '哺乳中' });
  data.nursingList.push({ ...data.nursingList[0], sowNo: '905', penNo: '1011', farrowDate: '2026-12-03',
    ageDays: 8, totalBorn: 9, liveBorn: 8, currentCount: 8, events: [] });
  return data;
}

test('スマホの哺乳は3操作のみで、里子出・入のどちらからでも1操作で双方を圏外保存できる', async ({ browser }) => {
  const { context, page } = await openOffline(browser, 'allow', pairedSnapshot());
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator('[data-page="location"]').click();
    await page.locator('#location-list .list-item').filter({ hasText: 'No.902' }).click();
    const menu = page.locator('#loc-action-sheet');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('button', { name: /群編成/ })).toHaveCount(0);
    await menu.getByRole('button', { name: 'キャンセル' }).click();

    await showNursing(page);
    const origin = nursingCard(page, '902');
    const peer = nursingCard(page, '905');
    const actions = origin.locator('.nursing-actions').getByRole('button');
    await expect(actions).toHaveText(['里子', '死亡', '離乳']);
    const rects = await actions.evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().toJSON()));
    for (const rect of rects) {
      expect(rect.y).toBe(rects[0].y);
      expect(Math.abs(rect.width - rects[0].width)).toBeLessThan(1);
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(320);
    }
    const foster = origin.locator('.n-btn-foster');
    await foster.click();
    const pens = page.locator('#nf-pen-chips button[data-pen]');
    const selected = page.locator('#nf-pen-chips [aria-pressed="true"]');
    const pen = no => page.locator('#nf-pen-chips [data-pen="' + no + '"]');
    const counts = page.locator('#nf-count-chips button[data-count]');
    const submit = page.locator('#nursing-foster-modal .submit-btn');
    await page.locator('#nf-date').fill(recordDate);
    await expect(page.locator('#nf-pen-label')).toContainText('移動先ペン');
    await expect(submit).toBeDisabled();
    expect(await pens.evaluateAll(buttons => buttons.map(b => b.dataset.pen))).toEqual(Array.from({ length: 11 }, (_, i) => String(1001 + i)));
    for (const no of [1001, 1002, 1004]) await expect(pen(no)).toBeDisabled();
    await expect(pen(1011)).toBeEnabled();
    expect(await pens.evaluateAll(buttons => buttons.every(button => {
      const rect = button.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.width > 0;
    }))).toBe(true);
    await pen(1011).click();
    await expect(selected).toHaveAttribute('data-pen', '1011');
    expect(await counts.evaluateAll(buttons => buttons.map(b => Number(b.dataset.count)))).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    await page.locator('#nf-count').fill('13');
    await expect(submit).toBeDisabled();
    await page.locator('#nf-count-chips [data-count="2"]').click();
    await expect(page.locator('#nf-count')).toHaveValue('2');
    await expect(submit).toBeEnabled();
    for (const text of ['902', '905', /12\s*頭?\s*→\s*10/, /8\s*頭?\s*→\s*10/]) {
      await expect(page.locator('#nf-preview')).toContainText(text);
    }
    await page.locator('#nf-memo').fill('小さい子');
    await submit.evaluate(button => { button.click(); button.click(); });
    await expectDurableCount(page, 1);
    await expect(origin.locator('.ns-now')).toHaveText('10頭');
    await expect(peer.locator('.ns-now')).toHaveText('10頭');
    await foster.click();
    await expect(selected).toHaveCount(0);
    await expect(page.locator('#nf-pen-label')).toContainText('移動先ペン');
    await expect(page.locator('#nf-count')).toHaveValue('');
    await expect(page.locator('#nf-memo')).toHaveValue('');
    await page.locator('#nf-date').fill(recordDate);
    await pen(1011).click();
    await page.locator('#nf-type-chips [data-val="里子入"]').click();
    await expect(page.locator('#nf-pen-label')).toContainText('移動元ペン');
    await expect(selected).toHaveCount(0);
    await expect(submit).toBeDisabled();
    await pen(1011).click();
    await expect(counts).toHaveCount(10);
    await page.locator('#nf-count').fill('1');
    await submit.click();
    await expectDurableCount(page, 2);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await showNursing(page);
    await expectDurableCount(page, 2);
    await expect(origin.locator('.ns-now')).toHaveText('11頭');
    await expect(peer.locator('.ns-now')).toHaveText('9頭');
    const saved = await durableState(page);
    expect(saved.queue.map(op => [op.type, op.args])).toEqual([
      ['recordFosterTransfer', ['902', '2026-12-01', '1002', '905', '2026-12-03', '1011', recordDate, 2, '小さい子']],
      ['recordFosterTransfer', ['905', '2026-12-03', '1011', '902', '2026-12-01', '1002', recordDate, 1, '']]
    ]);
    for (const sow of saved.nursing) expect(sow.events).toHaveLength(2);
    for (const op of saved.queue) {
      expect(saved.backgroundQueue.find(savedOp => savedOp.id === op.id)?.args).toEqual(op.args);
      const [from, , fromPen, to, , toPen, date, count, memo] = op.args;
      const note = memo ? '　' + memo : '';
      expect(saved.nursing.find(s => s.sowNo === from).events).toContainEqual(expect.objectContaining({
        kind: '里子出', date, count, memo: '移動先：' + toPen + '（No.' + to + '）' + note, transferId: op.id
      }));
      expect(saved.nursing.find(s => s.sowNo === to).events).toContainEqual(expect.objectContaining({
        kind: '里子入', date, count, memo: '移動元：' + fromPen + '（No.' + from + '）' + note, transferId: op.id
      }));
    }
  } finally { await context.close(); }
});

test('里子入の履歴で移動先・頭数・日付を直し、圏外再起動後に里子出の履歴から両方を削除できる', async ({ browser }) => {
  const data = pairedSnapshot();
  data.penList.push({ penNo: '1004', area: '分娩舎' });
  data.locationList.push({ ...data.locationList.at(-1), sowNo: '906', penNo: '1004' });
  data.nursingList.push({ ...data.nursingList.at(-1), sowNo: '906', penNo: '1004', totalBorn: 7, liveBorn: 6, currentCount: 6, events: [] });
  const { context, page } = await openOffline(browser, 'allow', data);
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await showNursing(page);
    const [from, oldTo, newTo] = ['902', '905', '906'].map(no => nursingCard(page, no));
    const modal = page.locator('#nursing-foster-modal');
    const pen = no => modal.locator('#nf-pen-chips [data-pen="' + no + '"]');
    const count = n => modal.locator('#nf-count-chips [data-count="' + n + '"]');
    const preview = modal.locator('#nf-preview');
    const submit = modal.locator('#nf-submit');
    const submitAndConfirm = async accept => {
      const prompt = page.waitForEvent('dialog').then(async dialog => {
        if (accept) await dialog.accept(); else await dialog.dismiss();
        return dialog;
      });
      const [dialog] = await Promise.all([prompt, submit.click()]);
      expect(dialog.type()).toBe('confirm');
      expect(dialog.message()).toMatch(/902[\s\S]*906/);
    };
    const initial = ['902', '2026-12-01', '1002', '905', '2026-12-03', '1011', recordDate, 2, '最初'];
    const corrected = ['902', '2026-12-01', '1002', '906', '2026-12-03', '1004', '2026-12-10', 3, '移動先訂正'];
    await from.locator('.n-btn-foster').click();
    await pen(1011).click();
    await count(2).click();
    await modal.locator('#nf-date').fill(recordDate);
    await modal.locator('#nf-memo').fill('最初');
    await submit.click();
    await expectDurableCount(page, 1);
    const original = await durableState(page);
    expect(original.queue[0].args).toEqual(initial);

    await oldTo.locator('.nursing-event-edit').click();
    await expect(pen(1011)).toHaveAttribute('aria-pressed', 'true');
    await expect(modal.locator('#nf-count')).toHaveValue('2');
    await expect(modal.locator('#nf-date')).toHaveValue(recordDate);
    await expect(modal.locator('#nf-memo')).toHaveValue('最初');
    await expect(submit).toBeDisabled();
    // The original two piglets are available again when correcting the transfer.
    await expect(count(12)).toBeEnabled();
    await pen(1004).click();
    await count(3).click();
    await modal.locator('#nf-date').fill(corrected[6]);
    await modal.locator('#nf-memo').fill(corrected[8]);
    for (const text of ['902', '905', '906', /10\s*頭?\s*→\s*9/, /10\s*頭?\s*→\s*8/, /6\s*頭?\s*→\s*9/]) {
      await expect(preview).toContainText(text);
    }
    expect(await modal.locator('.modal-content').evaluate(m => m.scrollWidth <= m.clientWidth)).toBe(true);
    await submitAndConfirm(false);
    await expect(modal).toBeVisible();
    await expectDurableCount(page, 1);
    expect((await durableState(page)).nursing).toEqual(original.nursing);
    await submitAndConfirm(true);
    await expectDurableCount(page, 2);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await showNursing(page);
    await expectDurableCount(page, 2);
    const edited = await durableState(page);
    const [create, change] = edited.queue;
    expect(change.type).toBe('changeFosterTransfer');
    expect(change.args).toEqual([create.id, initial, corrected]);
    await expect(from.locator('.ns-now')).toHaveText('9頭');
    await expect(oldTo.locator('.ns-now')).toHaveText('8頭');
    await expect(newTo.locator('.ns-now')).toHaveText('9頭');
    await expect(oldTo.locator('.nursing-event-edit')).toHaveCount(0);
    for (const [sow, kind, memo] of [['902', '里子出', '移動先：1004（No.906）'], ['906', '里子入', '移動元：1002（No.902）']]) {
      expect(edited.nursing.find(row => row.sowNo === sow).events).toEqual([expect.objectContaining({
        transferId: change.id, kind, date: corrected[6], count: 3, memo: memo + '　移動先訂正'
      })]);
    }

    await from.locator('.nursing-event-edit').click();
    await modal.locator('#nf-delete').click();
    await expect(modal.locator('#nf-pen-chips')).toBeHidden();
    await expect(modal.locator('#nf-date')).toBeHidden();
    for (const text of ['902', '906', /9\s*頭?\s*→\s*12/, /9\s*頭?\s*→\s*6/]) await expect(preview).toContainText(text);
    await submitAndConfirm(false);
    await expectDurableCount(page, 2);
    expect((await durableState(page)).nursing).toEqual(edited.nursing);
    await submitAndConfirm(true);
    await expectDurableCount(page, 3);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await showNursing(page);
    await expectDurableCount(page, 3);
    const deleted = await durableState(page);
    expect(deleted.queue[2].type).toBe('changeFosterTransfer');
    expect(deleted.queue[2].args).toEqual([change.id, corrected, null]);
    for (const op of deleted.queue) expect(deleted.backgroundQueue.find(row => row.id === op.id)?.args).toEqual(op.args);
    for (const sow of deleted.nursing) {
      expect(sow).toMatchObject({ fosterIn: 0, fosterOut: 0, currentCount: sow.liveBorn, events: [] });
    }
    await expect(page.locator('#nursing-list .nursing-event-edit')).toHaveCount(0);
  } finally { await context.close(); }
});

test('以前の里子履歴は展開時だけ描画し、相手側が折りたたまれたままでも旧版の一対を照合できる', async ({ browser }) => {
  const data = pairedSnapshot();
  for (const sow of data.nursingList) {
    const outgoing = sow.sowNo === '902';
    sow.events = Array.from({ length: 4 }, () => ({ date: recordDate, kind: '死亡', count: 1, memo: '' }));
    sow.events.push({ date: '2026-12-10', kind: outgoing ? '里子出' : '里子入', count: 2,
      memo: outgoing ? '移動先：1011（No.905）　旧記録' : '移動元：1002（No.902）　旧記録' });
    sow.deaths = 4;
    sow[outgoing ? 'fosterOut' : 'fosterIn'] = 2;
    sow.currentCount = sow.liveBorn - 4 + (outgoing ? -2 : 2);
  }
  const { context, page } = await openOffline(browser, 'allow', data);
  try {
    await showNursing(page);
    const origin = nursingCard(page, '902');
    const peer = nursingCard(page, '905');
    await expect(page.locator('#nursing-list .nursing-event-edit')).toHaveCount(0);
    await origin.locator('.nursing-events summary').click();
    await expect(origin.locator('.nursing-event-edit')).toContainText('旧記録');
    await expect(peer.locator('.nursing-event-edit')).toHaveCount(0);
    await origin.locator('.nursing-event-edit').click();
    await expect(page.locator('#nf-memo')).toHaveValue('旧記録');
    await expect(page.locator('#nf-count')).toHaveValue('2');
    await page.locator('#nursing-foster-modal .modal-close').click();
    const saved = await durableState(page);
    expect(saved.queue).toHaveLength(0);
    expect(saved.nursing).toEqual(data.nursingList);
  } finally { await context.close(); }
});

test('旧画面で保存待ちの群編成と片側の里子に死亡を追記し、圏外再起動でも頭数と全操作IDを保持する', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    // Reproduce a group recorded on the previous version before the UI update.
    await page.evaluate(date => OfflineSync.enqueueDurably('recordNursingGroup', ['902', '2026-12-01', date, 11, '中', '群の確認'], {
      applyLocal() {
        Object.assign(Nursing.findItem('902'), {
          groupCount: 11, currentCount: 11, sizeClass: '中', groupDate: date, groupMemo: '群の確認',
          events: [{ date, kind: '群編成', count: 11, sizeClass: '中', memo: '群の確認' }]
        });
      }
    }), recordDate);
    await expectDurableCount(page, 1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await showNursing(page);
    await expect(page.locator('#nursing-list').getByRole('button', { name: /群編成/ })).toHaveCount(0);
    await expect(page.locator('#nursing-list .ns-now')).toHaveText('11頭');

    // A previous version queued a single event. Never infer an extra transfer from its memo.
    await page.evaluate(date => OfflineSync.enqueueDurably('recordNursingEvent', ['902', '2026-12-01', date, '里子入', 2, '', '', '移動元：1011'], {
      applyLocal() {
        const sow = Nursing.findItem('902');
        sow.fosterIn = 2;
        sow.currentCount = 13;
        sow.events.unshift({ date, kind: '里子入', count: 2, memo: '移動元：1011' });
        Nursing.render();
      }
    }), recordDate);
    await expectDurableCount(page, 2);
    await expect(page.locator('#nursing-list .ns-now')).toHaveText('13頭');

    await page.locator('#nursing-list .n-btn-death').click();
    await page.locator('#nd-date').fill(recordDate);
    await page.locator('#nd-count').fill('1');
    await page.locator('#nd-cause').selectOption('下痢');
    await page.locator('#nursing-death-modal .submit-btn').click();
    await expect(page.locator('#nursing-death-modal')).toBeHidden();
    await expectDurableCount(page, 3);
    await expect(page.locator('#nursing-list .ns-now')).toHaveText('12頭');

    const before = await durableState(page);
    expect(before.queue.map(op => [op.type, op.args])).toEqual([
      ['recordNursingGroup', ['902', '2026-12-01', recordDate, 11, '中', '群の確認']],
      ['recordNursingEvent', ['902', '2026-12-01', recordDate, '里子入', 2, '', '', '移動元：1011']],
      ['recordNursingEvent', ['902', '2026-12-01', recordDate, '死亡', 1, '下痢', '', '']]
    ]);
    expect(new Set(before.queue.map(op => op.id)).size).toBe(3);
    expect(before.backgroundQueue.map(op => op.id).sort()).toEqual(before.queue.map(op => op.id).sort());
    for (let pass = 0; pass < 2; pass++) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expectDurableCount(page, 3);
      await showNursing(page);
      await expect(page.locator('#nursing-list .ns-now')).toHaveText('12頭');
      const after = await durableState(page);
      expect(after.nursing[0]).toMatchObject({ groupCount: 11, sizeClass: '中', fosterIn: 2, deaths: 1, currentCount: 12 });
      expect(after.nursing[0].events).toHaveLength(3);
      expect(after.accidents).toHaveLength(1);
      expect(after.queue.map(op => [op.id, op.type, op.args])).toEqual(before.queue.map(op => [op.id, op.type, op.args]));
    }
  } finally { await context.close(); }
});

test('哺乳の離乳記録は場所を変えず、既存の離乳・繁殖舎移動も別操作として残る', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await showNursing(page);
    await page.locator('#nursing-list .n-btn-wean').click();
    await expect(page.locator('#nursing-weaning-modal')).toBeVisible();
    await expect(page.locator('#weaning-modal')).toBeHidden();
    await page.locator('#wean-date').fill(recordDate);
    await page.locator('#wean-count').fill('10');
    await page.locator('#wean-deaths').fill('2');
    await page.locator('#nursing-weaning-modal .submit-btn').click();
    await expect(page.locator('#nursing-weaning-modal')).toBeHidden();
    await expectDurableCount(page, 1);
    let saved = await durableState(page);
    expect(saved.locations.find(s => s.sowNo === '902')).toMatchObject({ penNo: '1002', area: '分娩舎' });
    expect(saved.nursing[0].weaning).toMatchObject({ date: recordDate, weaned: 10, deaths: 2 });
    expect(saved.queue[0]).toMatchObject({ type: 'recordNursingWeaning', args: ['902', recordDate, 10, 2, '', '2026-12-01'] });
    await expect(page.locator('#nursing-list .nursing-card')).toHaveCount(0);
    await expect(page.locator('#farrow-subtab-nursing-count')).toHaveText('');

    await page.locator('[data-page="weaning"]').click();
    await page.locator('#weaning-list .card').filter({ hasText: 'No.901' }).getByRole('button', { name: '離乳登録' }).click();
    await expect(page.locator('#weaning-modal')).toBeVisible();
    await expect(page.locator('#nursing-weaning-modal')).toBeHidden();
    await page.locator('#weaning-date').fill(recordDate);
    await page.locator('#weaning-count').fill('9');
    await page.locator('#weaning-pen').fill('58');
    await page.locator('#weaning-modal .submit-btn').click();
    await expect(page.locator('#weaning-modal')).toBeHidden();
    await expectDurableCount(page, 2);
    saved = await durableState(page);
    expect(saved.queue[1]).toMatchObject({ type: 'recordWeaning', args: ['901', recordDate, 9, '58'] });
    expect(saved.locations.find(s => s.sowNo === '901')).toMatchObject({ penNo: '58', area: '繁殖舎' });

    const alreadyWeaned = page.locator('#weaning-list .card').filter({ hasText: 'No.902' });
    await expect(alreadyWeaned).toContainText('離乳記録済み');
    await expect(alreadyWeaned.getByRole('button', { name: '離乳登録', exact: true })).toHaveCount(0);
    await alreadyWeaned.getByRole('button', { name: '繁殖舎へ移動', exact: true }).click();
    await expect(page.locator('#loc-move-modal')).toBeVisible();
    await expect(page.locator('#weaning-modal')).toBeHidden();
    await page.locator('#loc-move-date').fill(recordDate);
    await page.locator('#loc-move-pen').fill('12');
    await page.locator('#loc-move-modal .submit-btn').click();
    await expect(page.locator('#loc-move-modal')).toBeHidden();
    await expectDurableCount(page, 3);
    saved = await durableState(page);
    expect(saved.queue[2]).toMatchObject({ type: 'recordMovement', args: ['902', '12', recordDate] });
    expect(saved.queue.filter(op => /Weaning/.test(op.type) && op.args[0] === '902')).toHaveLength(1);
    expect(saved.nursing[0].weaning).toMatchObject({ date: recordDate, weaned: 10, deaths: 2 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectDurableCount(page, 3);
    const after = await durableState(page);
    expect(after.queue.map(op => [op.id, op.type, op.args])).toEqual(saved.queue.map(op => [op.id, op.type, op.args]));
    expect(after.locations.find(s => s.sowNo === '902')).toMatchObject({ penNo: '12', area: '繁殖舎' });
    expect(after.nursing[0].weaning).toMatchObject({ date: recordDate, weaned: 10, deaths: 2 });
    expect(after.locations.find(s => s.sowNo === '901')).toMatchObject({ penNo: '58', area: '繁殖舎' });
    await page.locator('[data-page="farrowing"]').click();
    await page.locator('#farrow-subtab-nursing').click();
    await expect(page.locator('#nursing-list .nursing-card')).toHaveCount(0);
    await expect(page.locator('#farrow-subtab-nursing-count')).toHaveText('');
  } finally { await context.close(); }
});

async function submitHistory(page, accept = true) {
  const modal = page.locator('#nursing-history-modal');
  await expect(modal.locator('#nh-submit')).toBeEnabled();
  const prompt = page.waitForEvent('dialog').then(async dialog => {
    if (accept) await dialog.accept(); else await dialog.dismiss();
    return dialog;
  });
  const [dialog] = await Promise.all([prompt, modal.locator('#nh-submit').click()]);
  expect(dialog.type()).toBe('confirm');
  expect(dialog.message()).toContain('902');
  if (accept) await expect(modal).toBeHidden(); else await expect(modal).toBeVisible();
}

async function openWeanedHistory(page) {
  await page.locator('[data-page="farrowing"]').click();
  await page.locator('#farrow-subtab-nursing').click();
  await expect(page.locator('#farrow-subtab-nursing-count')).toHaveText('');
  await expect(nursingCard(page, '902')).toHaveCount(0);
  const history = page.locator('#nursing-weaned');
  if (!(await history.evaluate(el => el.open))) await history.locator(':scope > summary').click();
  await expect(history.locator('.nursing-weaning-edit')).toBeVisible();
  return history;
}

async function reloadedHistory(page, count) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectDurableCount(page, count);
  const saved = await durableState(page);
  for (const op of saved.queue) expect(saved.backgroundQueue.find(row => row.id === op.id)?.args).toEqual(op.args);
  return saved;
}

test('圏外の死亡履歴で日付・頭数・原因・メモを訂正し、再起動後の削除でも哺乳頭数とほ育事故を一致させる', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await showNursing(page);
    const card = nursingCard(page, '902'), modal = page.locator('#nursing-history-modal');
    const previous = { date: recordDate, count: 2, cause: '圧死', memo: '初回', weightKg: '' };
    const next = { date: '2026-12-09', count: 1, cause: '虚弱', memo: '訂正後', weightKg: '' };
    await card.locator('.n-btn-death').click();
    await page.locator('#nd-date').fill(previous.date);
    await page.locator('#nd-count').fill('2');
    await page.locator('#nd-cause').selectOption(previous.cause);
    await page.locator('#nd-memo').fill(previous.memo);
    await page.locator('#nursing-death-modal .submit-btn').click();
    await expectDurableCount(page, 1);
    await expect(card.locator('.ns-now')).toHaveText('10頭');
    await card.locator('.nursing-death-edit').click();
    await expect(modal.locator('#nh-date')).toHaveValue(previous.date);
    await expect(modal.locator('#nh-count')).toHaveValue('2');
    await expect(modal.locator('#nh-cause')).toHaveValue(previous.cause);
    await expect(modal.locator('#nh-memo')).toHaveValue(previous.memo);
    await expect(modal.locator('#nh-submit')).toBeDisabled();
    await modal.locator('#nh-count').fill('13');
    await expect(modal.locator('#nh-submit')).toBeDisabled();
    await modal.locator('#nh-count').fill('1');
    await modal.locator('#nh-cause').selectOption(next.cause);
    await modal.locator('#nh-date').fill(next.date);
    await modal.locator('#nh-memo').fill(next.memo);
    await expect(modal.locator('#nh-preview')).toBeVisible();
    expect(await modal.locator('.modal-content').evaluate(m => m.scrollWidth <= m.clientWidth)).toBe(true);
    await submitHistory(page, false);
    await expectDurableCount(page, 1);
    expect((await durableState(page)).accidents).toMatchObject([{ sowNo: '902', ...previous }]);
    await submitHistory(page);
    await expectDurableCount(page, 2);
    await expect(card.locator('.ns-now')).toHaveText('11頭');
    const edited = await reloadedHistory(page, 2);
    expect(edited.queue[1]).toMatchObject({ type: 'changeNursingDeath', args: ['902', '2026-12-01', previous, next] });
    expect(edited.accidents).toMatchObject([{ sowNo: '902', ...next }]);
    expect(edited.nursing[0]).toMatchObject({ deaths: 1, currentCount: 11, events: [{ kind: '死亡', ...next }] });
    await showNursing(page);
    await card.locator('.nursing-death-edit').click();
    await modal.locator('#nh-delete').click();
    await submitHistory(page);
    await expectDurableCount(page, 3);
    await expect(card.locator('.ns-now')).toHaveText('12頭');
    const deleted = await reloadedHistory(page, 3);
    expect(deleted.queue[2]).toMatchObject({ type: 'changeNursingDeath', args: ['902', '2026-12-01', next, null] });
    expect(deleted.accidents).toEqual([]);
    expect(deleted.nursing[0]).toMatchObject({ deaths: 0, currentCount: 12, events: [] });
    await showNursing(page);
    await expect(card.locator('.nursing-death-edit')).toHaveCount(0);
    await card.locator('.n-btn-wean').click();
    await expect(page.locator('#wean-count')).toHaveValue('12');
    await expect(page.locator('#wean-deaths')).toHaveValue('0');
  } finally { await context.close(); }
});

test('離乳済みの履歴から圏外で訂正し、削除すると分娩舎にいる母豚が哺乳中の一覧と件数に戻る', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await showNursing(page);
    const modal = page.locator('#nursing-history-modal');
    const previous = { date: recordDate, weaned: 10, deaths: 2, memo: '初回' };
    const next = { date: '2026-12-10', weaned: 11, deaths: 1, memo: '訂正後' };
    await nursingCard(page, '902').locator('.n-btn-wean').click();
    await page.locator('#wean-date').fill(previous.date);
    await page.locator('#wean-count').fill('10');
    await page.locator('#wean-deaths').fill('2');
    await page.locator('#wean-memo').fill(previous.memo);
    await page.locator('#nursing-weaning-modal .submit-btn').click();
    await expectDurableCount(page, 1);
    await (await openWeanedHistory(page)).locator('.nursing-weaning-edit').click();
    await expect(modal.locator('#nh-date')).toHaveValue(previous.date);
    await expect(modal.locator('#nh-count')).toHaveValue('10');
    await expect(modal.locator('#nh-deaths')).toHaveValue('2');
    await expect(modal.locator('#nh-memo')).toHaveValue(previous.memo);
    await expect(modal.locator('#nh-submit')).toBeDisabled();
    await modal.locator('#nh-date').fill('2026-11-30');
    await expect(modal.locator('#nh-submit')).toBeDisabled();
    await modal.locator('#nh-date').fill(next.date);
    await modal.locator('#nh-count').fill('11');
    await modal.locator('#nh-deaths').fill('1');
    await modal.locator('#nh-memo').fill(next.memo);
    expect(await modal.locator('.modal-content').evaluate(m => m.scrollWidth <= m.clientWidth)).toBe(true);
    await submitHistory(page);
    await expectDurableCount(page, 2);
    const edited = await reloadedHistory(page, 2);
    expect(edited.queue[1]).toMatchObject({ type: 'changeNursingWeaning', args: ['902', '2026-12-01', previous, next] });
    expect(edited.nursing[0].weaning).toMatchObject(next);
    await (await openWeanedHistory(page)).locator('.nursing-weaning-edit').click();
    await modal.locator('#nh-delete').click();
    await submitHistory(page, false);
    await expectDurableCount(page, 2);
    expect((await durableState(page)).nursing[0].weaning).toMatchObject(next);
    await submitHistory(page);
    await expectDurableCount(page, 3);
    await expect(nursingCard(page, '902')).toBeVisible();
    const deleted = await reloadedHistory(page, 3);
    expect(deleted.queue[2]).toMatchObject({ type: 'changeNursingWeaning', args: ['902', '2026-12-01', next, null] });
    expect(deleted.nursing[0].weaning).toBeNull();
    expect(deleted.locations.find(s => s.sowNo === '902')).toMatchObject({ penNo: '1002', area: '分娩舎' });
    await showNursing(page);
    await expect(page.locator('#farrow-subtab-nursing-count')).toHaveText('（1）');
    await expect(page.locator('.nursing-weaning-edit')).toHaveCount(0);
    await nursingCard(page, '902').locator('.n-btn-wean').click();
    await expect(page.locator('#nursing-weaning-modal')).toBeVisible();
  } finally { await context.close(); }
});

test('繁殖舎に移動済みの母豚は死亡訂正で離乳時の死亡累計だけが変わり、離乳を削除してもペンと哺乳中の件数は変わらない', async ({ browser }) => {
  const data = structuredClone(snapshot);
  const location = { penNo: '58', area: '繁殖舎', latestMoveDate: recordDate };
  Object.assign(data.locationList.find(s => s.sowNo === '902'), location, { info: '離乳' });
  const death = { date: '2026-12-05', count: 2, cause: '圧死', weightKg: 1.4, memo: '旧記録' };
  const weaning = { date: recordDate, weaned: 10, deaths: 2, memo: '離乳済' };
  data.accidentList.push({ sowNo: '902', ...death });
  Object.assign(data.nursingList[0], {
    ...location, weaning, deaths: 2, currentCount: 10,
    events: [{ kind: '死亡', sizeClass: '', deathSource: 'both', ...death }]
  });
  const { context, page } = await openOffline(browser, 'allow', data);
  try {
    const history = await openWeanedHistory(page);
    const modal = page.locator('#nursing-history-modal');
    await history.locator('.nursing-death-edit').click();
    await modal.locator('#nh-count').fill('1');
    await submitHistory(page);
    await expectDurableCount(page, 1);
    const edited = await reloadedHistory(page, 1);
    expect(edited.nursing[0].weaning).toMatchObject({ ...weaning, deaths: 1 });
    expect(edited.accidents).toMatchObject([{ sowNo: '902', ...death, count: 1 }]);
    expect(edited.queue[0]).toMatchObject({
      type: 'changeNursingDeath', args: ['902', '2026-12-01', death, { ...death, count: 1 }]
    });
    await (await openWeanedHistory(page)).locator('.nursing-weaning-edit').click();
    await expect(modal.locator('#nh-deaths')).toHaveValue('1');
    await modal.locator('#nh-delete').click();
    await submitHistory(page);
    await expectDurableCount(page, 2);
    const deleted = await reloadedHistory(page, 2);
    expect(deleted.queue[1]).toMatchObject({
      type: 'changeNursingWeaning', args: ['902', '2026-12-01', { ...weaning, deaths: 1 }, null]
    });
    expect(deleted.locations.find(s => s.sowNo === '902')).toMatchObject(location);
    expect(deleted.nursing[0].weaning).toBeNull();
    await page.locator('[data-page="farrowing"]').click();
    await page.locator('#farrow-subtab-nursing').click();
    await expect(page.locator('#farrow-subtab-nursing-count')).toHaveText('');
    await expect(nursingCard(page, '902')).toHaveCount(0);
  } finally { await context.close(); }
});

test('個体カードでも今回の離乳履歴は同じ訂正・削除画面を使い、圏外で再起動しても過去の離乳記録は残る', async ({ browser }) => {
  const data = structuredClone(snapshot);
  const previous = { date: recordDate, weaned: 10, deaths: 2, memo: '今回' };
  const next = { ...previous, weaned: 11, deaths: 1 };
  const older = { event: '離乳', date: '2026-07-15', _weaned: 8, _deaths: 0, detail: '離乳頭数:8 死亡:0' };
  data.nursingList[0].weaning = previous;
  data.sowCards['902'] = {
    info: { sowNo: '902', earTag: '' }, currentPen: '1002',
    timeline: [older, { event: '離乳', date: recordDate, _weaned: 10, _deaths: 2, detail: '離乳頭数:10 死亡:2' }]
  };
  const { context, page } = await openOffline(browser, 'allow', data);
  try {
    const openCard = () => page.evaluate(() => App.navigateTo('sowcard', { sowNo: '902' }));
    const current = page.locator('#card-result .tl-item').filter({ hasText: recordDate });
    const modal = page.locator('#nursing-history-modal');
    await openCard();
    await current.locator('.tl-edit-hint').click();
    await expect(modal.locator('#nh-modify')).toHaveAttribute('aria-pressed', 'true');
    await expect(modal.locator('#nh-memo')).toHaveValue(previous.memo);
    await modal.locator('#nh-count').fill('11');
    await modal.locator('#nh-deaths').fill('1');
    await submitHistory(page);
    await expectDurableCount(page, 1);
    await expect(current).toContainText('離乳頭数:11 死亡:1');
    const edited = await reloadedHistory(page, 1);
    expect(edited.nursing[0].weaning).toMatchObject(next);
    await openCard();
    await current.locator('.tl-delete').click();
    await expect(modal.locator('#nh-delete')).toHaveAttribute('aria-pressed', 'true');
    await submitHistory(page);
    await expectDurableCount(page, 2);
    const deleted = await reloadedHistory(page, 2);
    expect(deleted.nursing[0].weaning).toBeNull();
    expect(deleted.queue.map(op => op.type)).toEqual(['changeNursingWeaning', 'changeNursingWeaning']);
    expect(deleted.queue[1].args).toMatchObject(['902', '2026-12-01', next, null]);
    await openCard();
    await expect(current).toHaveCount(0);
    await expect(page.locator('#card-result .tl-item')).toContainText(older.date);
    await showNursing(page);
  } finally { await context.close(); }
});

async function enterMatingWithMetadata(page) {
  await page.locator('#card-900 .btn-mate').click();
  await page.locator('#status-date').fill(recordDate);
  await page.locator('#status-maker-chips').getByRole('button', { name: 'ハイポーデュロック', exact: true }).click();
  await page.locator('#status-semen-chips button[data-age="1"]').click();
  await page.locator('#status-modal .submit-btn').click();
  await expect(page.locator('#status-modal')).toBeHidden();
  await expectDurableCount(page, 1);
  return page.evaluate(() => OfflineSync.loadQueue()[0].id);
}

function expectedMatingPayload(id) {
  return { id, type: 'recordMating', args: ['900', recordDate],
    semenMaker: 'ハイポーデュロック', semenCollectionDate: '2026-12-10', semenAgeDays: 1 };
}

async function fulfillMock(route, delivered) {
  const url = new URL(route.request().url());
  const method = url.searchParams.get('method');
  let result;
  if (method === 'ping') {
    result = { reachable: true, authenticated: true, status: 'online', protocolVersion: 2 };
  } else if (method === 'executeQueuedOperation') {
    delivered.push(JSON.parse(url.searchParams.get('payload'))[0]);
    result = { success: true };
  } else {
    result = snapshot;
  }
  const response = { requestId: url.searchParams.get('requestId'), ok: true, result };
  const json = url.searchParams.get('transport') === 'json';
  await route.fulfill({ contentType: json ? 'application/json' : 'application/javascript',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: json ? JSON.stringify(response) : 'PwaJsonp.handle(' + JSON.stringify(response) + ');' });
}

test('画面を開いたまま通信復旧するとメーカー・採取日・日齢が同じ操作IDでサーバーへ届く', async ({ browser }) => {
  const { context, page } = await openOffline(browser, 'block');
  try {
    const id = await enterMatingWithMetadata(page);
    const delivered = [];
    await context.route('**/mock-backend**', route => fulfillMock(route, delivered));
    await context.setOffline(false);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      window.dispatchEvent(new Event('online'));
    });
    await expect(page.locator('#sync-status')).toHaveText('同期済');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject(expectedMatingPayload(id));
    expect(delivered[0]).not.toHaveProperty('localPatch');
    expect((await durableState(page)).queue).toEqual([]);
  } finally { await context.close(); }
});

test('全画面を閉じてもBackground Syncがメーカー・採取日・日齢を失わず送信する', async () => {
  // A fresh normal profile permits Chrome's real Background Sync event, unlike incognito.
  const tempRoot = path.resolve(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(tempRoot, 'kibi-v165-background-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, { headless: true,
      channel: process.env.PLAYWRIGHT_CHANNEL || 'chromium',
      ignoreDefaultArgs: ['--disable-background-networking'] });
    await context.grantPermissions(['background-sync'], { origin: new URL(appUrl).origin });
    await context.addInitScript(({ namespace, snapshot }) => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      if (localStorage.getItem(namespace + ':kibi-worker-fixture')) return;
      localStorage.setItem(namespace + ':auth-token', 'fixture-token');
      localStorage.setItem(namespace + ':data-snapshot', JSON.stringify(snapshot));
      localStorage.setItem(namespace + ':kibi-worker-fixture', '1');
    }, { namespace, snapshot });
    const cdp = await context.newCDPSession(context.pages()[0]);
    let registrationId;
    cdp.on('ServiceWorker.workerRegistrationUpdated', event => {
      for (const registration of event.registrations) {
        if (registration.scopeURL === appUrl) registrationId = registration.registrationId;
      }
    });
    await cdp.send('ServiceWorker.enable');
    let networkAvailable = false;
    const delivered = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort('internetdisconnected');
      if (url.pathname === '/mock-backend') {
        return networkAvailable ? fulfillMock(route, delivered) : route.abort('internetdisconnected');
      }
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(appUrl);
    await expect(page.locator('#card-900')).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready);
    const worker = context.serviceWorkers()[0];
    const id = await enterMatingWithMetadata(page);
    await expect.poll(() => registrationId).toBeTruthy();
    await page.close();
    await worker.evaluate(async () => { if (backgroundSyncRunning) await backgroundSyncRunning.catch(() => {}); });
    networkAvailable = true;
    await cdp.send('ServiceWorker.dispatchSyncEvent', { origin: new URL(appUrl).origin, registrationId,
      tag: 'okayama-pending-operations', lastChance: false });
    await expect.poll(() => delivered.length).toBe(1);
    expect(delivered[0]).toMatchObject(expectedMatingPayload(id));
    expect(delivered[0]).not.toHaveProperty('localPatch');
    const saved = await worker.evaluate(async () => {
      if (backgroundSyncRunning) await backgroundSyncRunning.catch(() => {});
      return { windows: (await self.clients.matchAll({ type: 'window' })).length,
        queue: await PwaSyncStore.getOperations(), acknowledged: await PwaSyncStore.consumeAcknowledgements() };
    });
    expect(saved.windows).toBe(0);
    expect(saved.queue).toEqual([]);
    expect(saved.acknowledged).toContain(id);
  } finally {
    if (context) await context.close();
    const resolved = path.resolve(profile);
    if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith('kibi-v165-background-')) {
      throw new Error('Unexpected temporary browser profile path');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});


test('廃用は番号・変更日・その他理由を確認し、取消と保存失敗では入力を保持する', async ({ browser }) => {
  const { context, page } = await openOffline(browser);
  try {
    await page.locator('[data-page="location"]').click();
    await page.locator('#location-list .list-item').filter({ hasText: 'No.900' }).click();
    await page.locator('#loc-action-sheet').getByRole('button', { name: '廃用', exact: true }).click();
    expect(await page.locator('#retirement-reason option').allTextContents()).toEqual(['老産','突然死','四肢故障','成績不良','子豚を噛み殺す','その他']);
    await page.locator('#retirement-date').fill('2026-12-01');
    await page.locator('#retirement-reason').selectOption('その他');
    await expect(page.locator('#retirement-other')).toBeVisible();
    await expect(page.locator('#retirement-other')).toHaveAttribute('maxlength','200');
    await page.locator('#retirement-other').fill('食欲低下');
    const messages = [];
    page.once('dialog', dialog => { messages.push(dialog.message()); return dialog.dismiss(); });
    await page.locator('#retirement-submit').click();
    await expect(page.locator('#retirement-modal')).toBeVisible();
    expect((await durableState(page)).queue).toHaveLength(0);
    expect(messages[0]).toContain('No.900'); expect(messages[0]).toContain('2026-12-01'); expect(messages[0]).toContain('食欲低下');
    await page.evaluate(() => { window.savedRetirementEnqueue = OfflineSync.enqueueDurably; OfflineSync.enqueueDurably = async () => null; });
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#retirement-submit').click();
    await expect(page.locator('#retirement-modal')).toBeVisible();
    await expect(page.locator('#retirement-other')).toHaveValue('食欲低下');
    expect((await durableState(page)).locations.map(s => s.sowNo)).toContain('900');
    await page.evaluate(() => { OfflineSync.enqueueDurably = window.savedRetirementEnqueue; });
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#retirement-submit').click();
    await expectDurableCount(page,1);
    await expect(page.locator('#retirement-modal')).not.toBeVisible();
    expect((await durableState(page)).queue[0].args).toEqual(['900','廃用（その他：食欲低下）','2026-12-01']);
  } finally { await context.close(); }
});
