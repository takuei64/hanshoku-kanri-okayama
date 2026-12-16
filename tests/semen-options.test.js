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
      const attrs = new Map(), handlers = new Map();
      nodes.set(id, {
        innerHTML: '', value: '',
        addEventListener: (name, handler) => handlers.set(name, handler),
        emit: (name, event) => handlers.get(name)(event),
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

test('both mating forms preselect the latest Tuesday or Saturday delivery, including year and leap-day boundaries', () => {
  const { context: c, node } = picker();
  for (const id of ['status-semen-chips', 'mating-semen-chips']) {
    for (const [matingDate, date, age] of [
      ['2026-12-15', '2026-12-14', 1], // Tuesday delivery
      ['2026-12-16', '2026-12-14', 2],
      ['2026-12-17', '2026-12-14', 3],
      ['2026-12-18', '2026-12-14', 4], // Friday batch is not here yet
      ['2026-12-19', '2026-12-18', 1], // Saturday delivery
      ['2026-12-20', '2026-12-18', 2],
      ['2026-12-21', '2026-12-18', 3], // Monday batch arrives tomorrow
      ['2027-01-01', '2026-12-28', 4],
      ['2027-01-02', '2027-01-01', 1],
      ['2024-03-01', '2024-02-26', 4]
    ]) {
      c.SemenCollection.mount(id, matingDate, null);
      assert.deepEqual(plain(c.SemenCollection.read(id)), { semenCollectionDate: date, semenAgeDays: age });
      assert.match(node(id).innerHTML, /自動選択/);
      assert.ok(node(id).innerHTML.includes(date));
      assert.equal((node(id).innerHTML.match(/aria-pressed="true"/g) || []).length, 1);
      assert.ok(node(id).innerHTML.includes('data-age="' + age + '" aria-pressed="true"'));
    }
  }
});

test('manual override survives another tap and same-day events, and resets on a new date or another mating', () => {
  const { context: c, node } = picker();
  for (const prefix of ['status', 'mating']) {
    const id = prefix + '-semen-chips', dateId = prefix + '-date';
    const input = node(dateId), chips = node(id);
    const tap = days => chips.emit('click', { target: { parentNode: { getAttribute: name => name === 'data-age' ? String(days) : null } } });
    input.value = '2026-12-18';
    c.SemenCollection.bind(id, dateId);
    c.SemenCollection.mount(id, input.value, null);
    tap(4);
    assert.equal(c.SemenCollection.read(id).semenAgeDays, 4);
    assert.match(chips.innerHTML, /自動選択/);
    tap(0);
    tap(0);
    input.emit('change');
    assert.doesNotMatch(chips.innerHTML, /自動選択/);
    assert.deepEqual(plain(c.SemenCollection.read(id)), { semenCollectionDate: '2026-12-18', semenAgeDays: 0 });
    input.value = '2026-12-19';
    input.emit('input');
    assert.match(chips.innerHTML, /自動選択/);
    assert.equal(c.SemenCollection.read(id).semenAgeDays, 1);
    tap(8);
    c.SemenCollection.mount(id, input.value, null);
    assert.equal(c.SemenCollection.read(id).semenAgeDays, 1);
    input.value = '';
    input.emit('change');
    assert.equal(c.SemenCollection.read(id), null);
    assert.doesNotMatch(chips.innerHTML, /data-age=/);
    input.value = '2026-12-21'; // No event received before submission.
    assert.deepEqual(plain(c.SemenCollection.read(id)), { semenCollectionDate: '2026-12-18', semenAgeDays: 3 });
    input.value = '2026-12-22';
    input.emit('change');
    assert.deepEqual(plain(c.SemenCollection.read(id)), { semenCollectionDate: '2026-12-21', semenAgeDays: 1 });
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
