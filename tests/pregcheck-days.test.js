const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture, day, plain } = require('./helpers/farm-fixture.cjs');

// The offline farm fixture uses 2026-12-11 as today.
test('妊鑑は最終種付から20日目に開始し、判定済みと分娩済みを除外する', () => {
  const { api } = fixture();
  const row = (sowNo, latestMatingDate, data) => ({ sowNo, penNo: sowNo, latestMatingDate, ...data });
  const rows = [
    row('1', '2026-11-22'), // 19日
    row('2', '2026-11-21', { reheatDoneDate: '2026-12-09' }),
    row('3', '2026-11-18', { pregnancyDoneDate: '2026-12-09' }),
    row('4', '2026-11-19', { emptyDate: '2026-12-10', matingStatus: '空胎' }),
    row('5', '2026-11-20', { emptyDate: '2026-12-10', matingStatus: '流産' }),
    row('6', '2026-09-01', { latestFarrowingDate: '2026-12-05' }),
    row('7', '2026-11-20', { pregnancyDoneDate: '2026-08-02', emptyDate: '2026-10-01' }),
    row('8', '2026-07-13'), // 151日
    row('9', '2026-07-14') // 150日
  ];
  const result = api.buildPregnancyCheckListFromCurrent_(rows);
  assert.deepEqual(plain(result.map(r => [r.sowNo, r.days])), [['2', 20], ['7', 21], ['9', 150]]);
  const legacy = api.buildPregnancyCheckList_({ latestPen: {}, latestStatus: {} }, { 1: '2026-11-22', 2: '2026-11-21' });
  assert.deepEqual(plain(legacy.map(r => [r.sowNo, r.days])), [['2', 20]]);
});

test('サーバーで過去分や同じ日の種付が後から届いても、最新日とその判定を巻き戻さない', () => {
  const env = fixture();
  const sn = 'TEST-B';
  env.sheets['種付'].rows.push([sn, day('2026-11-13')]);
  env.sheets['繁殖管理'].rows.push([day('2026-12-09'), sn, '', '', '妊娠鑑定済']);
  env.api.ensureCurrentStatusSheet_(env.ss);
  const current = () => env.api.getCurrentStatusRows_(env.ss).find(r => r.sowNo === sn);
  const before = plain(current());
  for (const date of ['2026-11-11', '2026-11-13']) {
    assert.equal(env.send('recordMating', [sn, date]).result.success, true);
    assert.equal(env.api.toDateString(env.sheets['種付'].rows.at(-1)[1]), date);
    assert.deepEqual(plain(current()), before);
    assert.equal(env.api.getLatestMatingMap_()[sn], '2026-11-13');
  }
  // 未入力の追い種付を後から足した場合、起算日だけが進む。
  assert.equal(env.send('recordMating', [sn, '2026-11-14']).result.success, true);
  assert.equal(current().latestMatingDate, '2026-11-14');
  assert.equal(current().pregnancyDoneDate, '2026-12-09');
  assert.equal(current().matingStatus, '妊娠鑑定済');
  assert.equal(env.api.buildPregnancyCheckListFromCurrent_([current()]).length, 0);
});

test('空胎後の過去分追記は判定を保持し、後日の再種付だけが新しい周期を始める', () => {
  const env = fixture();
  const sn = 'TEST-B';
  env.sheets['種付'].rows.push([sn, day('2026-11-13')]);
  env.sheets['繁殖管理'].rows.push([day('2026-12-09'), sn, '', '', '空胎']);
  env.api.ensureCurrentStatusSheet_(env.ss);
  const current = () => env.api.getCurrentStatusRows_(env.ss).find(r => r.sowNo === sn);
  assert.equal(env.send('recordMating', [sn, '2026-11-14']).result.success, true);
  assert.equal(current().emptyDate, '2026-12-09');
  assert.equal(current().matingStatus, '空胎');
  assert.equal(env.send('recordMating', [sn, '2026-12-10']).result.success, true);
  assert.equal(current().latestMatingDate, '2026-12-10');
  assert.equal(current().emptyDate, '');
  assert.equal(current().matingStatus, '通常');
});

function client() {
  const root = path.resolve(__dirname, '..');
  const container = { value: '2026-12-11' };
  const c = vm.createContext({
    document: { getElementById: () => container }, setTimeout() {},
    App: { today: () => '2026-12-11', toast() {}, hideModal() {} },
    PenTask: { refreshTargetsLocal() {} }, PostMating: { list: [] }, ReheatCheck: { list: [] },
    OfflineSync: { queue: [], enqueueDurably(type, args, handlers) {
      this.queue.push({ type, args });
      handlers.applyLocal();
      return true;
    } }
  });
  for (const file of ['js_pregcheck.js', 'js_breeding.js', 'js_sow.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), c, { filename: file });
  }
  c.Breeding.render = () => {};
  for (const sowNo of ['10', '11']) {
    c.SowLocation.list.push({ sowNo, latestMatingDate: '2026-11-15' });
    c.PregCheck.list.push({ sowNo, mateDate: '2026-11-15', days: 26, penNo: '1' });
    c.ReheatCheck.list.push({ sowNo, mateDate: '2026-11-15' });
  }
  return { c, container };
}

test('再種付で前回の妊鑑が残らず、過去分を追加しても新しい周期を巻き戻さない', () => {
  const { c, container } = client();
  c.Mating.applyLocal(10, '2026-11-10');
  assert.equal(c.PregCheck.list[0].mateDate, '2026-11-15');
  c.Mating.applyLocal(10, '2026-11-21');
  c.PregCheck.render();
  assert.match(container.innerHTML, /最終種付から20日以上/);
  assert.match(container.innerHTML, /種付20日目（2026-11-21）/);
  c.Mating.applyLocal(10, '2026-11-22');
  assert.deepEqual(plain(c.PregCheck.list.map(r => r.sowNo)), ['11']);
  assert.equal(c.ReheatCheck.list.length, 2, '19日目は再発チェックの対象');
  c.Mating.applyLocal(10, '2026-12-11');
  assert.deepEqual(plain(c.ReheatCheck.list.map(r => r.sowNo)), ['11']);
});

test('端末で判定済みの種付日を追記しても、結果が消えない', async () => {
  const { c } = client();
  await c.PregCheck.confirm('10', '妊娠鑑定済');
  c.Mating.applyLocal('10', '2026-11-15');
  assert.equal(c.SowLocation.findSow(10).status, '妊娠鑑定済');
  c.Mating.applyLocal('10', '2026-11-16');
  assert.equal(c.SowLocation.findSow(10).latestMatingDate, '2026-11-16');
  assert.equal(c.SowLocation.findSow(10).status, '妊娠鑑定済');
});

test('妊鑑タブでも繁殖タブでも判定後は二つの一覧から外し、空胎は再種付け対象に戻す', async () => {
  for (const route of ['合格', '空胎', '繁殖の妊娠鑑定']) {
    const { c } = client();
    const status = route === '空胎' ? '空胎' : '妊娠鑑定済';
    if (route === '繁殖の妊娠鑑定') {
      c.Breeding.pendingAction = { type: 'status', sowNo: 10, status };
      await c.Breeding.confirmStatus();
    } else await c.PregCheck.confirm(10, status);
    for (const owner of [c.PregCheck, c.ReheatCheck]) {
      assert.deepEqual(plain(owner.list.map(r => r.sowNo)), ['11']);
    }
    assert.equal(c.SowLocation.findSow(10).status, status);
    assert.equal(c.Breeding.list.length, status === '空胎' ? 1 : 0);
    await c.PregCheck.confirm(10, status);
    assert.equal(c.OfflineSync.queue.length, 1);
  }
});
