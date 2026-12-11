const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture, day, plain } = require('./helpers/farm-fixture.cjs');

const event = (kind, count, date = '2026-12-11', birth = '2026-12-01') =>
  ['TEST-A', birth, date, kind, count, kind === '死亡' ? '圧死' : '', '', ''];
const wean = (date = '2026-12-11', birth = '2026-12-01') => ['TEST-A', date, 9, 1, 'memo', birth];
const savedWeanings = env => env.sheets['離乳'].rows.filter(row => row[0] === 'TEST-A');
const businessWrites = env => env.writes.filter(write => write.name !== 'アプリ同期履歴' && write.inserted !== 'アプリ同期履歴');

test('both old and cycle-aware queued weanings reject a date before the first birth without business writes', () => {
  for (const args of [wean('2026-11-30'), wean('2026-11-30').slice(0, 5)]) {
    const env = fixture(), before = plain(env.sheets['離乳'].rows);
    const { result } = env.send('recordNursingWeaning', args);
    assert.equal(result.success, false);
    assert.equal(result.errorKind, 'permanent', result.error);
    assert.equal(result.retryable, false);
    assert.deepEqual(plain(env.sheets['離乳'].rows), before);
    assert.equal(businessWrites(env).length, 0);
  }
});

test('weaning checks the selected birth even when an older birth would otherwise match the date', () => {
  const env = fixture();
  env.sheets['分娩'].rows.push(['TEST-A', day('2026-07-01'), 11, 1, 'prior cycle']);
  const { result } = env.send('recordNursingWeaning', wean('2026-11-30'));
  assert.equal(result.success, false);
  assert.equal(result.errorKind, 'permanent');
  assert.equal(savedWeanings(env).length, 0);
  assert.equal(businessWrites(env).length, 0);
});

test('a changed or newer birth rejects a stale queued weaning, while genuine historical queues remain valid', () => {
  const env = fixture();
  env.sheets['分娩'].rows.push(['TEST-A', day('2026-12-10'), 13, 1, 'next cycle']);
  const stale = env.send('recordNursingWeaning', wean()).result;
  assert.equal(stale.success, false);
  assert.equal(stale.errorKind, 'permanent');
  assert.equal(savedWeanings(env).length, 0);
  const oldQueue = env.send('recordNursingWeaning', wean('2026-12-09').slice(0, 5)).result;
  assert.equal(oldQueue.success, true, oldQueue.error);
  const nextCycle = env.send('recordNursingWeaning', wean('2026-12-11', '2026-12-10')).result;
  assert.equal(nextCycle.success, true, nextCycle.error);
  assert.equal(savedWeanings(env).length, 2);
});

test('different devices submitting identical weaning facts create one row and keep mother location and formulas', () => {
  const env = fixture(), locationBefore = plain(env.sheets['繁殖管理'].rows);
  const historicalBefore = plain(env.sheets['離乳'].rows[1]);
  const first = env.send('recordNursingWeaning', wean());
  const second = env.send('recordNursingWeaning', wean());
  assert.notEqual(first.operation.id, second.operation.id);
  assert.equal(first.result.success, true, first.result.error);
  assert.equal(second.result.success, true, second.result.error);
  assert.equal(second.result.alreadyRecorded, true);
  assert.equal(savedWeanings(env).length, 1);
  assert.equal(savedWeanings(env)[0][6], 'memo');
  assert.deepEqual(plain(env.sheets['繁殖管理'].rows), locationBefore);
  assert.deepEqual(plain(env.sheets['離乳'].rows[1]), historicalBefore);
  const replay = env.api.executeQueuedOperation(first.operation, 'mock-token');
  assert.equal(replay.success, true);
  assert.equal(savedWeanings(env).length, 1);
});

test('a second weaning with a different date, count, death count or memo cannot silently replace the first', () => {
  for (const [index, replacement] of [[1, '2026-12-10'], [2, 8], [3, 2], [4, 'other note']]) {
    const env = fixture();
    assert.equal(env.send('recordNursingWeaning', wean()).result.success, true);
    const before = plain(env.sheets['離乳'].rows), changed = wean();
    changed[index] = replacement;
    const result = env.send('recordNursingWeaning', changed).result;
    assert.equal(result.success, false);
    assert.equal(result.errorKind, 'permanent', result.error);
    assert.match(result.error, /登録済み/);
    assert.deepEqual(plain(env.sheets['離乳'].rows), before);
  }
});

test('legacy existing weaning rows also prevent a new independent duplicate', () => {
  const env = fixture();
  env.sheets['離乳'].rows.push(['TEST-A', day('2026-12-11'), 9, 1, '=B3+120', '=C3*0.9', 'memo']);
  const before = plain(env.sheets['離乳'].rows);
  const result = env.send('recordNursingWeaning', wean()).result;
  assert.equal(result.success, true, result.error);
  assert.equal(result.alreadyRecorded, true);
  assert.deepEqual(plain(env.sheets['離乳'].rows), before);
  assert.equal(businessWrites(env).length, 0);
});

test('the legacy combined form reuses independent weaning without changing its death count or note', () => {
  const env = fixture();
  assert.equal(env.send('recordNursingWeaning', wean()).result.success, true);
  const before = plain(env.sheets['離乳'].rows);
  const saved = env.send('recordWeaning', ['TEST-A', '2026-12-11', 9, '58']);
  assert.equal(saved.result.success, true, saved.result.error);
  assert.deepEqual(plain(env.sheets['離乳'].rows), before);
  assert.equal(env.api.getCurrentStatusRows_(env.ss).find(row => row.sowNo === 'TEST-A').penNo, '58');
  assert.equal(env.api.executeQueuedOperation(saved.operation, 'mock-token').success, true);
  assert.equal(env.sheets['繁殖管理'].rows.filter(row => row[1] === 'TEST-A' && row[4] === '離乳').length, 1);
});

test('a stale combined form cannot replace a saved weaning with another count or date', () => {
  for (const args of [['TEST-A', '2026-12-11', 8, '58'], ['TEST-A', '2026-12-10', 9, '58']]) {
    const env = fixture();
    assert.equal(env.send('recordNursingWeaning', wean()).result.success, true);
    const before = plain([env.sheets['離乳'].rows, env.sheets['繁殖管理'].rows]);
    const result = env.send('recordWeaning', args).result;
    assert.equal(result.success, false);
    assert.equal(result.errorKind, 'permanent');
    assert.deepEqual(plain([env.sheets['離乳'].rows, env.sheets['繁殖管理'].rows]), before);
  }
});

test('a combined-form movement failure never rolls back an already confirmed independent weaning', () => {
  const env = fixture();
  assert.equal(env.send('recordNursingWeaning', wean()).result.success, true);
  const before = plain(env.sheets['離乳'].rows);
  const breeding = env.sheets['繁殖管理'], originalGetRange = breeding.getRange;
  breeding.getRange = function(...args) {
    const range = originalGetRange.apply(this, args);
    if (args[0] === 4) range.setValues = () => { throw new Error('simulated movement failure'); };
    return range;
  };
  const result = env.send('recordWeaning', ['TEST-A', '2026-12-11', 9, '58']).result;
  assert.equal(result.success, false);
  assert.deepEqual(plain(env.sheets['離乳'].rows), before);
  assert.equal(env.api.getCurrentStatusRows_(env.ss).find(row => row.sowNo === 'TEST-A').penNo, '1001');
});

test('death and foster-out reject excess counts before either nursing or accident storage is changed', () => {
  for (const kind of ['死亡', '里子出']) {
    const env = fixture(), before = plain(env.sheets['ほ育事故'].rows);
    const { result } = env.send('recordNursingEvent', event(kind, 11));
    assert.equal(result.success, false);
    assert.equal(result.errorKind, 'permanent', result.error);
    assert.match(result.error, /残り10頭/);
    assert.equal(env.sheets['哺乳群編成'], undefined);
    assert.deepEqual(plain(env.sheets['ほ育事故'].rows), before);
    assert.equal(businessWrites(env).length, 0);
  }
});

test('serial device writes validate the remaining heads, and a retried operation is not counted again', () => {
  for (const kind of ['死亡', '里子出']) {
    const env = fixture();
    const first = env.send('recordNursingEvent', event(kind, 6));
    assert.equal(first.result.success, true, first.result.error);
    const replay = env.api.executeQueuedOperation(first.operation, 'mock-token');
    assert.equal(replay.success, true, replay.error);
    assert.equal(env.sheets['哺乳群編成'].rows.length, 2);
    const excess = env.send('recordNursingEvent', event(kind, 5)).result;
    assert.equal(excess.success, false);
    assert.match(excess.error, /残り4頭/);
    const exact = env.send('recordNursingEvent', event(kind, 4)).result;
    assert.equal(exact.success, true, exact.error);
    assert.equal(env.sheets['哺乳群編成'].rows.length, 3);
    const summary = env.api.getInitialData('mock-token').nursingList.find(row => row.sowNo === 'TEST-A');
    assert.equal(summary.currentCount, 0);
    assert.equal(summary[kind === '死亡' ? 'deaths' : 'fosterOut'], 10);
  }
});

test('count validation includes legacy deaths but only counts each mirrored death once', () => {
  const env = fixture();
  env.sheets['ほ育事故'].rows.push(['TEST-A', day('2026-12-02'), 2]);
  assert.equal(env.send('recordNursingEvent', event('死亡', 3, '2026-12-03')).result.success, true);
  const excess = env.send('recordNursingEvent', event('里子出', 6)).result;
  assert.equal(excess.success, false);
  assert.match(excess.error, /残り5頭/);
  assert.equal(env.send('recordNursingEvent', event('里子出', 5)).result.success, true);
  const summary = env.api.getInitialData('mock-token').nursingList[0];
  assert.equal(summary.deaths, 5);
  assert.equal(summary.fosterOut, 5);
  assert.equal(summary.currentCount, 0);
});

test('the group remains the start count, so all foster and death records in that birth cycle remain in the balance', () => {
  const env = fixture();
  env.sheets['ほ育事故'].rows.push(['TEST-A', day('2026-12-02'), 2]);
  assert.equal(env.send('recordNursingEvent', event('里子入', 3, '2026-12-03')).result.success, true);
  assert.equal(env.send('recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-10', 12, '中', 'start count']).result.success, true);
  assert.equal(env.send('recordNursingEvent', event('里子出', 14)).result.success, false);
  assert.equal(env.send('recordNursingEvent', event('里子出', 13)).result.success, true);
  const summary = env.api.getInitialData('mock-token').nursingList[0];
  assert.equal(summary.groupCount, 12);
  assert.equal(summary.currentCount, 0);
});

test('historical losses outside the 45-day display window use their own cycle, excluding the next cycle', () => {
  const env = fixture();
  env.sheets['分娩'].rows.push(['TEST-A', day('2026-07-01'), 9, 1, 'old birth']);
  env.sheets['ほ育事故'].rows.push(['TEST-A', day('2026-07-05'), 3], ['TEST-A', day('2026-12-02'), 9]);
  const excess = env.send('recordNursingEvent', event('死亡', 6, '2026-07-20', '2026-07-01')).result;
  assert.equal(excess.success, false);
  assert.match(excess.error, /残り5頭/);
  const valid = env.send('recordNursingEvent', event('死亡', 5, '2026-07-20', '2026-07-01')).result;
  assert.equal(valid.success, true, valid.error);
  assert.equal(env.api.getInitialData('mock-token').nursingList[0].currentCount, 1);
});

function screen() {
  const elements = new Map(), queued = [], hidden = [], notices = [];
  const node = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', innerHTML: '' });
    return elements.get(id);
  };
  let snapshot = null;
  const c = vm.createContext({
    document: { getElementById: node, querySelectorAll: () => [] },
    App: { readSnapshot: () => snapshot, setDateDefault() {}, showModal() {}, hideModal: id => hidden.push(id), toast: message => notices.push(message) },
    SowLocation: { list: [] },
    OfflineSync: { enqueueDurably: async (type, args, options) => { queued.push({ type, args }); options.applyLocal(); return 'queued'; } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js_nursing.js'), 'utf8'), c);
  c.Nursing.list = [{ sowNo: 'TEST-A', penNo: '1001', area: '分娩舎', farrowDate: '2026-12-01', ageDays: 10,
    liveBorn: 10, groupCount: null, fosterIn: 0, fosterOut: 0, deaths: 0, currentCount: 10, events: [], weaning: null }];
  const fill = values => Object.entries(values).forEach(([id, value]) => { node(id).value = value; });
  return { c, node, fill, queued, hidden, notices, setSnapshot: value => { snapshot = value; } };
}

test('a prebirth weaning is stopped on the phone and the form stays open', async () => {
  const env = screen();
  env.c.Nursing.openWeaningModal('TEST-A');
  env.fill({ 'wean-date': '2026-11-30', 'wean-count': '9', 'wean-deaths': '1', 'wean-memo': 'keep this' });
  await env.c.Nursing.submitWeaning();
  assert.equal(env.queued.length, 0);
  assert.equal(env.hidden.length, 0);
  assert.match(env.notices.at(-1), /分娩日/);
  assert.equal(env.node('wean-memo').value, 'keep this');
});

test('a newly saved birth from another screen prevents an already open weaning form from queuing', async () => {
  const env = screen();
  env.c.Nursing.openWeaningModal('TEST-A');
  env.fill({ 'wean-date': '2026-12-11', 'wean-count': '9', 'wean-deaths': '1' });
  env.setSnapshot({ nursingList: [{ sowNo: 'TEST-A', farrowDate: '2026-12-10' }] });
  await env.c.Nursing.submitWeaning();
  assert.equal(env.queued.length, 0);
  assert.match(env.notices.at(-1), /新しい分娩/);
  assert.equal(env.c.Nursing.findItem('TEST-A').weaning, null);
});

test('a valid phone weaning queues its exact birth date and hides the active card after durable storage', async () => {
  const env = screen();
  env.c.Nursing.openWeaningModal('TEST-A');
  env.fill({ 'wean-date': '2026-12-11', 'wean-count': '9', 'wean-deaths': '1', 'wean-memo': 'memo' });
  await env.c.Nursing.submitWeaning();
  assert.deepEqual(plain(env.queued), [{ type: 'recordNursingWeaning', args: wean() }]);
  assert.deepEqual(env.hidden, ['nursing-weaning-modal']);
  assert.equal(env.c.Nursing.activeList().length, 0);
  assert.equal(env.c.Nursing.findItem('TEST-A').weaning.weaned, 9);
  assert.equal(env.c.Nursing.findItem('TEST-A').penNo, '1001');
});

test('phone death and foster-out forms reject excessive counts, then accept the exact remaining count', async () => {
  for (const kind of ['死亡', '里子出']) {
    const env = screen();
    const prefix = kind === '死亡' ? 'nd' : 'nf';
    if (kind === '死亡') env.c.Nursing.openDeathModal('TEST-A');
    else { env.c.Nursing.openFosterModal('TEST-A'); env.c.Nursing.selectFosterType('里子出'); }
    env.fill({ [prefix + '-date']: '2026-12-11', [prefix + '-count']: '11' });
    const submit = () => kind === '死亡' ? env.c.Nursing.submitDeath() : env.c.Nursing.submitFoster();
    await submit();
    assert.equal(env.queued.length, 0);
    assert.equal(env.hidden.length, 0);
    assert.match(env.notices.at(-1), /残り10頭/);
    env.fill({ [prefix + '-count']: '10' });
    await submit();
    assert.equal(env.queued.length, 1);
    assert.equal(env.hidden.length, 1);
    assert.equal(env.c.Nursing.findItem('TEST-A').currentCount, 0);
  }
});

test('late optimistic weaning callbacks never mark a newer birth as weaned', () => {
  const env = screen();
  env.c.Nursing.list[0].farrowDate = '2026-12-10';
  env.c.Nursing.applyWeaningLocal('TEST-A', '2026-12-11', 9, 1, '', '2026-12-01');
  assert.equal(env.c.Nursing.findItem('TEST-A').weaning, null);
});
