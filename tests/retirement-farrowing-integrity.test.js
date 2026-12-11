const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, day, plain, HEADERS } = require('./helpers/farm-fixture.cjs');

function linkedFixture() {
  const env = fixture();
  const source = env.sheet('SOURCE-MASTER', [HEADERS['母豚記録'], ['TEST-A', 'ear-A', '', '', 2, '']]);
  env.sheets['母豚記録'].formulas['1:1'] = '=QUERY(IMPORTRANGE("' + env.api.OKAYAMA_SOW_MASTER_SOURCE_ID + '","母豚記録!A:I"),"select * where Col1 is not null",1)';
  env.api.SpreadsheetApp.openById = id => id === env.api.OKAYAMA_SOW_MASTER_SOURCE_ID ? {getSheetByName: name => name === '母豚記録' ? source : null} : env.ss;
  env.source = source;
  return env;
}

test('retirement writes source master once, preserving imported master and unrelated cells', () => {
  const env = linkedFixture(), imported = plain(env.sheets['母豚記録'].rows);
  const saved = env.send('recordStatusChange', ['TEST-A', '廃用', '2026-12-11']);
  assert.equal(saved.result.success, true, saved.result.error);
  assert.equal(saved.result.retirementSync.linked, true);
  assert.equal(env.api.toDateString(env.source.rows[1][5]), '2026-12-11');
  assert.deepEqual(plain(env.sheets['母豚記録'].rows), imported);
  assert.equal(env.writes.filter(w => w.name === 'SOURCE-MASTER').length, 1);
  assert.equal(env.api.executeQueuedOperation(saved.operation, 'mock-token').duplicate, true);
  assert.equal(env.writes.filter(w => w.name === 'SOURCE-MASTER').length, 1);
});

test('same existing retirement day is accepted without rewriting source', () => {
  const env = linkedFixture(); env.source.rows[1][5] = day('2026-12-11');
  assert.equal(env.send('recordStatusChange', ['TEST-A', '廃用', '2026-12-11']).result.success, true);
  assert.equal(env.writes.filter(w => w.name === 'SOURCE-MASTER').length, 0);
});

test('retirement deletion cannot restore only the app while leaving its source retired', () => {
  const env = linkedFixture();
  assert.equal(env.send('recordStatusChange', ['TEST-A', '廃用（老産）', '2026-12-11']).result.success, true);
  const result = env.send('deleteBreedingRecord', ['TEST-A', '2026-12-11', '', '', '廃用（老産）']).result;
  assert.equal(result.success, false);
  assert.equal(result.retryable, false);
  assert.equal(env.api.toDateString(env.source.rows[1][5]), '2026-12-11');
  assert.equal(env.sheets['繁殖管理'].rows.at(-1)[4], '廃用（老産）');
});

test('a missing animal in source master is a reviewable error, not a repeated network retry', () => {
  const env = linkedFixture(); env.source.rows.splice(1);
  const result = env.send('recordStatusChange', ['TEST-A', '廃用', '2026-12-11']).result;
  assert.equal(result.errorKind, 'permanent'); assert.equal(result.retryable, false);
});

test('retirement preflight rejects conflicts, formulas, missing or duplicate animals before local mutation', () => {
  const cases = [
    env => { env.source.rows[1][5] = day('2026-11-26'); },
    env => { env.source.formulas['2:6'] = '=TODAY()'; },
    env => { env.source.rows.splice(1); },
    env => { env.source.rows.push(env.source.rows[1].slice()); },
    env => { env.sheets['母豚記録'].formulas['1:1'] = '=IMPORTRANGE("unexpected-source","母豚記録!A:I")'; },
    env => { env.api.SpreadsheetApp.openById = id => { if (id === env.api.OKAYAMA_SOW_MASTER_SOURCE_ID) throw Error('Access denied'); return env.ss; }; }
  ];
  for (const alter of cases) {
    const env = linkedFixture(); alter(env);
    const before = plain(env.sheets['繁殖管理'].rows);
    const result = env.api.recordStatusChange('TEST-A', '廃用', '2026-12-11', 'mock-token');
    assert.equal(result.success, false);
    assert.deepEqual(plain(env.sheets['繁殖管理'].rows), before);
    assert.equal(env.writes.length, 0);
  }
});

test('empty or aborted cycles leave farrowing list and next mating re-enters it', () => {
  const env = fixture();
  const base = {sowNo:'41',latestMatingDate:'2026-11-01',penNo:'1'};
  assert.equal(env.api.buildFarrowingListFromCurrent_([{...base,matingStatus:'空胎',emptyDate:'2026-11-19'}]).length, 0);
  assert.equal(env.api.buildFarrowingListFromCurrent_([{...base,matingStatus:'通常',emptyDate:'2026-11-19'}]).length, 0);
  assert.equal(env.api.buildFarrowingListFromCurrent_([{...base,matingStatus:'通常',latestMatingDate:'2026-12-01',emptyDate:''}]).length, 1);
  const parsed={latestPen:{},latestStatus:{'41':{status:'空胎',date:day('2026-11-19')}}};
  assert.equal(env.api.buildFarrowingList_(parsed,{'41':'2026-11-01'}).length,0);
  assert.equal(env.api.buildFarrowingList_(parsed,{'41':'2026-12-01'}).length,1);
});

test('legacy mortality endpoint also rejects more deaths than the nursing balance', () => {
  const env=fixture();
  const result=env.api.recordNursingAccident('TEST-A','2026-12-11',100,'mock-token');
  assert.equal(result.success,false);
  assert.equal(env.sheets['ほ育事故'].rows.length,1);
});
