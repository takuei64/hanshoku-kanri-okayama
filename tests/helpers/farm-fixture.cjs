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
  for (const filename of ['config.js', '補助関数.js', 'auth.js', 'offline_sync.js', 'api_breeding.js', 'api_pentask.js', 'api_reproductive_history.js', 'api_sow.js', 'api_production_analysis.js', 'api_semen_maker.js', 'api_mating_plan.js', 'api_nursing.js', 'sow_history_index.js', 'sow_master_link.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../..', 'apps-script-project', filename), 'utf8'), api, { filename });
  }
  state.api = api; state.sheet = sheet; state.ss = ss;
  state.send = (type, args, extra = {}) => {
    const operation = { id: 'test-' + crypto.randomUUID(), type, args, ...extra };
    return { operation, result: api.executeQueuedOperation(operation, 'mock-token') };
  };
  return state;
}

module.exports = { fixture, day, plain, HEADERS };
