const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const plain = value => JSON.parse(JSON.stringify(value));

function picker() {
  const nodes = new Map();
  const saved = new Map();
  const node = id => {
    if (!nodes.has(id)) {
      const attrs = new Map();
      nodes.set(id, {
        innerHTML: '', addEventListener() {},
        setAttribute: (name, value) => attrs.set(name, String(value)),
        getAttribute: name => attrs.has(name) ? attrs.get(name) : null
      });
    }
    return nodes.get(id);
  };
  const context = vm.createContext({
    Date, JSON, Math,
    document: { getElementById: node },
    localStorage: { getItem: key => saved.get(key) || null, setItem: (key, value) => saved.set(key, String(value)) }
  });
  for (const filename of ['js_semenmaker.js', 'js_breeding.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, filename), 'utf8'), context);
  }
  return { context, node };
}

test('both mating forms offer the two makers without an unselected chip and reset to Zennoh', () => {
  const { context: c, node } = picker();
  for (const id of ['status-maker-chips', 'mating-maker-chips']) {
    c.SemenMaker.open(id);
    assert.equal(c.SemenMaker.read(id), '全農デュロック');
    assert.equal((node(id).innerHTML.match(/data-maker-index=/g) || []).length, 2);
    assert.doesNotMatch(node(id).innerHTML, /未選択|maker-none|data-maker-index="-1"/);
    c.SemenMaker.select(id, 'ハイポーデュロック');
    assert.equal(c.SemenMaker.read(id), 'ハイポーデュロック');
    c.SemenMaker.open(id);
    assert.equal(c.SemenMaker.read(id), '全農デュロック');
  }
});

test('collection choices end at eight days and preserve the selected date across a month boundary', () => {
  const { context: c, node } = picker();
  for (const id of ['status-semen-chips', 'mating-semen-chips']) {
    c.SemenCollection.mount(id, '2026-12-04', 8);
    const ages = [...node(id).innerHTML.matchAll(/data-age="(\d+)"/g)].map(match => Number(match[1]));
    assert.deepEqual(ages, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(plain(c.SemenCollection.read(id)), { semenCollectionDate: '2026-11-26', semenAgeDays: 8 });
    c.SemenCollection.mount(id, '2026-12-05', 8);
    assert.deepEqual(plain(c.SemenCollection.read(id)), { semenCollectionDate: '2026-11-27', semenAgeDays: 8 });
    c.SemenCollection.mount(id, '2026-12-05', 14);
    assert.equal(c.SemenCollection.read(id), null, 'older dates cannot be selected by a new form');
  }
});

test('older saved semen metadata remains valid for queued replay despite the shorter new-input choices', () => {
  const { context: c } = picker();
  for (const filename of ['apps-script-project/api_breeding.js', 'apps-script-project/offline_sync.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, filename), 'utf8'), c);
  }
  const operation = {
    id: 'saved-operation-14', type: 'recordMating', args: ['900', '2026-12-11'],
    semenMaker: '全農デュロック', semenCollectionDate: '2026-11-27', semenAgeDays: 14
  };
  const options = c.queuedMatingOptions_(operation);
  assert.equal(c.validateQueuedOperation_(operation), '');
  assert.deepEqual(plain(options), {
    semenMaker: '全農デュロック', semenCollectionDate: '2026-11-27', semenAgeDays: 14
  });
  assert.deepEqual(plain(c.parseMatingSemen_(options, '2026-12-11')), {
    semenCollectionDate: '2026-11-27', semenAgeDays: 14
  });
  assert.match(c.SemenCollection.toastSuffix(options), /14日齢/);
});
