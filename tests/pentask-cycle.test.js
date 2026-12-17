const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const copy = value => JSON.parse(JSON.stringify(value));
class FarmDate extends Date { constructor(...args) { super(...(args.length ? args : ['2026-12-11T12:00:00+09:00'])); } }
const day = value => new FarmDate(value + 'T00:00:00+09:00');
const iso = date => new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 10);
const master = [
  ['分娩舎', '子豚作業', '3', '1', 'true'],
  ['繁殖舎', 'ワクチン1', '79', '2', 'true'],
  ['繁殖舎', 'ワクチン2', '93', '3', 'true']
];
function backend() {
  const c = vm.createContext({ Date: FarmDate, toDateString: iso,
    daysBetween: (a, b) => Math.round((b - a) / 86400000),
    isRetiredSow_: (statuses, id) => /^(廃用|死亡)$/.test(statuses[id]?.status || '') });
  vm.runInContext(fs.readFileSync(path.join(root, 'apps-script-project/api_pentask.js'), 'utf8'), c);
  const ss = { getSheetByName: name => name === '作業マスタ' ? {
    getLastRow: () => master.length + 1, getRange: () => ({ getDisplayValues: () => master })
  } : null };
  return { c, ss };
}
const location = (sowNo, penNo, area, latestMatingDate, latestFarrowingDate = '', status = '') =>
  ({ sowNo, penNo, area, latestMoveDate: '2026-12-07', latestMatingDate, latestFarrowingDate, status });
const farm = () => [
  location('70', '1005', '分娩舎', '2026-08-26'),
  location('33', '1004', '分娩舎', '2026-08-24', '2026-07-31'),
  location('60', '1006', '分娩舎', '2026-08-26', '2026-07-05'),
  location('71', '1002', '分娩舎', '2026-08-05', '2026-11-27'),
  location('41', '38', '繁殖舎', '2026-10-21', '2026-06-24', '空胎'),
  location('69', '6', '繁殖舎', '2026-10-13', '2026-09-13', '流産'),
  location('38', '42', '繁殖舎', '2026-09-01', '2026-08-17')
];
function serverList(rows) {
  const { c, ss } = backend();
  const parsed = { latestPen: {}, latestStatus: {}, currentRows: rows };
  const mating = {}, farrow = {};
  rows.forEach(r => {
    parsed.latestPen[r.sowNo] = { penNo: r.penNo, area: r.area, date: day(r.latestMoveDate) };
    parsed.latestStatus[r.sowNo] = { status: r.status };
    mating[r.sowNo] = r.latestMatingDate; farrow[r.sowNo] = r.latestFarrowingDate;
  });
  return copy(c.buildPenTaskList_(ss, parsed, farrow, mating));
}
function frontend(rows = farm()) {
  const elements = new Map(), notices = [], shown = [], nursing = new Map();
  const element = id => { if (!elements.has(id)) elements.set(id, { innerHTML: '', textContent: '', value: '' }); return elements.get(id); };
  const c = vm.createContext({ console, Date: FarmDate, document: { getElementById: element },
    App: { today: () => '2026-12-11', setDateDefault() {}, showModal: id => shown.push(id), hideModal() {}, toast: s => notices.push(s) },
    Nursing: { findItem: id => nursing.get(String(id)) } });
  vm.runInContext(fs.readFileSync(path.join(root, 'js_pentask.js'), 'utf8'), c);
  vm.runInContext(fs.readFileSync(path.join(root, 'js_sow.js'), 'utf8'), c);
  c.SowLocation.list = rows;
  c.PenTask.farrowingTaskTypes = ['子豚作業']; c.PenTask.breedingTaskTypes = ['ワクチン1', 'ワクチン2'];
  c.PenTask.dueDays = { '子豚作業': 3, 'ワクチン1': 79, 'ワクチン2': 93 };
  return { c, nursing, notices, shown, element };
}

test('piglet tasks require actual farrowing in the current mating cycle; move and estimated due dates never create ages', () => {
  const rows = farm();
  const actual = serverList(rows);
  assert.deepEqual(actual.map(r => r.penNo), ['1002', '42']);
  assert.equal(actual[0].startDate, '2026-11-27');
  assert.equal(actual[0].startSource, 'farrow');
  assert.equal(actual[0].ageDays, 14);
  assert.equal(actual[0].tasks['子豚作業'].state, 'overdue');
  // Even once an expected due date has passed, an unrecorded birth stays unrecorded.
  rows[0].latestMatingDate = '2026-08-01';
  assert.equal(serverList(rows).some(r => r.penNo === '1005'), false);
  rows[1].latestFarrowingDate = '2026-12-11';
  const born = serverList(rows).find(r => r.penNo === '1004');
  assert.equal(born.ageDays, 0);
  assert.equal(born.tasks['子豚作業'].state, 'pending');
});

test('breeding task deadlines continue to use mating dates and the configured master days', () => {
  const row = serverList(farm()).find(r => r.penNo === '42');
  assert.equal(row.startDate, '2026-09-01');
  assert.equal(row.ageDays, 101);
  assert.equal(row.tasks['ワクチン1'].dueDay, 79);
  assert.equal(row.tasks['ワクチン2'].dueDay, 93);
  assert.equal(row.tasks['ワクチン2'].state, 'overdue');
});

test('offline targets match server targets and remove old estimated/move-based cached rows', () => {
  const env = frontend();
  env.c.PenTask.list = [{ penNo: '1005', areaType: 'farrowing', sows: ['70'], startSource: 'move', startDate: '2026-12-07', ageDays: 4, tasks: {}, taskTypes: ['子豚作業'] }];
  env.c.PenTask.refreshTargetsLocal();
  assert.deepEqual(copy(env.c.PenTask.list), serverList(farm()));
  env.c.SowLocation.actionSowNo = '70';
  env.c.SowLocation.actionPenTask();
  assert.equal(env.shown.length, 0);
  assert.match(env.notices.at(-1), /今回の分娩記録/);
});

test('offline movement cannot assign piglet tasks to an unborn sow; an actual local birth enables them', () => {
  const env = frontend([location('70', '1005', '分娩舎', '2026-08-26')]);
  env.c.PenTask.moveSowLocal('70', '1005', '分娩舎', '2026-12-07', env.c.SowLocation.list[0]);
  assert.equal(env.c.PenTask.list.length, 0);
  env.nursing.set('70', { farrowDate: '2026-12-10' });
  env.c.PenTask.refreshTargetsLocal();
  const row = env.c.PenTask.findPen('1005');
  assert.equal(row.startDate, '2026-12-10');
  assert.equal(row.ageDays, 1);
  assert.equal(row.tasks['子豚作業'].state, 'pending');
  row.tasks['子豚作業'] = { date: '2026-12-10', state: 'done', dueDay: 3 };
  env.c.PenTask.refreshTargetsLocal();
  assert.equal(env.c.PenTask.findPen('1005').tasks['子豚作業'].state, 'done');
  env.c.SowLocation.actionSowNo = '70';
  env.c.SowLocation.actionPenTask();
  assert.deepEqual(env.shown, ['pentask-modal']);
});

test('piglet tasks use actual age, hide advance notices for the two post-weaning vaccines and mark due tasks with crosses', () => {
  const env = frontend([location('71', '1002', '分娩舎', '2026-08-05', '2026-11-27')]);
  const task = env.c.PenTask;
  task.setMaster({ farrowingTypes: ['去勢', '豚熱', '離乳後サーコ', '離乳後丹毒生', 'ワクチン未設定'],
    breedingTypes: [], days: { 去勢: 7, 豚熱: 3, 離乳後サーコ: 21, 離乳後丹毒生: 21, ワクチン未設定: 0 } });
  task.refreshTargetsLocal();
  const pen = task.findPen('1002');
  assert.equal(pen.ageDays, 14);
  const before = copy(pen);
  for (const type of ['離乳後サーコ', '離乳後丹毒生']) {
    assert.deepEqual(copy(task.taskDisplay(pen, type)), { state: 'pending', label: '－' });
  }
  assert.equal(task.taskDisplay(pen, '去勢').label, '×');
  assert.equal(task.taskDisplay(pen, '豚熱').label, '×');
  assert.equal(task.taskDisplay(pen, 'ワクチン未設定').state, 'pending');
  assert.deepEqual(copy(pen), before);
  env.c.App.today = () => '2026-11-27';
  task.refreshTargetsLocal();
  const newborn = task.findPen('1002');
  assert.equal(task.taskDisplay(newborn, '去勢').label, 'あと7日');
  assert.equal(task.taskDisplay(newborn, '豚熱').label, 'あと3日');
  for (const [name, due] of [['去勢', 7], ['豚熱', 3], ['離乳後サーコ', 21], ['離乳後丹毒生', 21]]) {
    for (let days = 1; days <= Math.min(7, due); days++) {
      assert.equal(task.taskDisplay({ ...newborn, ageDays: due - days }, name).label,
        name.startsWith('離乳後') ? '－' : 'あと' + days + '日');
    }
    assert.deepEqual(copy(task.taskDisplay({ ...newborn, ageDays: due }, name)), { state: 'today', label: '×' });
    assert.deepEqual(copy(task.taskDisplay({ ...newborn, ageDays: due + 1 }, name)), { state: 'overdue', label: '×' });
    newborn.tasks[name] = { state: 'done', date: '2026-12-01', dueDay: due };
    assert.equal(task.taskDisplay({ ...newborn, ageDays: due + 1 }, name).label, '12-01');
  }
});
