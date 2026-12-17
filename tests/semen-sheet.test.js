const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture, HEADERS, plain } = require('./helpers/farm-fixture.cjs');

// 種付台帳の既存のJ・K列は見出しなし。精液の3項目はL〜N列。
const header = [...HEADERS['種付'], '', '', '精液メーカー', '精液採取日', '精液日齢'];

// 実際の入力・端末保存・送信用データ作成を通し、通信は行わない。
async function queuedMating(form, date, manualAge) {
  const elements = new Map(), storage = new Map();
  function node(id) {
    if (!elements.has(id)) {
      const attrs = new Map();
      elements.set(id, {
        setAttribute: (key, value) => attrs.set(key, String(value)),
        getAttribute: key => attrs.get(key) ?? null,
        addEventListener(name, fn) { this[name] = fn; }
      });
    }
    return elements.get(id);
  }
  const client = vm.createContext({
    window: {}, document: { getElementById: node }, setTimeout() {},
    localStorage: {
      get length() { return storage.size; }, key: index => [...storage.keys()][index],
      getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value))
    },
    App: {
      setDateDefault(id) { node(id).value = date; },
      showModal() {}, hideModal() {}, toast() {}, captureSnapshot() {}
    }
  });
  for (const file of ['js_semenmaker.js', 'js_breeding.js', 'js_sow.js', 'js_offline.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), client, { filename: file });
  }
  client.Mating.applyLocal = () => {}; // 一覧の描画だけ省略
  if (form === 'status') client.Breeding.openMatingModal('TEST-B');
  else client.Mating.open('TEST-B');
  if (manualAge !== undefined) {
    const chips = node(form + '-semen-chips');
    assert.ok(chips.innerHTML.includes('data-age="' + manualAge + '"'));
    chips.click({ target: { getAttribute: key => key === 'data-age' ? String(manualAge) : null } });
  }
  if (form === 'status') await client.Breeding.confirmStatus();
  else await client.Mating.submit();
  const queue = client.OfflineSync.loadQueue();
  assert.equal(queue.length, 1);
  return plain(client.OfflineSync.operationPayload(queue[0]));
}

for (const form of ['status', 'mating']) {
  test(form + ' → 種付台帳 L〜N列で火・土の自動選択と前週金曜の手動選択を再送後まで保持する', async () => {
    for (const [date, manualAge, collected, age] of [
      ['2026-12-15', undefined, '2026-12-14', 1],
      ['2026-12-15', 4, '2026-12-11', 4], // 金曜を1日目と数えると火曜は5日目
      ['2026-12-19', undefined, '2026-12-18', 1]
    ]) {
      const env = fixture();
      const sheet = env.sheets['種付'];
      sheet.rows[0] = header.slice();
      const history = plain(sheet.rows);
      const op = await queuedMating(form, date, manualAge);
      assert.deepEqual(op.args, ['TEST-B', date]);
      assert.equal(op.semenCollectionDate, collected);
      assert.equal(op.semenAgeDays, age);
      const result = env.api.executeQueuedOperation(op, 'mock-token');
      assert.equal(result.success, true, result.error);
      assert.equal(env.api.executeQueuedOperation(plain(op), 'mock-token').duplicate, true);
      assert.equal(sheet.rows.length, 3);
      assert.deepEqual(plain(sheet.rows.slice(0, 2)), history);
      const row = sheet.getRange(3, 1, 1, 14).getValues()[0];
      assert.equal(row[0], 'TEST-B');
      assert.equal(env.api.toDateString(row[1]), date);
      assert.deepEqual(row.slice(4, 11), Array(7).fill(''));
      assert.deepEqual(row.slice(11), ['全農デュロック', collected, age]);
      const saved = env.api.getSowCard('TEST-B', 'mock-token').timeline.filter(e => e.event === '種付');
      assert.deepEqual(plain(saved.map(e => [e.date, e.semenCollectionDate, e.semenAgeDays])), [[date, collected, age]]);
    }
  });
}
