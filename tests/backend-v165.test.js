const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

// In-memory fixtures reproduce the verified Kibi headers. Never contacts Google.
const FIXED_NOW = new Date('2026-12-11T12:00:00+09:00').getTime();
class FarmDate extends Date {
  constructor(...args) { super(...(args.length ? args : [FIXED_NOW])); }
  static now() { return FIXED_NOW; }
}
const day = value => new FarmDate(value + 'T00:00:00+09:00');
const plain = value => JSON.parse(JSON.stringify(value));
const HEADERS = {
  '種付': ['母豚番号', '種付日', '再発情', '流産', '分娩予定日', '妊娠鑑定', '備考', '離乳予定21日', 'pen'],
  '分娩': ['母豚番号', '分娩日', '総産子数', '死産', '備考'],
  '離乳': ['母豚番号', '離乳日', '離乳頭数', 'ほ育中の死亡頭数', '出荷予測日', '予測頭数\n事故10％', '備考'],
  '母豚記録': ['母豚番号', '耳刻No', '生年月日', '導入日', '導入産次', '廃用日', '豚熱ワクチン', '前回豚熱', '備考']
};

function fixture() {
  const state = { writes: [], held: false, cache: new Map(), properties: new Map(), sheets: {}, driveCalls: 0 };
  function sheet(name, initial = []) {
    const rows = initial.map(row => row.slice());
    const result = {
      rows,
      formulas: {},
      getLastRow: () => rows.length,
      getLastColumn: () => Math.max(0, ...rows.map(row => row.length)),
      getDataRange() { return this.getRange(1, 1, Math.max(1, rows.length), Math.max(1, this.getLastColumn())); },
      getRange(row, column, height = 1, width = 1) {
        if (typeof row === 'string') return { setNumberFormat() { return this; } };
        const range = {
          getValues: () => Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => rows[row - 1 + r]?.[column - 1 + c] ?? '')),
          getFormulas: () => Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => result.formulas[(row + r) + ':' + (column + c)] || '')),
          getDisplayValues() { return this.getValues().map(row => row.map(String)); },
          getValue() { return this.getValues()[0][0]; },
          setValues(values) {
            assert.equal(values.length, height); values.forEach(value => assert.equal(value.length, width));
            state.writes.push({ name, row, column, height, width });
            for (let r = 0; r < height; r++) {
              rows[row - 1 + r] ||= [];
              for (let c = 0; c < width; c++) rows[row - 1 + r][column - 1 + c] = values[r][c];
            }
            return range;
          },
          setValue(value) { return this.setValues([[value]]); },
          clearContent() { return this.setValues(Array.from({ length: height }, () => Array(width).fill(''))); },
          setFontWeight() { return this; }, setBackground() { return this; }, setFontColor() { return this; }, setNumberFormat() { return this; },
          createTextFinder(value) {
            return { matchEntireCell() { return this; }, useRegularExpression() { return this; }, findNext() {
              const found = rows.findIndex((item, index) => index >= row - 1 && index < row - 1 + height && String(item[column - 1]) === value);
              return found < 0 ? null : { getRow: () => found + 1 };
            } };
          }
        };
        return range;
      },
      appendRow(values) { return this.getRange(rows.length + 1, 1, 1, values.length).setValues([values]); },
      deleteRow(row) { state.writes.push({ name, deleted: row }); rows.splice(row - 1, 1); },
      setFrozenRows() {}, setColumnWidth() {}, hideSheet() {}
    };
    state.sheets[name] = result;
    return result;
  }
  sheet('繁殖管理', [['日付', '母豚No', 'ペンNo', 'BT値', 'ステータス'], [day('2026-12-01'), 'TEST-A', '1001', '', ''], [day('2026-12-08'), 'TEST-B', '1', 38, '']]);
  sheet('種付', [HEADERS['種付'], ['TEST-A', day('2026-08-20'), '', '', '=B2+114', 'check', 'old mating note', '=E2+21', '1']]);
  sheet('分娩', [HEADERS['分娩'], ['TEST-A', day('2026-12-01'), 12, 2, 'historical note']]);
  sheet('離乳', [HEADERS['離乳'], ['TEST-C', day('2026-11-20'), 9, 1, '=B2+120', '=C2*0.9', 'historical weaning note']]);
  sheet('母豚記録', [HEADERS['母豚記録'], ['TEST-A', 'ear-A', day('2025-01-01'), day('2025-08-01'), 2, '', 'vaccine', 'previous vaccine', 'master note']]);
  sheet('ペンマスタ', [['ペンNo', 'エリア'], ['1', '繁殖舎'], ['58', '繁殖舎'], ['1001', '分娩舎'], ['1011', '分娩舎']]);
  sheet('作業マスタ', [['区分', '作業', '日数', '順序', '有効'], ['繁殖舎', 'KIBI-TASK', 7, 1, true]]);
  sheet('ほ育事故', [['母豚番号', '日付', '頭数']]);
  const ss = { getSheetByName: name => state.sheets[name] || null, insertSheet: name => { state.writes.push({ inserted: name }); return sheet(name); } };
  const cache = {
    get: key => key.startsWith('auth_token_') ? '1' : state.cache.get(key) ?? null,
    put: (key, value) => state.cache.set(key, value), remove: key => state.cache.delete(key),
    getAll: keys => Object.fromEntries(keys.filter(key => state.cache.has(key)).map(key => [key, state.cache.get(key)])),
    putAll: object => Object.entries(object).forEach(([key, value]) => state.cache.set(key, value))
  };
  const api = {
    Date: FarmDate, Math, Number, String, JSON, Array, Object, isFinite, isNaN,
    CacheService: { getScriptCache: () => cache },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => state.properties.get(key) ?? null, setProperty: (key, value) => state.properties.set(key, value) }) },
    SpreadsheetApp: { openById: () => ss, flush() {} },
    LockService: { getScriptLock: () => ({
      waitLock() { if (state.held) throw new Error('Nested lock'); state.held = true; },
      tryLock() { if (state.held) return false; state.held = true; return true; }, releaseLock() { state.held = false; }
    }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (_algorithm, value) => Array.from(crypto.createHash('sha256').update(value).digest()),
      formatDate(date, _zone, format) {
        const shifted = new Date(date.getTime() + 9 * 3600000).toISOString();
        return format === 'HH:mm' ? shifted.slice(11, 16) : format === 'yyyy-MM' ? shifted.slice(0, 7) : shifted.slice(0, 10);
      }
    },
    DriveApp: { getFileById() { state.driveCalls++; throw new Error('Drive must not be used by reads'); } }
  };
  vm.createContext(api);
  for (const filename of ['config.js', '補助関数.js', 'auth.js', 'offline_sync.js', 'api_breeding.js', 'api_pentask.js', 'api_reproductive_history.js', 'api_sow.js', 'api_production_analysis.js', 'api_semen_maker.js', 'api_mating_plan.js', 'api_nursing.js', 'sow_history_index.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script-project', filename), 'utf8'), api, { filename });
  }
  state.api = api; state.sheet = sheet; state.ss = ss;
  state.send = (type, args, extra = {}) => {
    const operation = { id: 'test-' + crypto.randomUUID(), type, args, ...extra };
    return { operation, result: api.executeQueuedOperation(operation, 'mock-token') };
  };
  return state;
}

test('initial data derives existing sows without an index and does not create sheets or export Drive', () => {
  const env = fixture();
  const data = env.api.getInitialData('mock-token');
  assert.deepEqual(plain(data.locationList.map(row => row.sowNo)).sort(), ['TEST-A', 'TEST-B']);
  assert.equal(data.nursingList[0].sowNo, 'TEST-A');
  assert.equal(data.sowCards['TEST-A'].info.introductionParity, 2);
  assert.equal(data.sowMasterReadOnly, false);
  assert.equal(data.penTaskConfig.breedingTypes[0], 'KIBI-TASK');
  assert.deepEqual(plain(data.semenMakers.map(maker => maker.name)), ['全農デュロック', 'ハイポーデュロック']);
  assert.equal(env.writes.length, 0);
  assert.equal(env.sheets['母豚現在状況'], undefined);
  const bundle = env.api.getSowHistoryBundle('mock-token');
  assert.ok(bundle.buckets.length);
  assert.equal(env.driveCalls, 0);
  assert.equal(env.writes.length, 0);
  assert.equal(env.api.warmSowHistory('mock-token').ok, true);
  const report = env.api.getMatingLotReport('mock-token');
  assert.equal(report.currentCount, 2);
  const cycle = report.lots.flatMap(lot => lot.rows).find(row => row.sowNo === 'TEST-A');
  assert.equal(cycle.farrowing.totalBorn, 12);
  assert.equal(cycle.farrowing.stillTotal, 2);
  assert.equal(cycle.farrowing.memo, 'historical note');
  assert.equal(env.driveCalls, 0);
  assert.equal(env.writes.length, 0);
});

test('mating metadata appends named columns beyond existing I and preserves historical formulas', () => {
  const env = fixture(), before = plain(env.sheets['種付'].rows);
  const { operation, result } = env.send('recordMating', ['TEST-B', '2026-12-11'], { semenCollectionDate: '2026-12-09', semenAgeDays: 2, semenMaker: '全農デュロック' });
  assert.equal(result.success, true, result.error);
  const rows = env.sheets['種付'].rows, header = rows[0], latest = rows[2];
  assert.deepEqual(plain(rows[1]), before[1]);
  assert.deepEqual(header.slice(0, 9), HEADERS['種付']);
  assert.ok(header.indexOf('精液採取日') >= 9);
  assert.equal(latest[header.indexOf('精液日齢')], 2);
  assert.equal(latest[header.indexOf('精液メーカー')], '全農デュロック');
  assert.ok(!env.writes.some(write => write.name === '種付' && write.row > 1 && write.column >= 5 && write.column <= 9));
  assert.equal(env.api.executeQueuedOperation(operation, 'mock-token').duplicate, true);
  assert.equal(rows.length, 3);
  assert.equal(env.api.getCurrentStatusRows_(env.ss).length, 2);
});

test('farrowing split counts coexist with existing E notes and remain coherent through legacy edits', () => {
  const env = fixture(), oldNote = env.sheets['分娩'].rows[1][4];
  const saved = env.send('recordFarrowing', ['TEST-B', '2026-12-11', 14, 2, 1, '中', '小', 'new note']);
  assert.equal(saved.result.success, true, saved.result.error);
  const rows = env.sheets['分娩'].rows, header = rows[0];
  assert.equal(header[4], '備考'); assert.equal(rows[1][4], oldNote);
  assert.equal(rows[2][4], 'new note'); assert.equal(rows[2][3], 3);
  assert.equal(rows[2][header.indexOf('死産白子')], 2);
  assert.equal(rows[2][header.indexOf('死産黒子')], 1);
  assert.equal(env.api.updateFarrowingRecord('TEST-B', '2026-12-11', 14, 3, '2026-12-11', 14, 4, 'mock-token').success, true);
  assert.equal(rows[2][header.indexOf('死産白子')], 3);
  assert.equal(rows[2][header.indexOf('死産黒子')], 1);
  const detail = env.api.buildFarrowingHistoryBySow_(env.ss)['TEST-B'][0];
  assert.equal(detail.stillTotal, 4); assert.equal(detail.memo, 'new note');
  assert.equal(env.api.updateFarrowingRecord('TEST-B', '2026-12-11', 14, 4, '2026-12-11', 14, 0, 'mock-token').success, false);
  assert.equal(rows[2][3], 4);
});

test('independent nursing weaning keeps pen/status, writes memo to G, and legacy weaning still moves', () => {
  const env = fixture(), before = plain(env.sheets['繁殖管理'].rows), oldWeaning = plain(env.sheets['離乳'].rows[1]);
  const saved = env.send('recordNursingWeaning', ['TEST-A', '2026-12-11', 9, 1, 'weaning note']);
  assert.equal(saved.result.success, true, saved.result.error);
  assert.deepEqual(plain(env.sheets['繁殖管理'].rows), before);
  assert.deepEqual(plain(env.sheets['離乳'].rows[1]), oldWeaning);
  assert.equal(env.sheets['離乳'].rows[2][6], 'weaning note');
  assert.ok(!env.writes.some(write => write.name === '離乳' && write.row > 1 && [5, 6].includes(write.column)));
  const moved = env.send('recordWeaning', ['TEST-A', '2026-12-11', 9, '58']);
  assert.equal(moved.result.success, true, moved.result.error);
  assert.equal(env.api.getCurrentStatusRows_(env.ss).find(row => row.sowNo === 'TEST-A').penNo, '58');
});

test('nursing death writes both records once and the nursing summary counts the death once', () => {
  const env = fixture();
  assert.equal(env.send('recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-02', 10, '中', 'group']).result.success, true);
  const saved = env.send('recordNursingEvent', ['TEST-A', '2026-12-01', '2026-12-10', '死亡', 1, '圧死', '', 'memo']);
  assert.equal(saved.result.success, true, saved.result.error);
  assert.equal(env.api.executeQueuedOperation(saved.operation, 'mock-token').duplicate, true);
  const nursing = env.api.buildNursingList_(env.ss, env.api.getCurrentStatusRows_(env.ss))[0];
  assert.equal(nursing.deaths, 1); assert.equal(nursing.currentCount, 9);
  assert.equal(env.sheets['ほ育事故'].rows.length, 2);
  assert.equal(env.sheets['ほ育事故'].rows[1][4], '');
});

test('sow master edit and duplicate batch preserve arrival/vaccine fields and use parity E', () => {
  const env = fixture(), original = env.sheets['母豚記録'].rows[1].slice();
  const saved = env.send('upsertSowMaster', ['TEST-A', '2025-01-02', 'new-ear', 3]);
  assert.equal(saved.result.success, true, saved.result.error);
  const row = env.sheets['母豚記録'].rows[1];
  assert.equal(row[3], original[3]); assert.equal(row[4], 3);
  assert.deepEqual(row.slice(5), original.slice(5));
  assert.equal(env.api.getSowCard('TEST-A', 'mock-token').info.introductionParity, 3);
  const batch = env.send('batchUpsertSowMaster', [[{ sowNo: 'TEST-NEW', birthDate: '2025-02-01', earTag: 'one', introductionParity: 0 }, { sowNo: 'TEST-NEW', earTag: 'two' }]]);
  assert.equal(batch.result.success, true, batch.result.error);
  assert.equal(env.sheets['母豚記録'].rows.filter(row => row[0] === 'TEST-NEW').length, 1);
  assert.equal(env.sheets['母豚記録'].rows.at(-1)[1], 'two');
});

test('abortion and its deletion update the correct mating cycle; BT deletion invalidates cached history', () => {
  const env = fixture();
  assert.equal(env.send('recordMating', ['TEST-B', '2026-12-01']).result.success, true);
  const abortion = env.send('recordStatusChange', ['TEST-B', '流産', '2026-12-10']);
  assert.equal(abortion.result.success, true, abortion.result.error);
  assert.equal(env.api.toDateString(env.sheets['種付'].rows.at(-1)[3]), '2026-12-10');
  const empty = env.api.getCurrentStatusRows_(env.ss).find(row => row.sowNo === 'TEST-B');
  assert.equal(empty.matingStatus, '流産');
  assert.equal(env.api.getSowCard('TEST-B', 'mock-token').timeline.some(event => event._status === '流産'), true);
  assert.equal(env.send('deleteBreedingRecord', ['TEST-B', '2026-12-10', '', '', '流産']).result.success, true);
  assert.equal(env.sheets['種付'].rows.at(-1)[3], '');
  assert.equal(env.send('deleteBreedingRecord', ['TEST-B', '2026-12-08', '', 38, '']).result.success, true);
  assert.equal(env.api.getSowCard('TEST-B', 'mock-token').timeline.some(event => event._bt === 38), false);
});

test('mating plan is separate from actual mating and maker defaults do not overwrite saved choices', () => {
  const env = fixture(), matingCount = env.sheets['種付'].rows.length;
  const plan = env.send('recordMatingPlan', ['TEST-B', '1', '2026-12-11', '朝']);
  assert.equal(plan.result.success, true, plan.result.error);
  assert.equal(env.api.executeQueuedOperation(plan.operation, 'mock-token').duplicate, true);
  assert.equal(env.sheets['種付'].rows.length, matingCount);
  assert.equal(env.api.getInitialData('mock-token').matingPlanList.length, 1);
  assert.equal(env.send('deleteMatingPlan', ['TEST-B', '2026-12-11']).result.success, true);
  assert.equal(env.send('saveSemenMakers', [[{ name: 'ハイポーデュロック', color: 'orange', active: true }]]).result.success, true);
  assert.deepEqual(plain(env.api.getSemenMakers('mock-token').makers.map(maker => maker.name)), ['ハイポーデュロック']);
});

test('farrowing correction migrates nursing cycle references while preserving recorded events and retry safety', () => {
  const env = fixture();
  assert.equal(env.send('recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-02', 10, '中', 'group']).result.success, true);
  assert.equal(env.send('recordNursingEvent', ['TEST-A', '2026-12-01', '2026-12-03', '里子入', 2, '', '', 'foster']).result.success, true);
  assert.equal(env.send('recordNursingEvent', ['TEST-A', '2026-12-01', '2026-12-04', '死亡', 1, '圧死', '', 'death']).result.success, true);
  const before = plain(env.sheets['哺乳群編成'].rows), accidentBefore = plain(env.sheets['ほ育事故'].rows);
  const changed = env.send('updateFarrowingRecord', ['TEST-A', '2026-12-01', 12, 2, '2026-11-30', 13, 2]);
  assert.equal(changed.result.success, true, changed.result.error);
  assert.equal(env.api.executeQueuedOperation(changed.operation, 'mock-token').duplicate, true);
  for (let i = 1; i < before.length; i++) {
    assert.equal(env.api.toDateString(env.sheets['哺乳群編成'].rows[i][1]), '2026-11-30');
    assert.deepEqual(plain(env.sheets['哺乳群編成'].rows[i].slice(2)), before[i].slice(2));
  }
  assert.deepEqual(plain(env.sheets['ほ育事故'].rows), accidentBefore);
  const item = env.api.getInitialData('mock-token').nursingList.find(row => row.sowNo === 'TEST-A');
  assert.equal(item.farrowDate, '2026-11-30'); assert.equal(item.groupCount, 10);
  assert.equal(item.fosterIn, 2); assert.equal(item.deaths, 1); assert.equal(item.currentCount, 11);
  assert.equal(env.send('deleteFarrowingRecord', ['TEST-A', '2026-11-30', 13, 2]).result.success, true);
  assert.equal(env.api.getInitialData('mock-token').nursingList.some(row => row.sowNo === 'TEST-A'), false);
  assert.equal(env.sheets['哺乳群編成'].rows.length, before.length);
  assert.deepEqual(plain(env.sheets['ほ育事故'].rows), accidentBefore);
});

test('ambiguous farrowing corrections and dates after linked events fail before business writes', () => {
  for (const scenario of ['linked-before-birth', 'same-old-date', 'existing-new-date', 'legacy-death', 'weaning']) {
    const env = fixture();
    assert.equal(env.send('recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-02', 10, '中', 'keep']).result.success, true);
    let newDate = '2026-11-30';
    if (scenario === 'linked-before-birth') newDate = '2026-12-03';
    if (scenario === 'same-old-date') env.sheets['分娩'].rows.push(['TEST-A', day('2026-12-01'), 11, 1, 'other']);
    if (scenario === 'existing-new-date') env.sheets['分娩'].rows.push(['TEST-A', day(newDate), 11, 1, 'other']);
    if (scenario === 'legacy-death') { newDate = '2026-12-02'; env.sheets['ほ育事故'].rows.push(['TEST-A', day('2026-12-01'), 1]); }
    if (scenario === 'weaning') { newDate = '2026-12-02'; env.sheets['離乳'].rows.push(['TEST-A', day('2026-12-01'), 9, 1]); }
    const names = ['分娩', '哺乳群編成', 'ほ育事故', '離乳'];
    const before = names.map(name => plain(env.sheets[name].rows));
    const result = env.send('updateFarrowingRecord', ['TEST-A', '2026-12-01', 12, 2, newDate, 12, 2]).result;
    assert.equal(result.success, false, scenario);
    assert.equal(result.errorKind, 'permanent', scenario + ': ' + result.error);
    assert.deepEqual(names.map(name => plain(env.sheets[name].rows)), before, scenario);
  }
});

test('independent weaning correction stays in its birth cycle and deletion keeps nursing histories', () => {
  const env = fixture(), breedingBefore = plain(env.sheets['繁殖管理'].rows);
  assert.equal(env.send('recordNursingWeaning', ['TEST-A', '2026-12-10', 9, 1, 'memo']).result.success, true);
  const corrected = env.send('updateWeaningRecord', ['TEST-A', '2026-12-10', 9, 1, '2026-12-11', 8, 2]).result;
  assert.equal(corrected.success, true, corrected.error);
  let item = env.api.getInitialData('mock-token').nursingList.find(row => row.sowNo === 'TEST-A');
  assert.equal(item.weaning.date, '2026-12-11'); assert.equal(item.weaning.weaned, 8); assert.equal(item.weaning.memo, 'memo');
  const invalid = env.send('updateWeaningRecord', ['TEST-A', '2026-12-11', 8, 2, '2026-11-30', 8, 2]).result;
  assert.equal(invalid.success, false); assert.equal(invalid.errorKind, 'permanent');
  assert.equal(env.send('deleteWeaningRecord', ['TEST-A', '2026-12-11', 8, 2]).result.success, true);
  item = env.api.getInitialData('mock-token').nursingList.find(row => row.sowNo === 'TEST-A');
  assert.equal(item.weaning, null);
  assert.deepEqual(plain(env.sheets['繁殖管理'].rows), breedingBefore);
});

test('retirement hides cached mating plans and nursing while retaining their source history', () => {
  const env = fixture();
  assert.equal(env.send('recordMatingPlan', ['TEST-A', '1001', '2026-12-11', '朝']).result.success, true);
  assert.equal(env.send('recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-02', 10, '中', 'keep']).result.success, true);
  assert.equal(env.api.getInitialDataCached('mock-token').matingPlanList.length, 1);
  const planBefore = plain(env.sheets['種付リスト'].rows), nursingBefore = plain(env.sheets['哺乳群編成'].rows);
  assert.equal(env.send('recordStatusChange', ['TEST-A', '廃用', '2026-12-11']).result.success, true);
  const refreshed = env.api.getInitialDataCached('mock-token');
  assert.equal(refreshed.matingPlanList.length, 0);
  assert.equal(refreshed.nursingList.some(row => row.sowNo === 'TEST-A'), false);
  assert.deepEqual(plain(env.sheets['種付リスト'].rows), planBefore);
  assert.deepEqual(plain(env.sheets['哺乳群編成'].rows), nursingBefore);
});

test('delayed nursing writes reject stale or deleted birth references without saving group, foster, or death rows', () => {
  for (const operation of [
    ['recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-03', 10, '中', 'late group']],
    ['recordNursingEvent', ['TEST-A', '2026-12-01', '2026-12-03', '里子入', 2, '', '', 'late foster']],
    ['recordNursingEvent', ['TEST-A', '2026-12-01', '2026-12-03', '死亡', 1, '圧死', '', 'late death']]
  ]) {
    const env = fixture();
    assert.equal(env.send('updateFarrowingRecord', ['TEST-A', '2026-12-01', 12, 2, '2026-11-30', 12, 2]).result.success, true);
    const accidentBefore = plain(env.sheets['ほ育事故'].rows), writeStart = env.writes.length;
    const result = env.send(operation[0], operation[1]).result;
    assert.equal(result.success, false, operation[0]); assert.equal(result.errorKind, 'permanent');
    assert.equal(result.retryable, false); assert.match(result.error, /確認してください/);
    assert.equal(env.sheets['哺乳群編成'], undefined);
    assert.deepEqual(plain(env.sheets['ほ育事故'].rows), accidentBefore);
    assert.equal(env.writes.slice(writeStart).filter(write => write.name !== 'アプリ同期履歴' && write.inserted !== 'アプリ同期履歴').length, 0);
    assert.equal(env.api.getInitialData('mock-token').nursingList[0].fosterIn, 0);
  }
  const deleted = fixture();
  assert.equal(deleted.send('deleteFarrowingRecord', ['TEST-A', '2026-12-01', 12, 2]).result.success, true);
  assert.equal(deleted.send('recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-03', 10, '中', 'late']).result.errorKind, 'permanent');
  assert.equal(deleted.sheets['哺乳群編成'], undefined);
});

test('nursing accepts a valid historic cycle but rejects events crossing into the next birth cycle', () => {
  const env = fixture();
  env.sheets['分娩'].rows.push(['TEST-A', day('2026-12-10'), 13, 1, 'next cycle']);
  const valid = env.send('recordNursingGroup', ['TEST-A', '2026-12-01', '2026-12-03', 10, '中', 'historic']);
  assert.equal(valid.result.success, true, valid.result.error);
  const before = plain(env.sheets['哺乳群編成'].rows), accidentBefore = plain(env.sheets['ほ育事故'].rows);
  const invalid = env.send('recordNursingEvent', ['TEST-A', '2026-12-01', '2026-12-11', '死亡', 1, '圧死', '', 'wrong cycle']);
  assert.equal(invalid.result.errorKind, 'permanent');
  assert.deepEqual(plain(env.sheets['哺乳群編成'].rows), before);
  assert.deepEqual(plain(env.sheets['ほ育事故'].rows), accidentBefore);
});

test('formula-backed sow master stays readable and both individual and batch writes stop before mutation', () => {
  const env = fixture();
  const formula = '=QUERY(IMPORTRANGE("mock-production-source", "母豚記録!A:I"), "select * where Col1 is not null", 1)';
  env.sheets['母豚記録'].formulas['1:1'] = formula;
  const before = plain(env.sheets['母豚記録'].rows);
  assert.equal(env.api.getInitialDataCached('mock-token').sowMasterReadOnly, true);
  assert.equal(env.api.getSowCard('TEST-A', 'mock-token').info.introductionParity, 2);
  const requests = [
    ['upsertSowMaster', ['TEST-A', '2025-02-01', 'new-ear', 3]],
    ['batchUpsertSowMaster', [[{ sowNo: 'TEST-A', earTag: 'updated' }, { sowNo: 'TEST-NEW', birthDate: '2025-02-01' }]]]
  ];
  for (const [type, args] of requests) {
    const start = env.writes.length;
    const saved = env.send(type, args);
    assert.equal(saved.result.success, false); assert.equal(saved.result.errorKind, 'permanent');
    assert.equal(saved.result.retryable, false); assert.match(saved.result.error, /原本で編集/);
    assert.equal(env.api.executeQueuedOperation(saved.operation, 'mock-token').success, false);
    assert.deepEqual(plain(env.sheets['母豚記録'].rows), before);
    assert.equal(env.sheets['母豚記録'].formulas['1:1'], formula);
    assert.equal(env.writes.slice(start).filter(write => write.name !== 'アプリ同期履歴' && write.inserted !== 'アプリ同期履歴').length, 0);
  }
  assert.equal(env.api.upsertSowMaster('TEST-A', '', 'direct', '', 'mock-token').success, false);
  assert.equal(env.api.batchUpsertSowMaster([{ sowNo: 'TEST-NEW', earTag: 'direct' }], 'mock-token').success, false);
  assert.deepEqual(plain(env.sheets['母豚記録'].rows), before);
});
