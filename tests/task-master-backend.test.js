const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture, plain, day } = require('./helpers/farm-fixture.cjs');

function masterFixture() {
  const env = fixture();
  env.sheets['作業マスタ'].rows.splice(0, env.sheets['作業マスタ'].rows.length,
    ['エリア種別', '作業種別', '基準日数', '表示順', '有効'], ['分娩舎', '去勢', 7, 1, true]);
  return env;
}

test('master-only reads immediately return saved breeding settings without recording treatments', () => {
  const env = masterFixture();
  assert.deepEqual(plain(env.api.getPenTaskMaster('mock-token').breedingTypes), []);
  env.sheets['作業マスタ'].rows.push(['交配舎', '1回目', 79, 5, true], ['繁殖舎', '2回目', 93, 6, true], ['繁殖舎', 'ARBP', 93, 7, true]);
  const result = env.api.getPenTaskMaster('mock-token');
  assert.deepEqual(plain(result.breedingTypes), ['1回目', '2回目', 'ARBP']);
  assert.deepEqual(plain(result.days), {去勢:7, '1回目':79, '2回目':93, ARBP:93});
  assert.deepEqual(Object.keys(result).sort(), ['breedingTypes','days','farrowingTypes']);
  assert.equal(env.writes.length, 0);
});

test('initial cache sees added, edited and disabled master rows immediately while retaining completion dates', () => {
  const env = masterFixture();
  const cached = { marker:'cached-business-data', penTaskList:[{penNo:'1', areaType:'breeding', startDate:'2026-09-01', ageDays:101,
    taskTypes:['既存'], tasks:{'既存':{date:'2026-12-01', state:'done', dueDay:77}}}], penTaskConfig:{farrowingTypes:['去勢'],breedingTypes:[],days:{去勢:7}} };
  env.cache.set(env.api.CACHE_KEY_INITIAL, JSON.stringify(cached));
  const rows = env.sheets['作業マスタ'].rows;
  rows.push(['繁殖舎','既存',79,2,true], ['繁殖舎','追加',93,3,true], ['繁殖舎','無効作業',90,4,false]);
  let result = env.api.getInitialDataCached_();
  assert.equal(result.marker, 'cached-business-data');
  assert.deepEqual(plain(result.penTaskList[0].taskTypes), ['既存','追加']);
  assert.deepEqual(plain(result.penTaskList[0].tasks), {'既存':{date:'2026-12-01',state:'done',dueDay:79},'追加':{date:'',state:'overdue',dueDay:93}});
  rows[2][4] = false; rows[3][2] = 110;
  result = env.api.getInitialDataCached_();
  assert.deepEqual(plain(result.penTaskList[0].taskTypes), ['追加']);
  assert.deepEqual(plain(result.penTaskList[0].tasks['追加']), {date:'',state:'pending',dueDay:110});
  assert.equal(result.penTaskList[0].tasks['既存'].date, '2026-12-01');
  // Refreshing the response does not replace the overall cache or erase its known completion.
  assert.deepEqual(JSON.parse(env.cache.get(env.api.CACHE_KEY_INITIAL)), cached);
  rows[2][4] = true;
  assert.equal(env.api.getInitialDataCached_().penTaskList[0].tasks['既存'].date, '2026-12-01');
  assert.equal(env.writes.length, 0);
});

test('master API requires authentication for direct calls and both JSON and JSONP routes', () => {
  const env = masterFixture();
  env.api.ContentService = {MimeType:{JSON:'json',JAVASCRIPT:'javascript'},createTextOutput:text=>({text,setMimeType(type){this.type=type;return this;}})};
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../apps-script-project/webapp.js'),'utf8'),env.api);
  assert.throws(() => env.api.getPenTaskMaster(''), /認証/);
  for (const transport of ['json','']) {
    const read = (token,payload='[]') => {
      const output=env.api.doGet({parameter:{action:'pwa',method:'getPenTaskMaster',requestId:'master-read-test',token,payload,transport}});
      return {output,data:JSON.parse(transport ? output.text : output.text.slice('PwaJsonp.handle('.length,-2))};
    };
    const valid=read('mock-token');
    assert.equal(valid.data.ok,true); assert.equal(valid.output.type,transport ? 'json':'javascript');
    assert.deepEqual(valid.data.result.farrowingTypes,['去勢']);
    const denied=read(''); assert.equal(denied.data.ok,false); assert.equal(denied.data.authRequired,true);
    const wrongArity=read('mock-token','[1]'); assert.equal(wrongArity.data.ok,false); assert.equal(wrongArity.data.errorKind,'permanent');
  }
  assert.equal(env.writes.length, 0);
});

test('a full initial read keeps same-cycle disabled completions for later re-enabling without displaying them', () => {
  const env=masterFixture();
  env.sheets['作業マスタ'].rows.push(['分娩舎','無効作業',10,2,false], ['分娩舎','前周期',10,3,false]);
  env.sheet('ペン作業', [['日付','ペンNo','作業種別'],[day('2026-12-05'),'1001','無効作業'],[day('2026-11-30'),'1001','前周期']]);
  const data=env.api.getInitialData_();
  const pen=data.penTaskList.find(p=>p.penNo==='1001');
  assert.deepEqual(plain(pen.taskTypes),['去勢']);
  assert.equal(pen.tasks['無効作業'].date,'2026-12-05');
  assert.equal(pen.tasks['無効作業'].state,'done');
  assert.equal(pen.tasks['前周期'],undefined);
  assert.equal(env.writes.length,0);
});

const weaningTypes = ['離乳後サーコ', '離乳後丹毒生'];
const lotKey = '離乳:2026-12-17';
const treatmentDate = '2026-12-24';
const doseName = 'ポーシリスSTREPSUIS　1回目';

function lotFixture(legacy = false) {
  const env = masterFixture();
  const FarmDate = env.api.Date, now = Date.parse(treatmentDate + 'T12:00:00+09:00');
  // Move this fixture's clock only. Existing cells created by day() are still FarmDate values.
  env.api.Date = class LotDate extends FarmDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
    static [Symbol.hasInstance](value) { return value instanceof FarmDate; }
  };
  env.sheets['分娩'].rows[1][1] = day('2026-12-17');
  env.sheets['作業マスタ'].rows.push(
    ['分娩舎', '豚熱', 3, 2, true],
    ...weaningTypes.map((type, i) => [legacy ? '分娩舎' : '離乳舎', type, legacy ? 21 : 7, i + 3, true]),
    ['繁殖舎', doseName, 79, 5, true], ['繁殖舎', 'ARBP', 93, 6, true]);
  // TEST-B has moved to a breeding pen and TEST-D has no current pen at all.
  env.sheets['離乳'].rows.push(
    ['TEST-H', day('2026-12-16'), 11],
    ['TEST-B', day('2026-12-17'), 6], ['TEST-D', day('2026-12-17'), 9],
    ['TEST-E', day('2026-12-17'), 0], ['TEST-F', day('2026-12-18'), 8],
    ['TEST-G', day('2026-12-19'), 0]);
  env.sheet('ペン作業', [['日付', 'ペンNo', '作業種別', '接種ロット', '頭数', '接種内容', '針種']]);
  return env;
}

function findLot(data, penNo = lotKey) {
  return data.penTaskList.find(row => row.areaType === 'weaning' && row.penNo === penNo);
}

test('actual weaning dates produce independent lots on both legacy and current task masters', () => {
  for (const legacy of [true, false]) {
    const env = lotFixture(legacy);
    const config = env.api.getPenTaskMaster('mock-token');
    assert.deepEqual(plain(config.farrowingTypes), ['去勢', '豚熱']);
    assert.deepEqual(plain(config.weaningTypes), weaningTypes);
    for (const type of weaningTypes) assert.equal(config.days[type], 7);
    const data = env.api.getInitialData_();
    assert.deepEqual(plain(data.penTaskList.filter(row => row.areaType === 'weaning').map(row => row.penNo)).sort(),
      [lotKey, '離乳:2026-12-18']);
    const lot = findLot(data);
    assert.equal(lot.startDate, '2026-12-17');
    assert.equal(lot.ageDays, 7);
    assert.equal(lot.headCount, 15);
    assert.deepEqual(plain(lot.counts), { 'TEST-B': 6, 'TEST-D': 9 });
    assert.deepEqual(plain(lot.sows).sort(), ['TEST-B', 'TEST-D']);
    assert.deepEqual(plain(lot.taskTypes), weaningTypes);
    for (const type of weaningTypes) {
      assert.equal(lot.tasks[type].dueDay, 7);
      assert.equal(lot.tasks[type].state, 'overdue');
      assert.equal(findLot(data, '離乳:2026-12-18').tasks[type].state, 'pending');
    }
    assert.deepEqual(plain(data.penTaskList.find(row => row.penNo === '1001').taskTypes), ['去勢', '豚熱']);
    assert.equal(env.writes.length, 0);
  }
});

test('weaning doses persist across refresh, deduplicate retries and undo independently with their needle records', () => {
  const env = lotFixture(), rows = env.sheets['ペン作業'].rows;
  const saved = env.send('recordPenTasks', [lotKey, weaningTypes, treatmentDate]);
  assert.equal(saved.result.success, true, saved.result.error);
  assert.equal(env.api.executeQueuedOperation(saved.operation, 'mock-token').duplicate, true);
  assert.equal(env.send('recordPenTasks', [lotKey, [weaningTypes[0]], treatmentDate]).result.success, false);
  assert.equal(rows.length, 3);
  for (const type of weaningTypes) {
    const row = rows.find(r => r[2] === type);
    assert.equal(env.api.toDateString(row[0]), treatmentDate);
    assert.equal(row[1], lotKey);
    assert.match(row[3], /離乳.*2026-12-17/);
    assert.equal(row[4], 15);
    assert.ok(row[5].includes(type.replace('離乳後', '')));
    assert.equal(row[6], 18);
  }
  const fresh = env.api.getInitialData_();
  env.cache.set(env.api.CACHE_KEY_INITIAL, JSON.stringify(fresh));
  const cached = env.api.getInitialDataCached_();
  for (const data of [fresh, cached]) {
    const lot = findLot(data);
    assert.deepEqual(plain(lot.taskTypes), weaningTypes);
    for (const type of weaningTypes) {
      assert.equal(lot.tasks[type].date, treatmentDate);
      assert.equal(lot.tasks[type].state, 'done');
      assert.equal(findLot(data, '離乳:2026-12-18').tasks[type].state, 'pending');
    }
  }
  const undo = env.send('deletePenTask', [lotKey, weaningTypes[0], treatmentDate]);
  assert.equal(undo.result.success, true, undo.result.error);
  assert.equal(rows.length, 2);
  assert.equal(rows[1][2], weaningTypes[1]);
  const after = findLot(env.api.getInitialDataCached_());
  assert.equal(after.tasks[weaningTypes[0]].state, 'overdue');
  assert.equal(after.tasks[weaningTypes[1]].state, 'done');
});

test('an invalid lot, a mixed batch or an injection before weaning must not leave a partial treatment', () => {
  const env = lotFixture();
  for (const args of [
    ['離乳:2026-12-20', weaningTypes, treatmentDate],
    ['離乳:2026-12-19', weaningTypes, treatmentDate],
    [lotKey, [weaningTypes[0], '豚熱'], treatmentDate],
    [lotKey, weaningTypes, '2026-12-16']
  ]) {
    const { result } = env.send('recordPenTasks', args);
    assert.equal(result.success, false, String(args));
    assert.equal(result.retryable, false, result.error);
    assert.equal(env.sheets['ペン作業'].rows.length, 1);
  }
});

test('needle values reflect the treated group, and a kana-width edit does not reset a completed dose', () => {
  const env = lotFixture(), rows = env.sheets['ペン作業'].rows;
  env.sheets['種付'].rows.push(['TEST-B', day('2026-09-22')]);
  for (const [pen, types] of [['1001', ['去勢', '豚熱']], ['1', [doseName, 'ARBP']]]) {
    const { result } = env.send('recordPenTasks', [pen, types, treatmentDate]);
    assert.equal(result.success, true, result.error);
  }
  for (const [type, count, medicine, gauge] of [
    ['去勢', 10, '鉄剤', 20], ['豚熱', 10, '豚熱', 20],
    [doseName, 1, 'STREPSUIS', 16], ['ARBP', 1, 'ARBP', 16]
  ]) {
    const row = rows.find(r => r[2] === type);
    assert.ok(row[3]);
    assert.equal(row[4], count);
    assert.ok(row[5].includes(medicine), row[5]);
    assert.equal(row[6], gauge);
  }
  const renamed = 'ﾎﾟｰｼﾘｽSTREPSUIS　1回目';
  env.sheets['作業マスタ'].rows.find(row => row[1] === doseName)[1] = renamed;
  const sow = env.api.getInitialData_().penTaskList.find(row => row.penNo === '1');
  assert.equal(sow.tasks[renamed].state, 'done');
  assert.equal(sow.tasks[renamed].date, treatmentDate);
  assert.equal(rows.length, 5);
});
