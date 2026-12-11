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
