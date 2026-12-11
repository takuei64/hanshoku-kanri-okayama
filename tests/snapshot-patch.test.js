const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const context = {};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js_snapshot.js'), 'utf8'), context);
const patcher = context.SnapshotPatch;
const plain = value => JSON.parse(JSON.stringify(value));
const copy = plain;
function initial() {
  return {
    locationList: [{ sowNo: 'A', penNo: '1', area: '繁殖舎', latestMoveDate: '2026-10-01' }, { sowNo: 'B', penNo: '2', area: '繁殖舎' }],
    morningList: [{ sowNo: 'A', penNo: '1', btHistory: [{ date: '2026-10-08', bt: 38 }] }],
    penTaskList: [{ penNo: '1', sows: ['A'], tasks: { vaccine: { state: 'pending', date: '' } } }],
    accidentList: []
  };
}

test('independent tabs moving different sows merge; repeating a durable patch is idempotent', () => {
  const base = initial(), a = copy(base), b = copy(base);
  a.locationList[0].penNo = '3';
  a.locationList[0].latestMoveDate = '2026-10-09';
  b.locationList[1].penNo = '4';
  const p1 = patcher.diff(base, a), p2 = patcher.diff(base, b);
  const latest = patcher.apply(patcher.apply(base, p1, 'move-A'), p2, 'move-B');
  assert.deepEqual(plain(latest.locationList.map(row => row.penNo)), ['3', '4']);
  assert.deepEqual(plain(patcher.apply(latest, p1, 'move-A')), plain(latest));
});

test('concurrent BT additions preserve both entries, even for identical values on the same day', () => {
  const base = initial(), after = copy(base);
  after.morningList[0].btHistory.unshift({ date: '2026-10-09', bt: 39 });
  const patch = patcher.diff(base, after);
  let latest = patcher.apply(base, patch, 'BT-one');
  latest = patcher.apply(latest, patch, 'BT-two');
  assert.equal(latest.morningList[0].btHistory.length, 3);
  assert.equal(latest.morningList[0].btHistory.filter(row => row.bt === 39).length, 2);
  assert.equal(patcher.apply(latest, patch, 'BT-two').morningList[0].btHistory.length, 3);
});

test('a correction only removes its original BT occurrence and preserves another tab new reading', () => {
  const base = initial(), corrected = copy(base), latest = copy(base);
  corrected.morningList[0].btHistory[0].bt = 37;
  latest.morningList[0].btHistory.unshift({ date: '2026-10-09', bt: 39 });
  const result = patcher.apply(latest, patcher.diff(base, corrected), 'correction');
  assert.deepEqual(plain(result.morningList[0].btHistory.map(row => row.bt)), [39, 37]);
});

test('concurrent retirement is not undone by a stale field edit', () => {
  const base = initial(), edit = copy(base), retired = copy(base);
  edit.locationList[0].penNo = '9';
  retired.locationList.shift();
  const result = patcher.apply(retired, patcher.diff(base, edit), 'stale-move');
  assert.deepEqual(plain(result.locationList.map(row => row.sowNo)), ['B']);
});

test('pen membership and task edits merge without replacing the other tab task result', () => {
  const base = initial(), moved = copy(base), vaccinated = copy(base);
  moved.penTaskList[0].sows.push('B');
  vaccinated.penTaskList[0].tasks.vaccine = { state: 'done', date: '2026-10-09' };
  const result = patcher.apply(patcher.apply(base, patcher.diff(base, vaccinated), 'task'), patcher.diff(base, moved), 'move');
  assert.deepEqual(plain(result.penTaskList[0].sows), ['A', 'B']);
  assert.equal(result.penTaskList[0].tasks.vaccine.state, 'done');
  const again = patcher.apply(result, patcher.diff(base, moved), 'another-move');
  assert.deepEqual(plain(again.penTaskList[0].sows), ['A', 'B']);
});

test('accident rows remain separate records, including same sow and same date', () => {
  const base = initial(), after = copy(base);
  after.accidentList.push({ sowNo: 'A', date: '2026-10-09', count: 1 });
  let result = patcher.apply(base, patcher.diff(base, after), 'accident-one');
  result = patcher.apply(result, patcher.diff(base, after), 'accident-two');
  assert.equal(result.accidentList.length, 2);
});

test('nested card timeline correction preserves concurrent entries and ignores applied-ID metadata in diff', () => {
  const base = { sowCards: { A: { timeline: [{ date: '2026-10-08', event: '種付' }] } }, __offlineApplied: ['older'] };
  const after = copy(base), latest = copy(base);
  after.sowCards.A.timeline[0].date = '2026-10-09';
  after.__offlineApplied.push('ignored');
  latest.sowCards.A.timeline.push({ date: '2026-10-10', event: '繁殖管理' });
  const result = patcher.apply(latest, patcher.diff(base, after), 'edit');
  assert.deepEqual(plain(result.sowCards.A.timeline.map(row => row.date)).sort(), ['2026-10-09', '2026-10-10']);
  assert.deepEqual(plain(result.__offlineApplied), ['older', 'edit']);
});

test('patches are JSON serializable, do not mutate inputs, and preserve falsy field values', () => {
  const base = { locationList: [{ sowNo: 'A', penNo: '1', count: 2, pending: true, note: 'old' }] };
  const after = { locationList: [{ sowNo: 'A', penNo: '1', count: 0, pending: false, note: '' }] };
  const baseline = JSON.stringify(base);
  const patch = plain(patcher.diff(base, after));
  const result = patcher.apply(base, patch);
  assert.deepEqual(plain(result), after);
  assert.equal(JSON.stringify(base), baseline);
});

function nursingSnapshot() {
  return { nursingList: [
    { sowNo: 'A', farrowDate: '2026-12-01', liveBorn: 11, groupCount: 10, fosterIn: 1, fosterOut: 0, deaths: 2, currentCount: 9, events: [], weaning: null },
    { sowNo: 'B', farrowDate: '2026-12-02', liveBorn: 12, groupCount: null, fosterIn: 0, fosterOut: 0, deaths: 0, currentCount: 12, events: [], weaning: null }
  ], accidentList: [] };
}
function addNursingDeath(state, index, count) {
  const item = state.nursingList[index];
  item.deaths += count; item.currentCount -= count;
  item.events.unshift({ date: '2026-12-11', kind: '死亡', count, cause: '圧死', memo: '' });
  state.accidentList.push({ sowNo: item.sowNo, date: '2026-12-11', count });
}

test('concurrent identical nursing deaths retain both counts/events after JSON reload and repeated operation replay', () => {
  const base = nursingSnapshot(), after = copy(base);
  addNursingDeath(after, 0, 1);
  const patch = plain(patcher.diff(base, after));
  let result = plain(patcher.apply(base, patch, 'death-A1'));
  result = plain(patcher.apply(result, patch, 'death-A2'));
  assert.equal(result.nursingList[0].deaths, 4); assert.equal(result.nursingList[0].currentCount, 7);
  assert.equal(result.nursingList[0].events.length, 2); assert.equal(result.accidentList.length, 2);
  assert.deepEqual(result.nursingList[1], base.nursingList[1]);
  const reloaded = plain(result);
  result = plain(patcher.apply(patcher.apply(reloaded, patch, 'death-A1'), patch, 'death-A2'));
  assert.deepEqual(result, reloaded);
});

test('concurrent group change, foster additions and deaths derive nursing headcount from merged totals in either order', () => {
  const base = nursingSnapshot(), group = copy(base), deaths = copy(base), foster = copy(base);
  group.nursingList[0].groupCount = 8; group.nursingList[0].currentCount = 7;
  addNursingDeath(deaths, 0, 2);
  foster.nursingList[0].fosterIn += 3; foster.nursingList[0].currentCount += 3;
  foster.nursingList[0].events.push({ date: '2026-12-11', kind: '里子入', count: 3 });
  const patches = [group, deaths, foster].map(after => plain(patcher.diff(base, after)));
  for (const order of [[0, 1, 2], [2, 1, 0]]) {
    let result = copy(base);
    order.forEach(i => { result = plain(patcher.apply(result, patches[i], 'input-' + i)); });
    const item = result.nursingList[0];
    assert.equal(item.groupCount, 8); assert.equal(item.fosterIn, 4); assert.equal(item.deaths, 4); assert.equal(item.currentCount, 8);
    assert.equal(item.events.length, 2);
  }
});

test('stale nursing input cannot change a new farrowing cycle, while another sow and accident history remain intact', () => {
  const base = nursingSnapshot(), staleA = copy(base), inputB = copy(base), nextCycle = copy(base);
  addNursingDeath(staleA, 0, 1); addNursingDeath(inputB, 1, 2);
  nextCycle.nursingList[0] = { sowNo: 'A', farrowDate: '2026-12-10', liveBorn: 14, groupCount: null, fosterIn: 0, fosterOut: 0, deaths: 0, currentCount: 14, events: [], weaning: null };
  let result = patcher.apply(base, patcher.diff(base, nextCycle), 'new-cycle');
  result = patcher.apply(result, patcher.diff(base, staleA), 'old-cycle-death');
  result = plain(patcher.apply(result, patcher.diff(base, inputB), 'sow-B-death'));
  assert.deepEqual(result.nursingList[0], nextCycle.nursingList[0]);
  assert.equal(result.nursingList[1].deaths, 2); assert.equal(result.nursingList[1].currentCount, 10);
  assert.equal(result.accidentList.length, 2);
});

test('nursing weaning totals are replacements, while accumulated deaths continue to use additions', () => {
  const base = nursingSnapshot(), death = copy(base), weaning = copy(base);
  base.nursingList[0].weaning = { date: '2026-12-10', weaned: 8, deaths: 2, memo: '' };
  death.nursingList[0].weaning = copy(base.nursingList[0].weaning);
  weaning.nursingList[0].weaning = { date: '2026-12-11', weaned: 7, deaths: 3, memo: 'corrected' };
  addNursingDeath(death, 0, 1);
  const result = plain(patcher.apply(patcher.apply(base, patcher.diff(base, death), 'death'), patcher.diff(base, weaning), 'weaning-edit'));
  assert.equal(result.nursingList[0].deaths, 3);
  assert.deepEqual(result.nursingList[0].weaning, weaning.nursingList[0].weaning);
  assert.equal(result.nursingList[0].currentCount, 8);
});
