const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function screen() {
  const elements = new Map();
  const notices = [], opened = [], queued = [];
  const node = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', innerHTML: '', value: '' });
    return elements.get(id);
  };
  let snapshot = null;
  const c = vm.createContext({
    document: { getElementById: node },
    App: { readSnapshot: () => snapshot, toast: text => notices.push(text), showModal: id => opened.push(id), setDateDefault() {} },
    SowLocation: { list: [] },
    OfflineSync: { enqueueDurably: (...args) => { queued.push(args); return 'operation'; } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js_nursing.js'), 'utf8'), c);
  return { c, node, notices, opened, queued, setSnapshot: data => { snapshot = data; } };
}

function nursing(sowNo, penNo, weaning = null) {
  return { sowNo, penNo, area: penNo.startsWith('100') ? '分娩舎' : '繁殖舎', farrowDate: '2026-11-28', ageDays: 13,
    liveBorn: 10, groupCount: null, sizeClass: '', fosterIn: 0, fosterOut: 0, deaths: 0, currentCount: 10, events: [], weaning };
}

test('only current farrowing-pen mothers without a weaning record appear; historical records remain intact', () => {
  const env = screen();
  const weaned = { date: '2026-12-08', weaned: 9, deaths: 1 };
  env.c.Nursing.list = [nursing('28', '13'), nursing('8', '15', weaned), nursing('23', '16', weaned),
    nursing('75', '17', weaned), nursing('77', '18', weaned), nursing('72', '19', weaned), nursing('71', '1002'), nursing('22', '1003')];
  const original = JSON.stringify(env.c.Nursing.list);
  env.c.Nursing.render();
  assert.equal(env.node('farrow-subtab-nursing-count').textContent, '（2）');
  assert.deepEqual(Array.from(env.c.Nursing.activeList(), item => item.sowNo), ['71', '22']);
  assert.match(env.node('nursing-list').innerHTML, /No\.71/);
  assert.match(env.node('nursing-list').innerHTML, /No\.22/);
  assert.doesNotMatch(env.node('nursing-list').innerHTML, /No\.(28|8|23|75|77|72)</);
  assert.equal(JSON.stringify(env.c.Nursing.list), original);
  assert.equal(env.c.Nursing.findItem('8').weaning.weaned, 9);

  env.node('nursing-search').value = '1002';
  env.c.Nursing.render();
  assert.equal(env.node('farrow-subtab-nursing-count').textContent, '（2）');
  assert.match(env.node('nursing-list').innerHTML, /No\.71/);
  assert.doesNotMatch(env.node('nursing-list').innerHTML, /No\.22/);
});

test('recording weaning immediately removes the card and count without discarding its history', () => {
  const env = screen();
  env.c.Nursing.list = [nursing('71', '1002')];
  env.c.Nursing.render();
  assert.equal(env.node('farrow-subtab-nursing-count').textContent, '（1）');
  env.c.Nursing.applyWeaningLocal('71', '2026-12-11', 9, 1, 'saved offline');
  assert.equal(env.node('farrow-subtab-nursing-count').textContent, '');
  assert.doesNotMatch(env.node('nursing-list').innerHTML, /nursing-card/);
  assert.match(env.node('nursing-list').innerHTML, /哺乳中の母豚がいません/);
  assert.equal(env.c.Nursing.list.length, 1);
  assert.equal(env.c.Nursing.findItem('71').weaning.weaned, 9);
  env.c.Nursing.openWeaningModal('71');
  assert.equal(env.opened.length, 0);
  assert.match(env.notices.at(-1), /登録済み/);
});

test('current location overrides a stale nursing snapshot for visibility, search, and pen display', () => {
  const env = screen();
  env.c.Nursing.list = [nursing('28', '1001'), nursing('71', '1002'), nursing('22', '1003')];
  env.c.SowLocation.list = [{ sowNo: 28, penNo: '13', area: '繁殖舎' }, { sowNo: '71', penNo: '1004', area: '分娩舎' }];
  env.c.Nursing.render();
  assert.equal(env.node('farrow-subtab-nursing-count').textContent, '（2）');
  assert.doesNotMatch(env.node('nursing-list').innerHTML, /No\.28/);
  assert.match(env.node('nursing-list').innerHTML, /Pen 1004/);
  assert.match(env.node('nursing-list').innerHTML, /No\.22/);
  env.node('nursing-search').value = '1004';
  env.c.Nursing.render();
  assert.match(env.node('nursing-list').innerHTML, /No\.71/);
  env.node('nursing-search').value = '1002';
  env.c.Nursing.render();
  assert.match(env.node('nursing-list').innerHTML, /該当する哺乳中の母豚がいません/);
});

test('an already-open weaning form rejects a saved weaning record from the same cycle in another screen', async () => {
  const env = screen();
  env.c.Nursing.list = [nursing('71', '1002')];
  env.c.Nursing.openWeaningModal('71');
  env.node('wean-date').value = '2026-12-11';
  env.node('wean-count').value = '9';
  env.node('wean-deaths').value = '1';
  env.setSnapshot({ nursingList: [nursing('71', '1002', { date: '2026-12-11', weaned: 9, deaths: 1 })] });
  await env.c.Nursing.submitWeaning();
  assert.equal(env.queued.length, 0);
  assert.match(env.notices.at(-1), /登録済み/);
  env.setSnapshot({ nursingList: [{ ...nursing('71', '1002', { date: '2026-07-11', weaned: 9 }), farrowDate: '2026-06-28' }] });
  assert.equal(env.c.Nursing.recordedWeaning('71'), null);
});
