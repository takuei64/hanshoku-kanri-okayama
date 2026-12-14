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

// History corrections must survive a retry and leave no extra rows in any related ledger.
const birth = '2026-12-01';
const death = { date: '2026-12-06', count: 2, cause: '圧死', weightKg: 1.3, memo: '当初' };
const deathFix = { date: '2026-12-07', count: 1, cause: '虚弱', weightKg: 1.3, memo: '訂正' };
const weaning = { date: '2026-12-10', weaned: 8, deaths: 2, memo: '離乳記録' };
const weaningFix = { date: '2026-12-09', weaned: 9, deaths: 1, memo: '離乳訂正' };
const changeArgs = (previous, next) => ['TEST-A', birth, previous, next];
const nursingSummary = env => plain(env.api.getInitialDataCached('mock-token').nursingList.find(s => s.sowNo === 'TEST-A'));
const cardWeaning = env => plain(env.api.getSowCard('TEST-A', 'mock-token').timeline.filter(t => t.event === '離乳'));
const linkedRows = env => plain(['哺乳群編成', 'ほ育事故', '離乳', '繁殖管理', '母豚現在状況'].map(name => env.sheets[name]?.rows));

function acceptedChange(env, type, previous, next) {
  const { operation, result } = env.send(type, changeArgs(previous, next));
  assert.equal(result.success, true, result.error);
  const writes = businessWrites(env).length;
  const replay = env.api.executeQueuedOperation(plain(operation), 'mock-token');
  assert.equal(replay.success, true, replay.error);
  assert.equal(replay.duplicate, true);
  assert.equal(businessWrites(env).length, writes, 'replayed operation wrote data twice');
}

function rejectedChange(env, type, args, why) {
  const before = linkedRows(env), writes = businessWrites(env).length;
  const { result } = env.send(type, args);
  assert.equal(result.success, false, why);
  assert.equal(result.errorKind, 'permanent', why + ' / ' + result.error);
  assert.equal(result.retryable, false, why);
  assert.deepEqual(linkedRows(env), before, why);
  assert.equal(businessWrites(env).length, writes, why);
}

function deathFixture() {
  const env = fixture();
  const saved = env.send('recordNursingEvent', ['TEST-A', birth, death.date, '死亡', death.count, death.cause, death.weightKg, death.memo]);
  assert.equal(saved.result.success, true, saved.result.error);
  env.writes.length = 0;
  return env;
}

function addWeaning(env) {
  const { result } = env.send('recordNursingWeaning', ['TEST-A', weaning.date, weaning.weaned, weaning.deaths, weaning.memo, birth]);
  assert.equal(result.success, true, result.error);
  const sheet = env.sheets['離乳'];
  sheet.rows[2][4] = sheet.formulas['3:5'] = '=B3+120';
  sheet.rows[2][5] = sheet.formulas['3:6'] = '=C3*0.9';
  env.writes.length = 0;
  return env;
}

test('death correction adjusts both ledgers, cache and recent accidents, then deletion restores just that loss', () => {
  const env = deathFixture(), nursing = env.sheets['哺乳群編成'], accident = env.sheets['ほ育事故'];
  nursing.rows[1][10] = nursing.formulas['2:11'] = '=ROW()';
  accident.rows[1][6] = accident.formulas['2:7'] = '=ROW()';
  accident.rows.push(['TEST-A', day('2026-12-08'), 3, '下痢', '', '後から発生']);
  const other = plain(accident.rows[2]);
  const original = { ...death, deathSource: 'both' };
  assert.equal(nursingSummary(env).currentCount, 5);
  acceptedChange(env, 'changeNursingDeath', original, deathFix);
  assert.deepEqual(plain(nursing.rows[1].slice(0, 9)), plain(['TEST-A', day(birth), day(deathFix.date), '死亡', 1, '', '虚弱', 1.3, '訂正']));
  assert.deepEqual(plain(accident.rows[1].slice(0, 6)), plain(['TEST-A', day(deathFix.date), 1, '虚弱', 1.3, '訂正']));
  const summary = nursingSummary(env);
  assert.deepEqual([summary.currentCount, summary.deaths, summary.events.length], [6, 4, 2]);
  assert.deepEqual(summary.events.filter(e => e.kind === '死亡').map(e => [e.date, e.count, e.cause, e.memo]), [
    ['2026-12-08', 3, '下痢', '後から発生'], [deathFix.date, 1, '虚弱', '訂正']
  ]);
  const accidents = () => plain(env.api.getInitialDataCached('mock-token').accidentList.map(a => [a.date, a.count]));
  assert.deepEqual(accidents(), [['2026-12-08', 3], [deathFix.date, 1]]);
  rejectedChange(env, 'changeNursingDeath', changeArgs(original, null), 'stale original');
  acceptedChange(env, 'changeNursingDeath', { ...deathFix, deathSource: 'both' }, null);
  assert.equal(nursingSummary(env).currentCount, 7);
  assert.equal(nursingSummary(env).deaths, 3);
  assert.deepEqual(accidents(), [['2026-12-08', 3]]);
  assert.deepEqual(plain(accident.rows[2]), other);
  assert.equal(nursing.rows[1][10], '=ROW()');
  assert.equal(accident.rows[1][6], '=ROW()');
  assert.equal(nursing.rows[1][0], '');
  assert.equal(accident.rows[1][0], '');
  rejectedChange(env, 'changeNursingDeath', changeArgs(deathFix, death), 'deleted loss cannot be revived');
});

test('an accident in the old three-column ledger can gain cause and memo without creating a nursing duplicate', () => {
  const env = fixture(), sheet = env.sheets['ほ育事故'];
  const previous = { ...death, cause: '', weightKg: '', memo: '', deathSource: 'accident' };
  const corrected = { ...deathFix, weightKg: '' };
  sheet.rows.push(['TEST-A', day(death.date), 2]);
  assert.equal(nursingSummary(env).currentCount, 8);
  acceptedChange(env, 'changeNursingDeath', previous, corrected);
  const columns = env.api.namedColumns_(sheet.rows[0], env.api.ACCIDENT_FIELDS);
  assert.equal(sheet.rows[1][columns.cause - 1], '虚弱');
  assert.equal(sheet.rows[1][columns.memo - 1], '訂正');
  assert.equal(nursingSummary(env).currentCount, 9);
  assert.equal(nursingSummary(env).events.length, 1);
  assert.equal(env.sheets['哺乳群編成'], undefined);
  acceptedChange(env, 'changeNursingDeath', { ...corrected, deathSource: 'accident' }, null);
  assert.equal(nursingSummary(env).currentCount, 10);
  assert.equal(nursingSummary(env).events.length, 0);
  assert.equal(env.api.getInitialData('mock-token').accidentList.length, 0);
});

test('a unique older nursing-only death remains editable, while an expected missing mirror is rejected', () => {
  const env = deathFixture();
  env.sheets['ほ育事故'].rows.pop();
  rejectedChange(env, 'changeNursingDeath', changeArgs({ ...death, deathSource: 'both' }, null), 'missing accident mirror');
  acceptedChange(env, 'changeNursingDeath', { ...death, deathSource: 'nursing' }, deathFix);
  assert.equal(nursingSummary(env).currentCount, 9);
  assert.equal(env.sheets['ほ育事故'].rows.length, 1);
  acceptedChange(env, 'changeNursingDeath', { ...deathFix, deathSource: 'nursing' }, null);
  assert.equal(nursingSummary(env).currentCount, 10);
});

test('matching includes cause, weight and memo when another same-day death has the same count', () => {
  const env = deathFixture(), sheet = env.sheets['ほ育事故'];
  const other = ['TEST-A', day(death.date), death.count, '圧死', 1.3, '別件'];
  sheet.rows.splice(1, 0, other.slice());
  const summary = nursingSummary(env);
  assert.equal(summary.currentCount, 6);
  assert.deepEqual(summary.events.map(e => [e.memo, e.deathSource]), [['当初', 'both'], ['別件', 'accident']]);
  acceptedChange(env, 'changeNursingDeath', { ...death, deathSource: 'both' }, deathFix);
  assert.deepEqual(plain(sheet.rows[1]), plain(other));
  assert.equal(nursingSummary(env).currentCount, 7);
  acceptedChange(env, 'changeNursingDeath', { ...death, memo: '別件', deathSource: 'accident' }, null);
  assert.equal(nursingSummary(env).currentCount, 9);
  assert.equal(nursingSummary(env).events[0].memo, deathFix.memo);
});

test('death changes reject ambiguous, drifted or formula-backed snapshots without a partial change', () => {
  for (const [why, change] of [
    ['duplicate nursing death', s => s['哺乳群編成'].rows.push(s['哺乳群編成'].rows[1].slice())],
    ['duplicate accident', s => s['ほ育事故'].rows.push(s['ほ育事故'].rows[1].slice())],
    ['different accident memo', s => { s['ほ育事故'].rows[1][5] = '訂正済'; }],
    ['different nursing cause', s => { s['哺乳群編成'].rows[1][6] = '下痢'; }],
    ['different accident weight', s => { s['ほ育事故'].rows[1][4] = 1; }],
    ['different nursing count', s => { s['哺乳群編成'].rows[1][4] = 3; }],
    ['formula in accident count', s => { s['ほ育事故'].formulas['2:3'] = '=1+1'; }],
    ['formula in nursing date', s => { s['哺乳群編成'].formulas['2:3'] = '=B2+5'; }],
    ['birth corrected', s => { s['分娩'].rows[1][1] = day('2026-12-02'); }]
  ]) {
    const env = deathFixture();
    change(env.sheets);
    for (const next of [deathFix, null]) {
      rejectedChange(env, 'changeNursingDeath', changeArgs({ ...death, deathSource: 'both' }, next), why);
    }
  }
});

test('death corrections restore the original count before validating against later losses', () => {
  const env = deathFixture();
  env.sheets['ほ育事故'].rows.push(['TEST-A', day('2026-12-08'), 8]);
  assert.equal(nursingSummary(env).currentCount, 0);
  rejectedChange(env, 'changeNursingDeath', changeArgs(death, { ...deathFix, count: 3 }), 'remaining count');
  acceptedChange(env, 'changeNursingDeath', death, { ...deathFix, count: 2 });
  assert.equal(nursingSummary(env).currentCount, 0);
});

test('a death edit after weaning adjusts only the verified cumulative death total, preserving actual weaned heads', () => {
  const env = addWeaning(deathFixture()), sheet = env.sheets['離乳'];
  assert.deepEqual(nursingSummary(env).weaning, weaning);
  rejectedChange(env, 'changeNursingDeath', changeArgs(death, { ...deathFix, date: '2026-12-11' }), 'death after weaning');
  rejectedChange(env, 'changeNursingDeath', changeArgs(death, { ...deathFix, count: 3 }), 'fewer remaining than already weaned');
  acceptedChange(env, 'changeNursingDeath', death, deathFix);
  assert.deepEqual(nursingSummary(env).weaning, { ...weaning, deaths: 1 });
  assert.equal(cardWeaning(env)[0]._deaths, 1);
  acceptedChange(env, 'changeNursingDeath', deathFix, null);
  assert.deepEqual(nursingSummary(env).weaning, { ...weaning, deaths: 0 });
  assert.equal(cardWeaning(env)[0]._deaths, 0);
  assert.deepEqual(sheet.rows[2].slice(2), [8, 0, '=B3+120', '=C3*0.9', '離乳記録']);
  const inconsistent = addWeaning(deathFixture());
  inconsistent.sheets['離乳'].rows[2][3] = 3;
  rejectedChange(inconsistent, 'changeNursingDeath', changeArgs(death, deathFix), 'unverified cumulative total');
  rejectedChange(inconsistent, 'changeNursingDeath', changeArgs(death, null), 'unverified cumulative total on deletion');
  inconsistent.sheets['離乳'].rows[2][3] = 2;
  inconsistent.sheets['離乳'].formulas['3:4'] = '=1+1';
  rejectedChange(inconsistent, 'changeNursingDeath', changeArgs(death, deathFix), 'protected cumulative total');
});

test('a future death recorded after weaning can be fixed or removed without filling an unknown cumulative total', () => {
  const previous = { ...death, date: '2026-12-12', deathSource: 'both' };
  for (const next of [deathFix, null]) {
    const env = addWeaning(deathFixture());
    env.sheets['哺乳群編成'].rows[1][2] = env.sheets['ほ育事故'].rows[1][1] = day(previous.date);
    const sheet = env.sheets['離乳'];
    sheet.rows[2][3] = '';
    acceptedChange(env, 'changeNursingDeath', previous, next);
    assert.deepEqual(sheet.rows[2].slice(2), [8, '', '=B3+120', '=C3*0.9', '離乳記録']);
    assert.deepEqual(nursingSummary(env).weaning, { ...weaning, deaths: 0, deathsBlank: true });
    assert.equal(nursingSummary(env).deaths, next ? 1 : 0);
  }
});

test('a failure on the second death ledger restores the original rows and cannot duplicate on retry', () => {
  for (const next of [deathFix, null]) {
    const env = deathFixture(), before = linkedRows(env);
    let firstSheet = null, failed = false;
    for (const name of ['哺乳群編成', 'ほ育事故']) {
      const sheet = env.sheets[name], getRange = sheet.getRange;
      sheet.getRange = function(...args) {
        const range = getRange.apply(this, args), set = range.setValues;
        range.setValues = values => {
          firstSheet ||= name;
          if (name !== firstSheet && !failed) { failed = true; throw new Error('second sheet write failed'); }
          return set.call(range, values);
        };
        return range;
      };
    }
    const { operation, result } = env.send('changeNursingDeath', changeArgs(death, next));
    assert.equal(failed, true, result.error);
    assert.equal(result.success, false);
    assert.deepEqual(linkedRows(env), before);
    const replay = env.api.executeQueuedOperation(plain(operation), 'mock-token');
    assert.equal(replay.success, false);
    assert.equal(replay.duplicate, true);
    assert.deepEqual(linkedRows(env), before);
  }
});

test('independent weaning corrections refresh initial data and the sow card while protecting formulas and movements', () => {
  const env = addWeaning(fixture()), sheet = env.sheets['離乳'];
  const other = plain(sheet.rows[1]), movements = plain(env.sheets['繁殖管理'].rows);
  assert.deepEqual(nursingSummary(env).weaning, weaning);
  assert.equal(cardWeaning(env)[0].date, weaning.date);
  acceptedChange(env, 'changeNursingWeaning', weaning, weaningFix);
  assert.deepEqual(nursingSummary(env).weaning, weaningFix);
  assert.deepEqual(cardWeaning(env).map(t => [t.date, t._weaned, t._deaths]), [[weaningFix.date, 9, 1]]);
  assert.deepEqual(plain(savedWeanings(env)), plain([['TEST-A', day(weaningFix.date), 9, 1, '=B3+120', '=C3*0.9', '離乳訂正']]));
  rejectedChange(env, 'changeNursingWeaning', changeArgs(weaning, null), 'stale original');
  acceptedChange(env, 'changeNursingWeaning', weaningFix, null);
  assert.equal(nursingSummary(env).weaning, null);
  assert.deepEqual(cardWeaning(env), []);
  assert.deepEqual(sheet.rows[2], ['', '', '', '', '=B3+120', '=C3*0.9', '']);
  assert.deepEqual(plain(sheet.rows[1]), other);
  assert.deepEqual(plain(env.sheets['繁殖管理'].rows), movements);
  rejectedChange(env, 'changeNursingWeaning', changeArgs(weaningFix, weaning), 'deleted weaning cannot be revived');
  const newRecord = env.send('recordNursingWeaning', wean()).result;
  assert.equal(newRecord.success, true, newRecord.error);
  assert.equal(nursingSummary(env).weaning.date, '2026-12-11');
  assert.equal(savedWeanings(env).length, 1);
});

function combinedWeaning() {
  const env = fixture();
  const current = env.api.getCurrentStatusRows_(env.ss).map(row => env.api.currentRowToValues_(row)[0]);
  env.sheet('母豚現在状況', [env.api.CURRENT_STATUS_HEADERS, ...current]);
  const { result } = env.send('recordWeaning', ['TEST-A', weaning.date, weaning.weaned, '58']);
  assert.equal(result.success, true, result.error);
  env.writes.length = 0;
  return env;
}

test('a combined weaning follows the linked date but deleting it never reverses the actual pen movement', () => {
  const env = combinedWeaning(), movement = env.sheets['繁殖管理'].rows[3];
  const status = () => env.api.getCurrentStatusRows_(env.ss).find(row => row.sowNo === 'TEST-A');
  const previous = nursingSummary(env).weaning;
  assert.deepEqual(previous, { ...weaning, deaths: 0, deathsBlank: true, memo: '' });
  const next = { ...previous, date: weaningFix.date, weaned: 9 };
  acceptedChange(env, 'changeNursingWeaning', previous, next);
  assert.deepEqual(nursingSummary(env).weaning, next);
  assert.equal(savedWeanings(env)[0][3], '', 'an unknown death count must remain blank');
  assert.deepEqual(plain(movement), plain([day(next.date), 'TEST-A', '58', '', '離乳']));
  assert.equal(status().latestMoveDate, next.date);
  acceptedChange(env, 'changeNursingWeaning', next, null);
  assert.deepEqual(plain(movement), plain([day(next.date), 'TEST-A', '58', '', '']));
  assert.equal(status().penNo, '58');
  assert.equal(status().latestMoveDate, next.date);
  assert.deepEqual(cardWeaning(env), []);
  assert.equal(nursingSummary(env).weaning, null);
});

test('a changed move date blocks updates and deletion of a combined weaning, and a changed pen blocks redating', () => {
  const env = combinedWeaning(), previous = nursingSummary(env).weaning;
  env.sheets['繁殖管理'].rows[3][0] = day('2026-12-08');
  for (const next of [weaningFix, null]) {
    rejectedChange(env, 'changeNursingWeaning', changeArgs(previous, next), 'different move date');
  }
  env.sheets['繁殖管理'].rows[3][0] = day(weaning.date);
  env.sheets['母豚現在状況'].rows[1][1] = '1';
  rejectedChange(env, 'changeNursingWeaning', changeArgs(previous, weaningFix), 'current pen differs');
});

test('a queued correction cannot move a weaning past a retirement or overwrite a newer pen', () => {
  const env = combinedWeaning(), previous = nursingSummary(env).weaning;
  env.sheets['繁殖管理'].rows.push([day('2026-12-11'), 'TEST-A', '', '', '廃用']);
  rejectedChange(env, 'changeNursingWeaning', changeArgs(previous, { ...previous, date: '2026-12-11' }), 'retirement');
  env.sheets['繁殖管理'].rows[4] = [day('2026-12-11'), 'TEST-A', '1', '', ''];
  const status = env.sheets['母豚現在状況'].rows[1];
  status[1] = '1';
  status[3] = '2026-12-11';
  const current = plain(status);
  acceptedChange(env, 'changeNursingWeaning', previous, weaningFix);
  assert.deepEqual(plain(status), current);
  acceptedChange(env, 'changeNursingWeaning', weaningFix, null);
  assert.deepEqual(plain(status), current);
});

test('weaning edits and deletes refuse stale or ambiguous rows and protected formulas', () => {
  for (const [why, change] of [
    ['another date', s => { s['離乳'].rows[2][1] = day('2026-12-08'); }],
    ['another weaned total', s => { s['離乳'].rows[2][2] = 7; }],
    ['another death total', s => { s['離乳'].rows[2][3] = 3; }],
    ['another memo', s => { s['離乳'].rows[2][6] = '変更済み'; }],
    ['another birth', s => { s['分娩'].rows[1][1] = day('2026-12-02'); }],
    ['another weaning in cycle', s => s['離乳'].rows.push(['TEST-A', day('2026-12-08'), 6, 0])],
    ['protected count', s => { s['離乳'].formulas['3:3'] = '=10-2'; }],
    ['protected memo', s => { s['離乳'].formulas['3:7'] = '=A1'; }]
  ]) {
    const env = addWeaning(fixture());
    change(env.sheets);
    for (const next of [weaningFix, null]) rejectedChange(env, 'changeNursingWeaning', changeArgs(weaning, next), why);
  }
});

test('weaning date cannot move before the last recorded accident or transfer or across another pen movement', () => {
  for (const kind of ['死亡', '里子入']) {
    const env = fixture();
    assert.equal(env.send('recordNursingEvent', event(kind, 2, '2026-12-08')).result.success, true);
    addWeaning(env);
    rejectedChange(env, 'changeNursingWeaning', changeArgs(weaning, { ...weaningFix, date: '2026-12-07' }), kind);
  }
  const env = combinedWeaning();
  env.sheets['繁殖管理'].rows.splice(3, 0, [day('2026-12-08'), 'TEST-A', '1011', '', '']);
  const previous = nursingSummary(env).weaning;
  rejectedChange(env, 'changeNursingWeaning', changeArgs(previous, { ...previous, date: '2026-12-07' }), 'movement order');
});

test('invalid offline corrections cannot delete a row by omitting the replacement or bypass date and count checks', () => {
  for (const [type, previous, invalid] of [
    ['changeNursingDeath', death, [{ count: 0 }, { count: 1.5 }, { weightKg: 0 }, { cause: '対象外' }, { deathSource: 'other' }]],
    ['changeNursingWeaning', weaning, [{ weaned: -1 }, { weaned: 1.5 }, { deaths: -1 }, { deaths: 0.5 }, { deathsBlank: true }]]
  ]) {
    const env = type === 'changeNursingDeath' ? deathFixture() : addWeaning(fixture());
    rejectedChange(env, type, ['TEST-A', birth, previous], 'missing replacement');
    rejectedChange(env, type, ['TEST-B', birth, previous, null], 'wrong sow');
    env.sheets['分娩'].rows.push(['TEST-B', day(birth), 12, 2]);
    rejectedChange(env, type, ['TEST-B', birth, previous, null], 'same farrowing day but wrong sow');
    for (const change of [...invalid, { date: '2026-11-30' }, { date: '2026-12-12' }, { date: '2026-11-31' }, { memo: '=1+2' }]) {
      rejectedChange(env, type, changeArgs(previous, { ...previous, ...change }), JSON.stringify(change));
    }
  }
});

function traceReads(sheet) {
  const getRange = sheet.getRange, reads = [];
  sheet.getRange = function(...args) {
    const range = getRange.apply(this, args);
    for (const key of ['getValues', 'getFormulas']) {
      const read = range[key];
      range[key] = () => { reads.push([key, args[2]]); return read.call(range); };
    }
    return range;
  };
  return reads;
}

test('older deaths remain available before and after weaning using only bounded initial reads', () => {
  for (const weaned of [false, true]) {
    const env = deathFixture(), reads = {};
    if (weaned) addWeaning(env);
    const current = env.api.getCurrentStatusRows_(env.ss);
    for (let i = 0; i < 14; i++) env.sheets['哺乳群編成'].rows.push(['TEST-A', day(birth), day('2026-12-08'), '里子入', 1]);
    for (const [name, limit] of [['哺乳群編成', 1000], ['ほ育事故', 400], ['離乳', 300]]) {
      const sheet = env.sheets[name];
      const older = Array.from({ length: limit }, (_, i) => ['inactive' + i, day('2025-12-01'), 1]);
      sheet.rows.splice(1, 0, ...older);
      reads[name] = traceReads(sheet);
    }
    const item = env.api.buildNursingList_(env.ss, current).find(s => s.sowNo === 'TEST-A');
    assert.deepEqual(reads, {
      '哺乳群編成': [['getValues', 1], ['getValues', 1000]],
      'ほ育事故': [['getValues', 1], ['getValues', 400]],
      '離乳': [['getValues', 1], ['getValues', 300]]
    });
    assert.equal(item.currentCount, 22);
    assert.equal(item.events.length, 13);
    assert.equal(item.events[12].deathSource, 'both');
    assert.equal(item.events[12].date, death.date);
    assert.equal(Boolean(item.weaning), weaned);
  }
});

function fosterFixture() {
  const env = fixture();
  env.sheets['ペンマスタ'].rows.push(['1002', '分娩舎'], ['1003', '分娩舎']);
  env.sheets['繁殖管理'].rows.splice(1, 2,
    [day('2026-12-01'), 71, 1002, '', ''], [day('2026-12-02'), 22, 1003, '', '']);
  env.sheets['分娩'].rows.splice(1, 1,
    [71, day('2026-12-01'), 12, 2], [22, day('2026-12-03'), 8, 1]);
  env.sheet('哺乳群編成', [env.api.NURSING_HEADERS]);
  return env;
}

const transfer = (count = 2, memo = '') =>
  ['71', '2026-12-01', '1002', '22', '2026-12-03', '1003', '2026-12-11', count, memo];

test('one foster transfer writes two matched rows once and refreshes both nursing balances', () => {
  for (const memo of ['', '小さい子']) {
    const env = fosterFixture();
    const nursing = () => env.api.getInitialData('mock-token').nursingList;
    assert.deepEqual(plain(nursing().map(row => row.currentCount)), [10, 7]);
    const first = env.send('recordFosterTransfer', transfer(2, memo));
    assert.equal(first.result.success, true, first.result.error);
    const replay = env.api.executeQueuedOperation(first.operation, 'mock-token');
    assert.equal(replay.success, true, replay.error);
    assert.equal(replay.duplicate, true);
    assert.equal(env.sheets['哺乳群編成'].rows[0][9], '里子移動ID');
    assert.deepEqual(businessWrites(env), [{ name: '哺乳群編成', row: 2, column: 1, height: 2, width: 10 }]);
    const suffix = memo ? '　' + memo : '';
    const saved = env.sheets['哺乳群編成'].rows.slice(1).map(([sow, birth, date, ...fields]) =>
      [sow, env.api.toDateString(birth), env.api.toDateString(date), ...fields]);
    assert.deepEqual(saved, [
      ['71', '2026-12-01', '2026-12-11', '里子出', 2, '', '', '', '移動先：1003（No.22）' + suffix, first.operation.id],
      ['22', '2026-12-03', '2026-12-11', '里子入', 2, '', '', '', '移動元：1002（No.71）' + suffix, first.operation.id]
    ]);
    for (const row of nursing()) assert.equal(row.events[0].transferId, first.operation.id);
    assert.deepEqual(plain(nursing().map(row => [row.sowNo, row.currentCount, row.fosterOut, row.fosterIn])),
      [['71', 8, 2, 0], ['22', 9, 0, 2]]);
  }
});

test('losing confirmation after the paired write cannot duplicate either event on retry', () => {
  const env = fosterFixture(), sheet = env.sheets['哺乳群編成'], getRange = sheet.getRange;
  sheet.getRange = function(...args) {
    const range = getRange.apply(this, args);
    if (args[2] === 2) {
      const save = range.setValues;
      range.setValues = values => { save(values); throw new Error('lost response'); };
    }
    return range;
  };
  const first = env.send('recordFosterTransfer', transfer());
  const replay = env.api.executeQueuedOperation(first.operation, 'mock-token');
  for (const result of [first.result, replay]) {
    assert.equal(result.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert.equal(result.retryable, false);
  }
  assert.equal(replay.duplicate, true);
  assert.deepEqual(sheet.rows.slice(1).map(row => row[3]), ['里子出', '里子入']);
});

test('an old queued single event with a pen memo stays single and reduces the next available count', () => {
  const env = fosterFixture();
  const legacy = env.send('recordNursingEvent', ['71', '2026-12-01', '2026-12-10', '里子出', 4, '', '', '移動先：1003']);
  assert.equal(legacy.result.success, true, legacy.result.error);
  const excess = env.send('recordFosterTransfer', transfer(7)).result;
  assert.equal(excess.success, false);
  assert.match(excess.error, /残り6頭/);
  assert.equal(env.sheets['哺乳群編成'].rows.length, 2);
  const exact = env.send('recordFosterTransfer', transfer(6)).result;
  assert.equal(exact.success, true, exact.error);
  assert.deepEqual(plain(env.api.getInitialData('mock-token').nursingList.map(row => row.currentCount)), [0, 13]);
});

function expectTransferBlocked(env, args, reason) {
  const { result } = env.send('recordFosterTransfer', args);
  assert.equal(result.success, false, reason);
  assert.equal(result.retryable, false, reason + ' / ' + result.error);
  assert.deepEqual(businessWrites(env), [], reason);
}

test('invalid foster amounts, dates, both cycle identifiers, same sow and invalid pens cannot write either side', () => {
  for (const [index, value] of [
    [7, 0], [7, 1.5], [7, 11], [7, '2'], [6, '2026-12-02'], [6, '2026-12-12'],
    [1, ''], [4, ''], [1, '2026-11-30'], [4, '2026-12-02'], [3, '71'],
    [2, ''], [5, ''], [5, '1002'], [5, '1011'], [2, '1001'], [5, '1012']
  ]) {
    const args = transfer();
    args[index] = value;
    expectTransferBlocked(fosterFixture(), args, JSON.stringify(args));
  }
});

test('offline foster transfers recheck both sows for movement, duplicate occupancy, weaning, retirement and new births', () => {
  for (const [sow, pen] of [[71, 1002], [22, 1003]]) {
    for (const [reason, change] of [
      ['moved', sheets => sheets['繁殖管理'].rows.push([day('2026-12-10'), sow, 1011, '', ''])],
      ['duplicate', sheets => sheets['繁殖管理'].rows.push([day('2026-12-10'), 33, pen, '', ''])],
      ['weaned', sheets => sheets['離乳'].rows.push([sow, day('2026-12-10'), 7, 0])],
      ['retired', sheets => sheets['繁殖管理'].rows.push([day('2026-12-10'), sow, pen, '', '廃用'])],
      ['new mating', sheets => sheets['種付'].rows.push([sow, day('2026-12-10')])],
      ['new birth', sheets => sheets['分娩'].rows.push([sow, day('2026-12-10'), 9, 1])],
      ['duplicate birth', sheets => sheets['分娩'].rows.push(sheets['分娩'].rows.find(row => row[0] === sow).slice())]
    ]) {
      const env = fosterFixture();
      change(env.sheets);
      expectTransferBlocked(env, transfer(), reason + ' ' + sow);
    }
    const env = fosterFixture(), prior = transfer();
    env.sheets['繁殖管理'].rows.push([day('2026-12-08'), sow, 1011, '', ''], [day('2026-12-10'), sow, pen, '', '']);
    prior[6] = '2026-12-09';
    expectTransferBlocked(env, prior, 'moved to the selected pen after the reported date ' + sow);
  }
});

function indexedFosterFixture() {
  const env = fosterFixture();
  const status = env.api.getCurrentStatusRows_(env.ss).map(row => env.api.currentRowToValues_(row)[0]);
  env.sheet('母豚現在状況', [env.api.CURRENT_STATUS_HEADERS, ...status]);
  return env;
}

test('a first transfer using indexed locations can initialize the nursing sheet and transfer back', () => {
  const env = indexedFosterFixture();
  delete env.sheets['哺乳群編成'];
  const first = env.send('recordFosterTransfer', transfer()).result;
  assert.equal(first.success, true, first.error);
  const sheet = env.sheets['哺乳群編成'], extensions = [];
  sheet.getMaxRows = () => 4; // One free row is insufficient for a pair.
  sheet.insertRowsAfter = (after, count) => extensions.push([after, count]);
  const reverse = env.send('recordFosterTransfer', ['22', '2026-12-03', '1003', '71', '2026-12-01', '1002', '2026-12-11', 1, '']).result;
  assert.equal(reverse.success, true, reverse.error);
  assert.deepEqual(extensions, [[4, 1]]);
  assert.equal(sheet.rows.length, 5);
  assert.deepEqual(plain(env.api.getInitialData('mock-token').nursingList.map(row => row.currentCount)), [9, 8]);
});

test('ambiguous or stale current-status and source locations block both entries', () => {
  for (const [sow, pen] of [[22, 1011], [33, 1003]]) {
    const env = indexedFosterFixture();
    env.sheets['母豚現在状況'].rows.push([sow, pen, '分娩舎', day('2026-12-10')]);
    expectTransferBlocked(env, transfer(), 'ambiguous current status ' + sow + '/' + pen);
  }
  const stale = indexedFosterFixture();
  stale.sheets['繁殖管理'].rows.push([day('2026-12-09'), 22, 1011, '', '']);
  expectTransferBlocked(stale, transfer(), 'recipient moved in the source sheet');
  const changed = indexedFosterFixture();
  changed.sheets['母豚現在状況'].rows.find(row => String(row[0]) === '71')[1] = '1011';
  expectTransferBlocked(changed, transfer(), 'donor moved in the current-status index');
});

function savedTransfer({ legacy = false } = {}) {
  const env = fosterFixture();
  env.sheets['繁殖管理'].rows.push([day('2026-12-03'), 33, 1011, '', '']);
  env.sheets['分娩'].rows.push([33, day('2026-12-04'), 6, 1]);
  const sheet = env.sheets['哺乳群編成'];
  const saved = env.send('recordFosterTransfer', transfer());
  assert.equal(saved.result.success, true, saved.result.error);
  if (legacy) sheet.rows.forEach(row => row.splice(9));
  env.writes.length = 0;
  return { env, sheet, id: legacy ? '' : saved.operation.id };
}

const redirected = () => ['71', '2026-12-01', '1002', '33', '2026-12-04', '1011', '2026-12-09', 3, '移動先訂正'];
const balances = env => Object.fromEntries(env.api.getInitialDataCached('mock-token').nursingList.map(item => [item.sowNo, item.currentCount]));
const pairWrite = (row = 2, width = 10) => ({ name: '哺乳群編成', row, column: 1, height: 2, width });

function blockedChange(env, args, reason) {
  const before = plain(env.sheets['哺乳群編成'].rows), writes = businessWrites(env).length;
  const { result } = env.send('changeFosterTransfer', args);
  assert.equal(result.success, false, reason);
  assert.equal(result.errorKind, 'permanent', reason + ' / ' + result.error);
  assert.equal(result.retryable, false, reason);
  assert.deepEqual(plain(env.sheets['哺乳群編成'].rows), before, reason);
  assert.equal(businessWrites(env).length, writes, reason);
}

test('a paired edit replaces count, date, memo and version together; deletion restores both balances exactly once', () => {
  const { env, sheet, id } = savedTransfer();
  sheet.rows[1][10] = 'unchanged';
  sheet.rows[2][10] = '=ROW()';
  sheet.rows.push(['unrelated', day('2026-11-01'), day('2026-11-10'), '死亡', 1]);
  const unrelated = plain(sheet.rows[3]);
  assert.deepEqual(balances(env), { 71: 8, 22: 9, 33: 5 });
  const next = transfer(10, '変更済み');
  next[6] = '2026-12-08';
  const edit = env.send('changeFosterTransfer', [id, transfer(), next]);
  assert.equal(edit.result.success, true, edit.result.error);
  assert.equal(env.api.executeQueuedOperation(edit.operation, 'mock-token').duplicate, true);
  assert.deepEqual(businessWrites(env), [pairWrite()]);
  assert.deepEqual(balances(env), { 71: 0, 22: 17, 33: 5 });
  const history = env.api.getInitialData('mock-token').nursingList.flatMap(s => s.events);
  assert.deepEqual(plain(history.map(ev => [ev.kind, ev.date, ev.count, ev.memo, ev.transferId])), [
    ['里子出', next[6], 10, '移動先：1003（No.22）　変更済み', edit.operation.id],
    ['里子入', next[6], 10, '移動元：1002（No.71）　変更済み', edit.operation.id]
  ]);
  blockedChange(env, [id, transfer(), null], 'stale deletion from the other phone');
  blockedChange(env, [id, next, null], 'stale version with current facts');
  blockedChange(env, [edit.operation.id, transfer(), null], 'stale facts with current version');
  const deletion = env.send('changeFosterTransfer', [edit.operation.id, next, null]);
  assert.equal(deletion.result.success, true, deletion.result.error);
  for (const op of [deletion.operation, edit.operation]) {
    const replay = env.api.executeQueuedOperation(op, 'mock-token');
    assert.equal(replay.success, true, replay.error);
    assert.equal(replay.duplicate, true);
  }
  assert.deepEqual(businessWrites(env), [pairWrite(), pairWrite()]);
  assert.deepEqual(balances(env), { 71: 10, 22: 7, 33: 5 });
  assert.equal(env.api.getInitialData('mock-token').nursingList.flatMap(s => s.events).length, 0);
  assert.deepEqual(sheet.rows.slice(1, 3).map(row => row[10]), ['unchanged', '=ROW()']);
  assert.deepEqual(plain(sheet.rows[3]), unrelated);
  blockedChange(env, [edit.operation.id, next, redirected()], 'deleted transfer cannot be revived by a stale edit');
});

test('redirecting a transfer removes it from the previous recipient and refreshes all three histories', () => {
  for (const legacy of [false, true]) {
    const { env, sheet, id } = savedTransfer({ legacy });
    assert.deepEqual(balances(env), { 71: 8, 22: 9, 33: 5 });
    const edit = env.send('changeFosterTransfer', [id, transfer(), redirected()]);
    assert.equal(edit.result.success, true, edit.result.error);
    assert.equal(sheet.rows[0][9], '里子移動ID');
    assert.deepEqual(businessWrites(env).filter(w => w.row !== 1), [pairWrite()]);
    assert.deepEqual(balances(env), { 71: 7, 22: 7, 33: 8 });
    const bySow = Object.fromEntries(env.api.getInitialData('mock-token').nursingList.map(s => [s.sowNo, plain(s.events)]));
    assert.deepEqual(bySow[22], []);
    assert.equal(bySow[71][0].memo, '移動先：1011（No.33）　移動先訂正');
    assert.equal(bySow[33][0].memo, '移動元：1002（No.71）　移動先訂正');
    assert.equal(bySow[71][0].transferId, edit.operation.id);
    assert.equal(bySow[33][0].transferId, edit.operation.id);
    assert.equal(env.send('changeFosterTransfer', [edit.operation.id, redirected(), null]).result.success, true);
    assert.deepEqual(balances(env), { 71: 10, 22: 7, 33: 5 });
  }
});

test('a unique old pair without an ID can be deleted; the next creation upgrades an unused J column', () => {
  const { env, sheet } = savedTransfer({ legacy: true });
  const deleted = env.send('changeFosterTransfer', ['', transfer(), null]);
  assert.equal(deleted.result.success, true, deleted.result.error);
  assert.deepEqual(businessWrites(env), [pairWrite(2, 9)]);
  assert.deepEqual(balances(env), { 71: 10, 22: 7, 33: 5 });
  const created = env.send('recordFosterTransfer', transfer());
  assert.equal(created.result.success, true, created.result.error);
  assert.equal(sheet.rows[0][9], '里子移動ID');
  assert.deepEqual(sheet.rows.slice(-2).map(r => r[9]), [created.operation.id, created.operation.id]);
});

test('identical same-day movements are distinguished by ID, including when targeting the later one', () => {
  const { env, sheet } = savedTransfer();
  const second = env.send('recordFosterTransfer', transfer());
  assert.equal(second.result.success, true, second.result.error);
  const first = plain(sheet.rows.slice(1, 3));
  const edit = env.send('changeFosterTransfer', [second.operation.id, transfer(), transfer(1)]);
  assert.equal(edit.result.success, true, edit.result.error);
  assert.deepEqual(plain(sheet.rows.slice(1, 3)), first);
  assert.deepEqual(sheet.rows.slice(3).map(r => [r[4], r[9]]), [[1, edit.operation.id], [1, edit.operation.id]]);
  assert.deepEqual(balances(env), { 71: 7, 22: 10, 33: 5 });
  blockedChange(env, ['', transfer(), null], 'blank ID cannot select a versioned transfer');
});

test('an interruption just after replacing or clearing both rows never causes a second write on retry', () => {
  for (const next of [redirected(), null]) {
    const { env, sheet, id } = savedTransfer();
    const getRange = sheet.getRange;
    sheet.getRange = function(...args) {
      const range = getRange.apply(this, args);
      if (args[0] === 2 && args[2] === 2) {
        const save = range.setValues;
        range.setValues = values => { save(values); throw new Error('lost response'); };
      }
      return range;
    };
    const first = env.send('changeFosterTransfer', [id, transfer(), next]);
    const replay = env.api.executeQueuedOperation(first.operation, 'mock-token');
    for (const result of [first.result, replay]) assert.equal(result.code, 'OPERATION_OUTCOME_UNKNOWN');
    assert.equal(replay.duplicate, true);
    assert.deepEqual(businessWrites(env), [pairWrite()]);
    assert.deepEqual(balances(env), next ? { 71: 7, 22: 7, 33: 8 } : { 71: 10, 22: 7, 33: 5 });
  }
});

test('partial, separated, duplicate, altered and formula-backed pairs cannot be silently replaced or deleted', () => {
  for (const legacy of [false, true]) {
    for (const [why, mutate] of [
      ['only inbound', s => s.rows.splice(1, 1)],
      ['only outbound', s => s.rows.pop()],
      ['separated pair', s => s.rows.splice(2, 0, ['other', '', '', '死亡', 1])],
      ['duplicated pair', s => s.rows.push(...s.rows.slice(1).map(r => r.slice()))],
      ['different ID on one side', s => { s.rows[1][9] = 'different-id'; }],
      ['changed quantity', s => { s.rows[2][4] = 3; }],
      ['changed memo', s => { s.rows[1][8] += '　追記'; }],
      ['unrelated cell', s => { s.rows[2][5] = '大'; }],
      ['formula', s => { s.formulas['2:5'] = '=1+1'; }],
      ['empty formula', s => { s.formulas['3:6'] = '=""'; }]
    ]) {
      const { env, sheet, id } = savedTransfer({ legacy });
      mutate(sheet);
      for (const next of [null, redirected()]) blockedChange(env, [id, transfer(), next], why);
    }
  }
});

test('reject a conflicting J header, unrelated data or formula in an old sheet before migration', () => {
  for (const mutate of [
    s => { s.rows[0][9] = '追加メモ'; },
    s => { s.rows.push(['other', '', '', '死亡', 1, '', '', '', '', 'do not overwrite']); },
    s => { s.rows[2][9] = ''; s.formulas['3:10'] = '=""'; }
  ]) {
    const { env, sheet } = savedTransfer({ legacy: true });
    mutate(sheet);
    blockedChange(env, ['', transfer(), redirected()], 'J is in use');
    expectTransferBlocked(env, transfer(1), 'J is in use');
  }
});

test('a change cannot switch the donor or accept invalid arguments, dates, pens or counts', () => {
  const { env, id } = savedTransfer();
  const swappedSource = ['33', '2026-12-04', '1011', ...transfer().slice(3)];
  for (const args of [
    [id, transfer()], [null, transfer(), null], [id, null, null], [id, transfer(), {}],
    [id, transfer().slice(0, 8), null], [id, transfer(), transfer().slice(0, 8)], [id, transfer(), swappedSource]
  ]) blockedChange(env, args, JSON.stringify(args));
  for (const [column, value] of [[6, '2026-02-30'], [6, '2026-12-02'], [6, '2026-12-12'], [5, '1011'],
    [5, '1002'], [7, 0], [7, 1.5], [7, '2'], [7, 11], [8, {}]]) {
    const next = transfer();
    next[column] = value;
    blockedChange(env, [id, transfer(), next], JSON.stringify(next));
  }
});

test('the old recipient cannot lose piglets that it no longer has; validate the net difference only', () => {
  const { env, id } = savedTransfer();
  env.sheets['ほ育事故'].rows.push([22, day('2026-12-11'), 9]);
  assert.deepEqual(balances(env), { 71: 8, 22: 0, 33: 5 });
  for (const next of [transfer(1), redirected(), null]) blockedChange(env, [id, transfer(), next], 'would leave a negative balance');
  const increase = env.send('changeFosterTransfer', [id, transfer(), transfer(3)]);
  assert.equal(increase.result.success, true, increase.result.error);
  assert.deepEqual(balances(env), { 71: 7, 22: 1, 33: 5 });
});

test('a donor correction honors the group baseline and subtracts a mirrored death exactly once', () => {
  const { env, id } = savedTransfer();
  const loss = env.send('recordNursingEvent', ['71', '2026-12-01', '2026-12-06', '死亡', 2, '圧死', '', '']);
  assert.equal(loss.result.success, true, loss.result.error);
  const group = env.send('recordNursingGroup', ['71', '2026-12-01', '2026-12-08', 6, '中', '']);
  assert.equal(group.result.success, true, group.result.error);
  assert.deepEqual(balances(env), { 71: 2, 22: 9, 33: 5 });
  blockedChange(env, [id, transfer(), transfer(5)], '6 in group minus 2 deaths permits at most 4');
  const edit = env.send('changeFosterTransfer', [id, transfer(), transfer(4)]);
  assert.equal(edit.result.success, true, edit.result.error);
  assert.deepEqual(balances(env), { 71: 0, 22: 11, 33: 5 });
  const deletion = env.send('changeFosterTransfer', [edit.operation.id, transfer(4), null]);
  assert.equal(deletion.result.success, true, deletion.result.error);
  assert.deepEqual(balances(env), { 71: 4, 22: 7, 33: 5 });
});

test('moving an intake date after a loss cannot produce a negative historical balance even if the final total is unchanged', () => {
  const { env, id } = savedTransfer();
  const prior = transfer();
  prior[6] = '2026-12-08';
  const edit = env.send('changeFosterTransfer', [id, transfer(), prior]);
  assert.equal(edit.result.success, true, edit.result.error);
  env.sheets['ほ育事故'].rows.push([22, day('2026-12-10'), 8]);
  blockedChange(env, [edit.operation.id, prior, transfer()], 'loss predates corrected intake');
  assert.deepEqual(balances(env), { 71: 8, 22: 1, 33: 5 });
});

test('stale queued corrections recheck the donor, old recipient and replacement sow after weaning or a new birth', () => {
  for (const sow of [71, 22, 33]) {
    for (const changedSheet of ['離乳', '分娩']) {
      const { env, id } = savedTransfer();
      env.sheets[changedSheet].rows.push([sow, day('2026-12-10'), 7, 0]);
      blockedChange(env, [id, transfer(), redirected()], changedSheet + ' ' + sow);
      if (sow !== 33) blockedChange(env, [id, transfer(), null], changedSheet + ' ' + sow);
    }
  }
});

test('a full nursing window still needs two range reads, limits ordinary events and keeps older transfer links', () => {
  const { env, sheet, id } = savedTransfer();
  // Simulate unrelated older rows before the active records. Count actual reads, not elapsed time.
  const older = Array.from({ length: 1000 }, (_, i) => ['inactive' + i, day('2025-12-01'), day('2025-12-07'), '死亡', 1]);
  sheet.rows.splice(1, 0, ...older);
  for (let i = 0; i < 14; i++) sheet.rows.push(['71', day('2026-12-01'), day('2026-12-11'), '里子入', 1]);
  sheet.rows[1 + older.length][2] = sheet.rows[2 + older.length][2] = day('2026-12-09');
  const reads = traceReads(sheet);
  const list = env.api.getInitialData('mock-token').nursingList;
  assert.deepEqual(reads, [['getValues', 1], ['getValues', 1000]]);
  assert.equal(list.find(s => s.sowNo === '71').events.length, 13);
  for (const sowNo of ['71', '22']) assert.equal(list.find(s => s.sowNo === sowNo).events.filter(e => e.transferId === id).length, 1);
  assert.deepEqual(businessWrites(env), []);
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
    App: { readSnapshot: () => snapshot, today: () => '2026-12-11', setDateDefault(id) { node(id).value = this.today(); },
      showModal() {}, hideModal: id => hidden.push(id), toast: message => notices.push(message) },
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

test('phone death form rejects excessive counts, then accepts the exact remaining count', async () => {
  const env = screen();
  env.c.Nursing.openDeathModal('TEST-A');
  env.fill({ 'nd-date': '2026-12-11', 'nd-count': '11' });
  await env.c.Nursing.submitDeath();
  assert.equal(env.queued.length, 0);
  assert.equal(env.hidden.length, 0);
  assert.match(env.notices.at(-1), /残り10頭/);
  env.fill({ 'nd-count': '10' });
  await env.c.Nursing.submitDeath();
  assert.equal(env.queued.length, 1);
  assert.equal(env.hidden.length, 1);
  assert.equal(env.c.Nursing.findItem('TEST-A').currentCount, 0);
});

function fosterForm() {
  const env = screen(), { Nursing, SowLocation } = env.c;
  Nursing.list.push({ ...Nursing.list[0], sowNo: 'TEST-B', penNo: '1002', farrowDate: '2026-12-03',
    liveBorn: 7, currentCount: 7, events: [] });
  SowLocation.list = Nursing.list.map(({ sowNo, penNo, area }) => ({ sowNo, penNo, area }));
  Nursing.openFosterModal('TEST-A');
  Nursing.selectFosterPen('1002');
  return env;
}

test('phone foster form defaults to outgoing, rejects excess and updates both balances with one queued action', async () => {
  const env = fosterForm(), { Nursing } = env.c;
  assert.equal(Nursing.selectedFosterType, '里子出');
  env.fill({ 'nf-date': '2026-12-11', 'nf-count': '11' });
  await Nursing.submitFoster();
  assert.equal(env.queued.length, 0);
  assert.equal(env.hidden.length, 0);
  assert.match(env.notices.at(-1), /残り10頭/);
  assert.equal(Nursing.findItem('TEST-A').currentCount, 10);
  assert.equal(Nursing.findItem('TEST-B').currentCount, 7);
  env.fill({ 'nf-count': '10' });
  await Nursing.submitFoster();
  assert.deepEqual(plain(env.queued), [{ type: 'recordFosterTransfer',
    args: ['TEST-A', '2026-12-01', '1001', 'TEST-B', '2026-12-03', '1002', '2026-12-11', 10, ''] }]);
  assert.deepEqual(env.hidden, ['nursing-foster-modal']);
  assert.equal(Nursing.findItem('TEST-A').fosterOut, 10);
  assert.equal(Nursing.findItem('TEST-A').currentCount, 0);
  assert.equal(Nursing.findItem('TEST-B').fosterIn, 10);
  assert.equal(Nursing.findItem('TEST-B').currentCount, 17);
});

test('a weaning arriving from another tab during queue preparation prevents any foster write', async () => {
  const env = fosterForm(), { Nursing, App } = env.c;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js_offline.js'), 'utf8'), env.c);
  const { OfflineSync } = env.c;
  OfflineSync.loadQueue = () => [];
  OfflineSync.createId = () => 'unexpected-write';
  OfflineSync.persist = () => { env.queued.push('unexpected-write'); return false; };
  App.prepareLocalMutation = () => {
    Nursing.findItem('TEST-B').weaning = { date: '2026-12-11', weaned: 7 };
  };
  env.fill({ 'nf-date': '2026-12-11', 'nf-count': '2' });
  await Nursing.submitFoster();
  assert.equal(Nursing.findItem('TEST-B').weaning.weaned, 7);
  assert.equal(env.queued.length, 0);
  assert.equal(env.hidden.length, 0);
  assert.equal(Nursing.findItem('TEST-A').fosterOut, 0);
  assert.equal(Nursing.findItem('TEST-B').fosterIn, 0);
});

test('late optimistic weaning callbacks never mark a newer birth as weaned', () => {
  const env = screen();
  env.c.Nursing.list[0].farrowDate = '2026-12-10';
  env.c.Nursing.applyWeaningLocal('TEST-A', '2026-12-11', 9, 1, '', '2026-12-01');
  assert.equal(env.c.Nursing.findItem('TEST-A').weaning, null);
});
