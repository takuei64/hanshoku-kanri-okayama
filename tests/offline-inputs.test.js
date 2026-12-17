const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const domains = ['breeding', 'sow', 'farrowing', 'weaning', 'pentask', 'postmating', 'reheatcheck', 'pregcheck', 'nursing', 'semenmaker'];
const copy = value => JSON.parse(JSON.stringify(value));

// Isolate screen behavior from transport. The queue contract is: persist first,
// then applyLocal, then snapshot. Transport / storage tests exercise that contract separately.
function screens({ failSave = false, saved = new Map() } = {}) {
  const elements = new Map();
  const hidden = [];
  const notices = [];
  const node = id => {
    if (!elements.has(id)) {
      const attrs = new Map();
      elements.set(id, { value: '', textContent: '', innerHTML: '', style: {}, classList: { contains: () => false, toggle() {} }, disabled: false,
        setAttribute: (key, value) => attrs.set(key, String(value)), getAttribute: key => attrs.has(key) ? attrs.get(key) : null, addEventListener() {} });
    }
    return elements.get(id);
  };
  const context = vm.createContext({
    console, Date, JSON, navigator: { onLine: false }, confirm: () => true,
    setTimeout: () => 1, clearTimeout() {},
    document: { getElementById: node, querySelectorAll: selector => selector.startsWith('#nf-') ? [] : [{ value: 'ワクチン' }] },
    localStorage: { getItem: key => saved.get(key) || null, setItem: (key, val) => saved.set(key, String(val)) },
    App: {
      currentPage: 'location', today: () => '2026-10-09', setDateDefault() {},
      toast: message => notices.push(message), hideModal: id => hidden.push(id), showModal() {},
      getStatusBadgeClass: () => '', showLoading() {}, hideLoading() {},
      penList: [{ penNo: '2', area: '繁殖舎' }, { penNo: '6', area: '繁殖舎' }, { penNo: '100', area: '分娩舎' }]
    }
  });
  for (const name of domains) vm.runInContext(fs.readFileSync(path.join(root, `js_${name}.js`), 'utf8'), context);
  function snapshot() {
    return copy({
      locationList: context.SowLocation.list, morningList: context.Breeding.list,
      farrowingList: context.Farrowing.list, accidentList: context.Farrowing.accidentList,
      reheatCheckList: context.ReheatCheck.list, postMatingList: context.PostMating.list,
      pregnancyCheckList: context.PregCheck.list, penTaskList: context.PenTask.list,
      nursingList: context.Nursing.list, matingPlanList: context.MatingPlan.list
    });
  }
  context.OfflineSync = {
    queue: [],
    enqueueDurably(type, args, handlers = {}, meta) {
      if (failSave) return null;
      if (handlers.validateLocal && !handlers.validateLocal()) return null;
      const op = { id: `operation-${this.queue.length + 1}`, type, args: copy(args), state: 'pending' };
      if (meta) op.meta = copy(meta);
      this.queue.push(op);
      saved.set('queue', JSON.stringify(this.queue));
      if (handlers.applyLocal) handlers.applyLocal(op.id);
      saved.set('snapshot', JSON.stringify(snapshot()));
      return op.id;
    }
  };
  context.SowLocation.list = [{ sowNo: 42, penNo: '2', area: '繁殖舎', latestMoveDate: '2026-10-01', latestMatingDate: '2026-09-01', status: '', info: '' }];
  for (const name of ['Breeding', 'PostMating', 'ReheatCheck', 'Farrowing', 'PregCheck']) {
    context[name].list = [{ sowNo: '42', penNo: '2', btHistory: [], status: '', mateDate: '2026-09-01', matingDate: '2026-09-01' }];
  }
  context.PenTask.farrowingTaskTypes = ['鉄剤'];
  context.PenTask.breedingTaskTypes = ['ワクチン'];
  context.PenTask.dueDays = { '鉄剤': 3, 'ワクチン': 21 };
  context.PenTask.list = [{ penNo: '2', areaType: 'breeding', sows: ['42', '43'], taskTypes: ['ワクチン'], tasks: { 'ワクチン': { state: 'done', date: '2026-10-01' } }, ageDays: 38 }];
  const prior = saved.get('snapshot');
  if (prior) {
    const data = JSON.parse(prior);
    context.SowLocation.list = data.locationList;
    context.Breeding.list = data.morningList;
    context.Farrowing.list = data.farrowingList;
    context.Farrowing.accidentList = data.accidentList;
    context.ReheatCheck.list = data.reheatCheckList;
    context.PostMating.list = data.postMatingList;
    context.PregCheck.list = data.pregnancyCheckList;
    context.PenTask.list = data.penTaskList;
    context.Nursing.list = data.nursingList || [];
    context.MatingPlan.list = data.matingPlanList || [];
    context.OfflineSync.queue = JSON.parse(saved.get('queue'));
  }
  node('status-date').value = '2026-10-09';
  node('mating-date').value = '2026-10-09';
  return { c: context, saved, node, hidden, notices, snapshot, fill: values => Object.entries(values).forEach(([id, value]) => { node(id).value = String(value); }) };
}

const routes = {
  '繁殖上部': async env => {
    env.fill({ 'move-sow': 42, 'move-pen': 100, 'move-date': '2026-10-09' });
    await env.c.Breeding.submitMove();
  },
  '現在地Pen': async env => {
    env.c.SowLocation.moveSowNo = '42';
    env.fill({ 'loc-move-pen': 100, 'loc-move-date': '2026-10-09' });
    await env.c.SowLocation.submitMove();
  },
  '分娩移動': async env => {
    env.c.Farrowing.selectedSow = '42';
    env.fill({ 'farrow-move-pen': 100, 'farrow-move-date': '2026-10-09' });
    await env.c.Farrowing.confirmMove();
  }
};

for (const [name, submit] of Object.entries(routes)) {
  test(`${name}: offline move updates all lists, area/date, tasks and survives reload`, async () => {
    const env = screens();
    await submit(env);
    for (const state of [env, screens({ saved: env.saved })]) {
      for (const listName of ['SowLocation', 'PostMating', 'ReheatCheck', 'Farrowing', 'PregCheck']) {
        const sow = state.c[listName].list[0];
        assert.equal(sow.penNo, '100', listName);
        assert.equal(sow.area, '分娩舎', listName);
        assert.equal(sow.latestMoveDate, '2026-10-09', listName);
      }
      assert.equal(state.c.Breeding.list.length, 0, 'morning breeding checks only belong to breeding areas');
      assert.equal(state.c.Weaning.getList().length, 1);
      assert.deepEqual(copy(state.c.PenTask.findPen('2').sows), ['43']);
      const destination = state.c.PenTask.findPen('100');
      assert.equal(destination, null, 'moving a pregnant sow does not create piglet ages or tasks before actual farrowing');
      assert.equal(state.c.OfflineSync.queue[0].type, 'recordMovement');
      assert.deepEqual(copy(state.c.OfflineSync.queue[0].args), ['42', '100', '2026-10-09']);
    }
  });

  test(`${name}: failed durable save leaves form and all lists unchanged`, async () => {
    const env = screens({ failSave: true });
    const before = env.snapshot();
    await submit(env);
    assert.deepEqual(env.snapshot(), before);
    assert.equal(env.c.OfflineSync.queue.length, 0);
    assert.equal(env.hidden.length, 0);
    assert.equal(env.notices.length, 0);
  });
}

test('離乳同時移動 updates destination task target and persists after restart', async () => {
  const env = screens();
  env.c.SowLocation.list[0].area = '分娩舎';
  env.c.SowLocation.list[0].penNo = '100';
  env.c.SowLocation.list[0].latestFarrowingDate = '2026-10-01';
  env.c.PenTask.list[0].areaType = 'farrowing';
  env.c.PenTask.list[0].penNo = '100';
  env.c.Weaning.selectedSow = '42';
  env.fill({ 'weaning-date': '2026-10-09', 'weaning-count': '10', 'weaning-pen': '6' });
  await env.c.Weaning.submit();
  const restarted = screens({ saved: env.saved });
  const row = restarted.c.SowLocation.list[0];
  assert.equal(row.penNo, '6');
  assert.equal(row.area, '繁殖舎');
  assert.equal(row.latestMoveDate, '2026-10-09');
  assert.equal(restarted.c.Weaning.getList().length, 0);
  assert.equal(restarted.c.Breeding.list[0].penNo, '6');
  assert.equal(restarted.c.PenTask.findPen('6'), null, 'weaned sow has no pregnancy task cycle until its next mating');
  assert.equal(restarted.c.Farrowing.list.length, 0);
  assert.equal(restarted.c.OfflineSync.queue[0].type, 'recordWeaning');
});

test('existing destination Pen task completions stay at their Pen; past move cannot undo later current location', async () => {
  const env = screens();
  env.c.PenTask.list.push({ penNo: '100', areaType: 'farrowing', sows: ['44'], tasks: { '鉄剤': { state: 'done', date: '2026-10-08' } } });
  await routes['繁殖上部'](env);
  assert.deepEqual(copy(env.c.PenTask.findPen('100').sows), ['44'], 'unfarrowed incoming sow is not a piglet task target');
  assert.equal(env.c.PenTask.findPen('100').tasks['鉄剤'].state, 'done');
  env.c.SowLocation.applyMovementLocal('42', '2', '2026-10-05');
  assert.equal(env.c.SowLocation.list[0].penNo, '100');
});

test('BT, task completion and cancellation persist without server callbacks', async () => {
  const env = screens();
  env.c.Breeding.selectedSow = '42';
  env.fill({ 'bt-value': 11.5, 'bt-date': '2026-10-09', 'pentask-date': '2026-10-09' });
  await env.c.Breeding.submitBT();
  env.c.PenTask.selectedPen = '2';
  await env.c.PenTask.submit();
  assert.equal(env.c.PenTask.findPen('2').tasks['ワクチン'].state, 'done');
  await env.c.PenTask.undo('ワクチン', '2026-10-09');
  const restarted = screens({ saved: env.saved });
  for (const name of ['Breeding', 'PostMating', 'ReheatCheck']) assert.equal(restarted.c[name].list[0].btHistory[0].bt, 11.5);
  assert.notEqual(restarted.c.PenTask.findPen('2').tasks['ワクチン'].state, 'done');
  assert.deepEqual(restarted.c.OfflineSync.queue.map(op => op.type), ['recordBTValue', 'recordPenTasks', 'deletePenTask']);
});

test('manual BT heat sign is stored with the same reading and resets for the next sow', async () => {
  const env = screens();
  env.c.Breeding.openBTModal('42');
  assert.equal(env.node('bt-heat-sign').getAttribute('aria-pressed'), 'false');
  env.c.Breeding.toggleHeatSign();
  assert.equal(env.node('bt-heat-sign').getAttribute('aria-pressed'), 'true');
  env.fill({ 'bt-value': 40, 'bt-date': '2026-10-09' });
  await env.c.Breeding.submitBT();
  const restarted = screens({ saved: env.saved });
  for (const name of ['Breeding', 'PostMating', 'ReheatCheck']) {
    assert.deepEqual(copy(restarted.c[name].list[0].btHistory[0]), { date: '2026-10-09', bt: 40, heatSign: true });
  }
  assert.deepEqual(copy(restarted.c.OfflineSync.queue[0].args), ['42', 40, '2026-10-09', true]);
  assert.match(env.node('breeding-list').innerHTML, /aria-label="発情兆候あり"/);
  env.c.Breeding.openBTModal('43');
  assert.equal(env.c.Breeding.heatSignSelected, false);
  assert.equal(env.node('bt-heat-sign').getAttribute('aria-pressed'), 'false');
  env.c.Breeding.toggleHeatSign();
  env.c.Breeding.toggleHeatSign();
  env.fill({ 'bt-value': 40, 'bt-date': '2026-10-09' });
  await env.c.Breeding.submitBT();
  assert.deepEqual(copy(env.c.OfflineSync.queue[1].args), ['43', 40, '2026-10-09']);
});

test('failed durable BT save keeps the selected heat sign and does not change histories', async () => {
  const env = screens({ failSave: true });
  env.c.Breeding.openBTModal('42');
  env.c.Breeding.toggleHeatSign();
  env.fill({ 'bt-value': 40, 'bt-date': '2026-10-09' });
  const before = env.snapshot();
  await env.c.Breeding.submitBT();
  assert.deepEqual(env.snapshot(), before);
  assert.equal(env.c.Breeding.heatSignSelected, true);
  assert.equal(env.node('bt-heat-sign').getAttribute('aria-pressed'), 'true');
  assert.equal(env.hidden.includes('bt-modal'), false);
});

test('editing the date and value of a BT reading preserves its heat sign locally and in cached history', async () => {
  const env = screens();
  const record = { event: '繁殖管理', date: '2026-10-08', _bt: 40, _penNo: '', _status: '', heatSign: true, detail: 'BT 40 ♥' };
  env.c.SowCard.currentData = { info: { sowNo: '42' }, currentPen: '2', timeline: [copy(record)] };
  env.c.SowCard.editOriginal = copy(record);
  env.c.SowCard.editIndex = 0;
  env.fill({ 'history-edit-date': '2026-10-09', 'history-edit-bt': 41 });
  await env.c.SowCard.submitEdit();
  const cached = env.c.SowCard.loadCached('42').timeline[0];
  assert.equal(cached.heatSign, true);
  assert.equal(cached._bt, 41);
  assert.match(cached.detail, /BT 41 ♥/);
  for (const name of ['Breeding', 'PostMating', 'ReheatCheck']) assert.equal(env.c[name].list[0].btHistory[0].heatSign, true);
  assert.deepEqual(copy(env.c.OfflineSync.queue[0].args), ['42', '2026-10-08', 40, '2026-10-09', 41, { oldHeatSign: true, oldPenNo: '', oldStatus: '', heatSign: true }]);
  assert.equal((env.node('card-result').innerHTML.match(/aria-label="発情兆候あり"/g) || []).length, 1);
});

test('cached card edits and deletes work offline and are not reintroduced after reopening', async () => {
  const env = screens();
  const data = { info: { sowNo: '42' }, currentPen: '2', timeline: [
    { event: '種付', date: '2026-09-01', detail: '' },
    { event: '繁殖管理', date: '2026-10-08', _bt: 10, _penNo: '', _status: '' }
  ] };
  env.c.SowCard.saveCached('42', data);
  env.c.SowCard.search('42');
  env.c.SowCard.editIndex = 1;
  env.c.SowCard.editOriginal = copy(data.timeline[1]);
  env.fill({ 'history-edit-date': '2026-10-09', 'history-edit-bt': 12 });
  await env.c.SowCard.submitEdit();
  await env.c.SowCard.confirmDeleteMating('42', '2026-09-01');
  const restarted = screens({ saved: env.saved });
  restarted.c.SowCard.search('42');
  assert.equal(restarted.c.SowCard.currentData.timeline.length, 1);
  assert.equal(restarted.c.SowCard.currentData.timeline[0]._bt, 12);
  assert.deepEqual(restarted.c.OfflineSync.queue.map(op => op.type), ['updateBTRecord', 'deleteMatingRecord']);
});

test('a delayed card response cannot overwrite an input that already synchronized while it was in flight', async () => {
  const env = screens();
  env.c.navigator.onLine = true;
  let revision = 'before';
  let success;
  env.c.OfflineSync.mutationRevision = () => revision;
  const runner = {
    withSuccessHandler(fn) { success = fn; return this; },
    withFailureHandler() { return this; }, getSowCard() {}
  };
  env.c.google = { script: { run: runner } };
  env.c.SowCard.saveCached('42', { info: { sowNo: '42' }, currentPen: '2', timeline: [] });
  env.c.SowCard.search('42');
  env.c.SowCard.saveCached('42', { info: { sowNo: '42' }, currentPen: '100', timeline: [] });
  revision = 'after-completion';
  success({ info: { sowNo: '42' }, currentPen: '2', timeline: [] });
  assert.equal(env.c.SowCard.loadCached('42').currentPen, '100');
});

test('every domain mutation stops before changing data or hiding its input if persistence fails', async () => {
  const actions = [
    async env => { env.c.Breeding.selectedSow = '42'; env.fill({ 'bt-value': 10, 'bt-date': '2026-10-09' }); await env.c.Breeding.submitBT(); },
    async env => { env.c.Breeding.openMatingModal('42'); await env.c.Breeding.confirmStatus(); },
    async env => { env.c.Breeding.pendingAction = { type: 'status', sowNo: '42', status: '測定終了' }; await env.c.Breeding.confirmStatus(); },
    async env => await env.c.Breeding.confirmDeleteBT('42', '2026-10-09', 10),
    async env => await env.c.PostMating.confirmDone('42'),
    async env => await env.c.ReheatCheck.confirmDone('42'),
    async env => await env.c.PregCheck.confirm('42', '空胎'),
    async env => { env.c.Weaning.selectedSow = '42'; env.fill({ 'weaning-date': '2026-10-09', 'weaning-count': 10, 'weaning-pen': 6 }); await env.c.Weaning.submit(); },
    async env => { env.c.Farrowing.recordSowNo = '42'; env.fill({ 'farrow-record-date': '2026-10-09', 'farrow-record-total': 12, 'farrow-record-still-white': 1, 'farrow-record-still-black': 0 }); await env.c.Farrowing.confirmRecord(); },
    async env => { env.fill({ 'accident-sow': 42, 'accident-date': '2026-10-09', 'accident-count': 1 }); await env.c.Farrowing.submitAccident(); },
    async env => { env.c.SowLocation.actionSowNo = '42'; env.fill({ 'death-date': '2026-10-09', 'death-count': 1 }); await env.c.SowLocation.submitDeath(); },
    async env => { env.c.PenTask.selectedPen = '2'; await env.c.PenTask.submit(); },
    async env => { env.c.PenTask.selectedPen = '2'; await env.c.PenTask.undo('ワクチン', '2026-10-01'); },
    async env => await env.c.SowCard.confirmDeleteMating('42', '2026-09-01'),
    async env => await env.c.SowCard.confirmDeleteFarrowing('42', '2026-09-01', 10, 1),
    async env => await env.c.SowCard.confirmDeleteWeaning('42', '2026-09-01', 9, 1),
    async env => await env.c.SowCard.confirmDelete('42', '2026-09-01', '', 10, ''),
    async env => { env.c.Mating.open('42'); await env.c.Mating.submit(); }
  ];
  for (let i = 0; i < actions.length; i++) {
    const env = screens({ failSave: true });
    const before = env.snapshot();
    await actions[i](env);
    assert.deepEqual(env.snapshot(), before, `action ${i}`);
    assert.equal(env.hidden.length, 0, `action ${i}`);
    assert.equal(env.notices.length, 0, `action ${i}`);
  }
});

test('a missing collection choice cannot silently create a new mating without a date and age', async () => {
  for (const form of ['status', 'mating']) {
    const env = screens();
    if (form === 'status') env.c.Breeding.openMatingModal('42');
    else env.c.Mating.open('42');
    env.node(form + '-semen-chips').setAttribute('data-age-days', '');
    if (form === 'status') await env.c.Breeding.confirmStatus();
    else await env.c.Mating.submit();
    assert.equal(env.c.OfflineSync.queue.length, 0);
    assert.match(env.notices.at(-1), /採取日/);
    assert.equal(env.hidden.length, 0);
  }
});

test('both mating entry points default to 全農デュロック; ハイポー is optional and never becomes the next default', async () => {
  const env = screens();
  env.c.Breeding.openMatingModal('42');
  assert.equal(env.c.SemenMaker.read('status-maker-chips'), '全農デュロック');
  env.c.SemenCollection.mount('status-semen-chips', '2026-10-09', 3);
  await env.c.Breeding.confirmStatus();
  assert.deepEqual(copy(env.c.OfflineSync.queue[0].meta), { semenCollectionDate: '2026-10-06', semenAgeDays: 3, semenMaker: '全農デュロック' });
  env.c.Mating.open('42');
  env.c.SemenMaker.select('mating-maker-chips', 'ハイポーデュロック');
  await env.c.Mating.submit();
  assert.equal(env.c.OfflineSync.queue[1].meta.semenMaker, 'ハイポーデュロック');
  env.c.Mating.open('42');
  assert.equal(env.c.SemenMaker.read('mating-maker-chips'), '全農デュロック');
  const restarted = screens({ saved: env.saved });
  restarted.c.Mating.open('42');
  assert.equal(restarted.c.SemenMaker.read('mating-maker-chips'), '全農デュロック');
  assert.equal(env.saved.has('breedingSemenMakerLast_v1'), false);
});

function pairedNursing(options) {
  const env = screens(options);
  const locations = env.c.SowLocation.list;
  Object.assign(locations[0], { area: '分娩舎', penNo: '1002', latestFarrowingDate: '2026-10-01' });
  locations.push({ ...locations[0], sowNo: '43', penNo: '1003', latestFarrowingDate: '2026-10-02' });
  env.c.App.penList.push(...locations.map(({ penNo, area }) => ({ penNo, area })));
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  env.c.Nursing.addLocalFarrowing('43', '2026-10-02', 9, 1);
  return env;
}

test('nursing group, two-sided foster, death and independent weaning are durable; dead weight stays blank and mother does not move', async () => {
  const env = pairedNursing();
  env.c.Nursing.selectedSow = '42'; env.c.Nursing.selectedFarrowDate = '2026-10-01'; env.c.Nursing.selectedSize = '中';
  env.fill({ 'ng-date': '2026-10-09', 'ng-count': '10', 'ng-memo': 'group' });
  await env.c.Nursing.submitGroup();
  env.c.Nursing.openFosterModal('42');
  env.c.Nursing.selectFosterType('里子入');
  env.c.Nursing.selectFosterPen('1003');
  env.fill({ 'nf-date': '2026-10-09', 'nf-count': '2', 'nf-memo': 'foster' });
  await env.c.Nursing.submitFoster();
  env.c.Nursing.openDeathModal('42');
  env.fill({ 'nd-date': '2026-10-09', 'nd-count': '1', 'nd-cause': '圧死', 'nd-memo': 'death' });
  await env.c.Nursing.submitDeath();
  env.c.Nursing.openWeaningModal('42');
  env.fill({ 'wean-date': '2026-10-09', 'wean-count': '11', 'wean-deaths': '1', 'wean-memo': 'wean' });
  await env.c.Nursing.submitWeaning();
  const restarted = screens({ saved: env.saved });
  const item = restarted.c.Nursing.findItem('42');
  assert.equal(item.groupCount, 10); assert.equal(item.fosterIn, 2); assert.equal(item.deaths, 1); assert.equal(item.currentCount, 11);
  assert.equal(item.weaning.weaned, 11);
  const source = restarted.c.Nursing.findItem('43');
  assert.equal(source.fosterOut, 2);
  assert.equal(source.currentCount, 6);
  assert.equal(source.events[0].memo, '移動先：1002（No.42）　foster');
  assert.equal(item.events.find(event => event.kind === '里子入').memo, '移動元：1003（No.43）　foster');
  assert.equal(restarted.c.SowLocation.findSow('42').penNo, '1002');
  assert.equal(restarted.c.SowLocation.findSow('42').status, '');
  assert.deepEqual(restarted.c.OfflineSync.queue.map(op => op.type), ['recordNursingGroup', 'recordFosterTransfer', 'recordNursingEvent', 'recordNursingWeaning']);
  assert.deepEqual(restarted.c.OfflineSync.queue[1].args, ['43', '2026-10-02', '1003', '42', '2026-10-01', '1002', '2026-10-09', 2, 'foster']);
  assert.equal(restarted.c.OfflineSync.queue[2].args[6], '');
  assert.equal(restarted.c.Farrowing.accidentList[0].weightKg, '');
});

async function recordedPair(count = 2) {
  const env = pairedNursing();
  const { Nursing } = env.c;
  Nursing.openFosterModal('42');
  Nursing.selectFosterPen('1003');
  env.fill({ 'nf-date': '2026-10-08', 'nf-count': count, 'nf-memo': '小さい子' });
  await Nursing.submitFoster();
  return screens({ saved: env.saved });
}

test('an older transfer remains available when subsequent losses fill the recent-history limit', async () => {
  const env = await recordedPair();
  const { Nursing, OfflineSync } = env.c;
  const to = Nursing.findItem('43');
  to.liveBorn = 15;
  to.totalBorn = 16;
  for (let i = 0; i < 13; i++) Nursing.applyDeathLocal('43', '2026-10-09', 1, '圧死', '', to.farrowDate);
  assert.equal(to.currentCount, 4);
  assert.equal(to.events.filter(event => event.kind === '死亡').length, 13, '訂正対象の死亡は直近12件より前でも残す');
  assert.equal(to.events.at(-1).transferId, OfflineSync.queue[0].id);
  Nursing.openFosterEdit('42', 0);
  assert.ok(Nursing.fosterEdit);
  Nursing.toggleFosterDelete(true);
  await Nursing.submitFoster();
  assert.equal(to.currentCount, 2);
  assert.equal(to.deaths, 13);
  assert.equal(to.events.some(event => event.kind === '里子入'), false);
});

test('correcting all transferred piglets from the source and deleting from the receiver preserves subsequent deaths', async () => {
  const env = await recordedPair(11);
  const { Nursing, OfflineSync } = env.c;
  const from = Nursing.findItem('42'), to = Nursing.findItem('43');
  const create = OfflineSync.queue[0];
  assert.equal(from.currentCount, 0);
  assert.equal(from.events[0].transferId, create.id);
  assert.equal(to.events[0].transferId, create.id);
  Nursing.applyDeathLocal('43', '2026-10-09', 2, '圧死', '', to.farrowDate);
  Nursing.openFosterEdit('42', 0);
  assert.ok(Nursing.fosterEdit);
  env.fill({ 'nf-count': 4, 'nf-memo': '訂正' });
  await Nursing.submitFoster();
  const edit = OfflineSync.queue[1];
  const corrected = [...create.args.slice(0, 7), 4, '訂正'];
  assert.equal(edit.type, 'changeFosterTransfer');
  assert.deepEqual(edit.args, [create.id, create.args, corrected]);
  assert.equal(from.currentCount, 7);
  assert.equal(to.currentCount, 10);
  assert.equal(from.events[0].transferId, edit.id);
  const index = to.events.findIndex(event => event.kind === '里子入');
  assert.equal(to.events[index].transferId, edit.id);
  Nursing.openFosterEdit('43', index);
  Nursing.toggleFosterDelete();
  await Nursing.submitFoster();
  assert.deepEqual(OfflineSync.queue[2].args, [edit.id, corrected, null]);
  assert.equal(from.currentCount, 11);
  assert.equal(to.currentCount, 6);
  assert.deepEqual(copy(from.events), []);
  assert.equal(to.events.length, 1);
  assert.equal(to.events[0].kind, '死亡');
});

test('identical same-day transfers remain individually selectable by ID, even after an offline restart', async () => {
  const first = await recordedPair();
  first.c.Nursing.openFosterModal('42');
  first.c.Nursing.selectFosterPen('1003');
  first.fill({ 'nf-date': '2026-10-08', 'nf-count': 2, 'nf-memo': '小さい子' });
  await first.c.Nursing.submitFoster();
  const env = screens({ saved: first.saved });
  const { Nursing, OfflineSync } = env.c;
  const [old, recent] = OfflineSync.queue;
  assert.deepEqual(old.args, recent.args);
  const source = Nursing.findItem('42');
  Nursing.openFosterEdit('42', source.events.findIndex(event => event.transferId === old.id));
  Nursing.toggleFosterDelete();
  await Nursing.submitFoster();
  assert.deepEqual(OfflineSync.queue[2].args, [old.id, old.args, null]);
  for (const sow of Nursing.list) assert.deepEqual(copy(sow.events.map(event => event.transferId)), [recent.id]);
  assert.equal(source.currentCount, 9);
  assert.equal(Nursing.findItem('43').currentCount, 10);
});

test('a unique pre-ID pair can be corrected but single-sided and ambiguous histories are never guessed', async () => {
  for (const scenario of ['unique', 'missing', 'duplicate', 'mismatched memo', 'mixed IDs', 'unsynced v14 creation', 'refresh pending']) {
    const env = await recordedPair();
    const { Nursing, OfflineSync } = env.c;
    const [from, to] = Nursing.list;
    const original = OfflineSync.queue[0].args;
    if (scenario !== 'unsynced v14 creation') OfflineSync.queue = [];
    if (scenario === 'refresh pending') OfflineSync.needsRefresh = true;
    delete from.events[0].transferId;
    delete to.events[0].transferId;
    if (scenario === 'missing') to.events = [];
    if (scenario === 'duplicate') for (const item of [from, to]) item.events.push(copy(item.events[0]));
    if (scenario === 'mismatched memo') to.events[0].memo += '別記録';
    if (scenario === 'mixed IDs') to.events[0].transferId = 'other-transfer';
    const before = env.snapshot();
    Nursing.openFosterEdit('42', 0);
    if (scenario !== 'unique') {
      assert.equal(Nursing.fosterEdit, null, scenario);
      assert.deepEqual(env.snapshot(), before, scenario);
      assert.equal(OfflineSync.queue.length, scenario === 'unsynced v14 creation' ? 1 : 0, scenario);
      continue;
    }
    assert.ok(Nursing.fosterEdit);
    env.fill({ 'nf-count': 3 });
    await Nursing.submitFoster();
    const updated = original.slice();
    updated[7] = 3;
    assert.deepEqual(OfflineSync.queue[0].args, ['', original, updated]);
    assert.equal(from.currentCount, 8);
    assert.equal(to.currentCount, 11);
  }
});

test('stale, impossible, or unsaved corrections do not alter either record', async () => {
  for (const scenario of ['other edit', 'weaned', 'prior to birth', 'excess', 'old recipient needs piglets', 'storage']) {
    const env = await recordedPair();
    const { Nursing, OfflineSync } = env.c;
    const to = Nursing.findItem('43');
    if (scenario === 'old recipient needs piglets') Nursing.applyDeathLocal('43', '2026-10-09', 9, '圧死', '', to.farrowDate);
    Nursing.openFosterEdit('43', to.events.findIndex(event => event.kind === '里子入'));
    assert.ok(Nursing.fosterEdit, scenario);
    env.fill({ 'nf-count': 3 });
    if (scenario === 'other edit') to.events[0].transferId = 'changed-during-edit';
    if (scenario === 'weaned') to.weaning = { date: '2026-10-09' };
    if (scenario === 'prior to birth') env.fill({ 'nf-date': '2026-10-01' });
    if (scenario === 'excess') env.fill({ 'nf-count': 12 });
    if (scenario === 'old recipient needs piglets') Nursing.toggleFosterDelete();
    if (scenario === 'storage') OfflineSync.enqueueDurably = () => null;
    const before = env.snapshot();
    await Nursing.submitFoster();
    assert.deepEqual(env.snapshot(), before, scenario);
    assert.equal(OfflineSync.queue.length, 1, scenario);
    assert.equal(env.hidden.length, 0, scenario);
  }
});

test('a competing edit in another tab before the local queue write cancels a stale delete on both cards', async () => {
  const env = await recordedPair();
  const { Nursing, OfflineSync } = env.c;
  Nursing.openFosterEdit('43', 0);
  Nursing.toggleFosterDelete();
  const enqueue = OfflineSync.enqueueDurably;
  let competing;
  OfflineSync.enqueueDurably = function(...args) {
    // Model prepareLocalMutation loading both updated records from a newer snapshot.
    for (const sow of Nursing.list) sow.events[0].transferId = 'other-tab';
    competing = env.snapshot();
    return enqueue.apply(this, args);
  };
  await Nursing.submitFoster();
  assert.ok(competing);
  assert.deepEqual(env.snapshot(), competing);
  assert.equal(OfflineSync.queue.length, 1);
  assert.equal(env.hidden.length, 0);
});

test('re-entering a transfer on the receiving card after restart warns before counting it twice', async () => {
  const env = pairedNursing();
  env.c.Nursing.openFosterModal('42');
  env.c.Nursing.selectFosterPen('1003');
  env.fill({ 'nf-date': '2026-10-09', 'nf-count': 2 });
  await env.c.Nursing.submitFoster();
  const restarted = screens({ saved: env.saved });
  const messages = [];
  restarted.c.confirm = message => { messages.push(message); return false; };
  restarted.c.Nursing.openFosterModal('43');
  restarted.c.Nursing.selectFosterType('里子入');
  restarted.c.Nursing.selectFosterPen('1002');
  restarted.fill({ 'nf-date': '2026-10-09', 'nf-count': 2 });
  await restarted.c.Nursing.submitFoster();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /42.*43.*2頭/);
  assert.equal(restarted.c.OfflineSync.queue.length, 1);
  assert.deepEqual(restarted.snapshot(), env.snapshot());
});

test('an unavailable foster partner, invalid date or invalid source count never leaves a one-sided record', async () => {
  for (const { reason, pen = '1003', count = 1, date = '2026-10-09', reverse, change } of [
    { reason: 'missing', pen: '' },
    { reason: 'own pen', pen: '1002' },
    { reason: 'empty pen', pen: '1011' },
    { reason: 'weaned', change: c => { c.Nursing.findItem('43').weaning = { date: '2026-10-08' }; } },
    { reason: 'moved', change: c => { c.SowLocation.findSow('43').penNo = '1004'; } },
    { reason: 'before peer birth', date: '2026-10-01' },
    { reason: 'future', date: '2026-10-10' },
    { reason: 'fraction', count: 1.5 },
    { reason: 'too many', count: 12 },
    { reason: 'too many in reverse', count: 9, reverse: true }
  ]) {
    const env = pairedNursing();
    env.c.Nursing.openFosterModal('42');
    if (reverse) env.c.Nursing.selectFosterType('里子入');
    if (pen) env.c.Nursing.selectFosterPen(pen);
    env.fill({ 'nf-date': date, 'nf-count': count });
    if (change) change(env.c);
    const before = env.snapshot();
    await env.c.Nursing.submitFoster();
    assert.deepEqual(env.snapshot(), before, reason);
    assert.equal(env.c.OfflineSync.queue.length, 0, reason);
    assert.equal(env.hidden.length, 0, reason);
  }
});

test('split stillbirth counts enqueue with observation fields and add nursing only after durable acceptance', async () => {
  for (const failSave of [true, false]) {
    const env = screens({ failSave });
    env.c.Farrowing.recordSowNo = '42';
    env.fill({ 'farrow-record-date': '2026-10-09', 'farrow-record-total': '12', 'farrow-record-still-white': '1', 'farrow-record-still-black': '2',
      'farrow-record-size': '中', 'farrow-record-variation': '均等', 'farrow-record-memo': 'memo' });
    await env.c.Farrowing.confirmRecord();
    if (failSave) { assert.equal(env.c.Nursing.list.length, 0); assert.equal(env.hidden.length, 0); }
    else {
      assert.equal(env.c.Nursing.findItem('42').currentCount, 9);
      assert.deepEqual(copy(env.c.OfflineSync.queue[0].args), ['42', '2026-10-09', 12, 1, 2, '中', '均等', 'memo']);
    }
  }
});

test('mating plan undo keeps both ordered operations instead of deleting an operation another worker may be sending', async () => {
  const env = screens();
  await env.c.MatingPlan.toggle('42', '2', '育成');
  assert.equal(env.c.MatingPlan.isChecked('42'), true);
  await env.c.MatingPlan.toggle('42', '2', '育成');
  assert.equal(env.c.MatingPlan.isChecked('42'), false);
  assert.deepEqual(env.c.OfflineSync.queue.map(op => op.type), ['recordMatingPlan', 'deleteMatingPlan']);
  const restarted = screens({ saved: env.saved });
  assert.equal(restarted.c.MatingPlan.isChecked('42'), false);
});

test('new nursing and maker settings reject failed durable writes without hiding forms or mutating data', async () => {
  const env = pairedNursing({ failSave: true });
  env.c.Nursing.openFosterModal('42');
  env.c.Nursing.selectFosterPen('1003');
  env.c.Nursing.selectedSow = '42'; env.c.Nursing.selectedFarrowDate = '2026-10-01'; env.c.Nursing.selectedSize = '中';
  env.fill({ 'ng-date': '2026-10-09', 'ng-count': '10', 'nf-date': '2026-10-09', 'nf-count': '2', 'nd-date': '2026-10-09', 'nd-count': '1',
    'wean-date': '2026-10-09', 'wean-count': '11', 'wean-deaths': '1' });
  const before = env.snapshot();
  await env.c.Nursing.submitGroup(); await env.c.Nursing.submitFoster(); await env.c.Nursing.submitDeath(); await env.c.Nursing.submitWeaning();
  env.c.SemenMaker.load();
  const makersBefore = copy(env.c.SemenMaker.list);
  env.c.SemenMaker.draft = [{ name: 'New maker', color: 'red', active: true }];
  const result = await env.c.SemenMaker.commitDraft();
  assert.equal(result.ok, false);
  assert.deepEqual(copy(env.c.SemenMaker.list), makersBefore);
  assert.equal(env.c.SemenMaker.draft[0].name, 'New maker');
  assert.deepEqual(env.snapshot(), before);
  assert.equal(env.hidden.length, 0);
});

test('maker badges provide names as well as colors, and master ear labels are rendered as text', () => {
  const env = screens();
  const badge = env.c.Farrowing.makerHtml({ semenMakers: [
    { name: '全農デュロック', color: 'blue' }, { name: 'ハイポーデュロック', color: 'orange' }
  ] });
  assert.match(badge, /全農デュロック/); assert.match(badge, /ハイポーデュロック/); assert.match(badge, /混在/);
  env.c.SowCard.render({ info: { sowNo: '42', earTag: '<img src=x onerror=alert(1)>' }, currentPen: '2', timeline: [] });
  assert.doesNotMatch(env.node('card-result').innerHTML, /<img/);
  assert.match(env.node('card-result').innerHTML, /&lt;img/);
});

test('retirement reason is escaped in history and cannot offer an unsynchronized deletion', () => {
  const env = screens();
  const status = '廃用（その他：脚に"痛み"<あり>）';
  env.c.SowCard.render({ info: { sowNo: '42' }, timeline: [{event:'繁殖管理',date:'2026-10-09',detail:status,_status:status}] });
  const html = env.node('card-result').innerHTML;
  assert.match(html, /&quot;痛み&quot;&lt;あり&gt;/);
  assert.doesNotMatch(html, /SowCard.confirmDelete|tl-delete/);
});

test('late month report reply cannot replace cached data after a local mutation and marks refresh necessary', () => {
  const env = screens();
  env.c.navigator.onLine = true;
  let revision = 'before';
  let success;
  env.c.OfflineSync.mutationRevision = () => revision;
  env.c.OfflineSync.hasUnresolved = () => env.c.OfflineSync.queue.length > 0;
  const runner = { withSuccessHandler(fn) { success = fn; return this; }, withFailureHandler() { return this; }, getMatingLotReport() {} };
  env.c.google = { script: { run: runner } };
  env.c.Farrowing.ensureLotReportLoaded();
  revision = 'after';
  env.c.OfflineSync.queue.push({ id: 'new-input' });
  success({ lots: [{ month: '2026-10', rows: [] }] });
  assert.equal(env.c.Farrowing.lotReport, null);
  assert.equal(env.c.Farrowing.lotNeedsRefresh, true);
  assert.equal(env.c.Farrowing.lotLoading, false);
  assert.equal(env.saved.has('hanshoku-kanri-okayama-v1:mating-lot-report'), false);
});

test('all death routes update the current nursing cycle once and preserve it on restart', async () => {
  const env = screens();
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  env.c.SowLocation.actionSowNo = '42';
  env.fill({ 'death-date': '2026-10-09', 'death-count': '2', 'death-cause': '圧死', 'death-memo': 'location' });
  await env.c.SowLocation.submitDeath();
  env.fill({ 'accident-sow': '42', 'accident-date': '2026-10-09', 'accident-count': '1', 'accident-cause': '下痢', 'accident-memo': 'schedule' });
  await env.c.Farrowing.submitAccident();
  env.c.Nursing.selectedSow = '42'; env.c.Nursing.selectedFarrowDate = '2026-10-01';
  env.fill({ 'nd-date': '2026-10-09', 'nd-count': '1', 'nd-cause': '圧死', 'nd-memo': 'nursing' });
  await env.c.Nursing.submitDeath();
  for (const state of [env, screens({ saved: env.saved })]) {
    const item = state.c.Nursing.findItem('42');
    assert.equal(item.deaths, 4); assert.equal(item.currentCount, 7); assert.equal(item.events.length, 3);
    assert.equal(state.c.Farrowing.accidentList.length, 3);
    state.c.Nursing.openWeaningModal('42');
    assert.equal(state.node('wean-count').value, 7);
  }
  const before = copy(env.c.Nursing.list);
  env.c.Nursing.applyDeathLocal('42', '2026-09-30', 5, '圧死', 'previous cycle');
  env.c.Nursing.applyDeathLocal('42', '2026-10-09', 5, '圧死', 'stale form', '2026-09-01');
  assert.deepEqual(copy(env.c.Nursing.list), before);
});

test('failed legacy death saves leave nursing counts intact; old weaning updates the nursing badge', async () => {
  const failed = screens({ failSave: true });
  failed.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  failed.c.SowLocation.actionSowNo = '42';
  failed.fill({ 'death-date': '2026-10-09', 'death-count': '2', 'accident-sow': '42', 'accident-date': '2026-10-09', 'accident-count': '2' });
  const before = failed.snapshot();
  await failed.c.SowLocation.submitDeath(); await failed.c.Farrowing.submitAccident();
  assert.deepEqual(failed.snapshot(), before); assert.equal(failed.hidden.length, 0);
  const env = screens();
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  env.c.Weaning.selectedSow = '42';
  env.fill({ 'weaning-date': '2026-10-09', 'weaning-count': '10', 'weaning-pen': '6' });
  await env.c.Weaning.submit();
  assert.deepEqual(copy(screens({ saved: env.saved }).c.Nursing.findItem('42').weaning), { date: '2026-10-09', weaned: 10, deaths: 0, deathsBlank: true, memo: '' });
});

test('retirement removes new lists and loading a snapshot does not replay an older plan over the removal', async () => {
  const env = screens();
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  await env.c.MatingPlan.toggle('42', '2', '育成');
  env.c.SowLocation.actionSowNo = '42';
  await env.c.SowLocation.actionRetire();
  await env.c.SowLocation.submitRetirement();
  const restored = screens({ saved: env.saved });
  restored.c.MatingPlan.setList(copy(restored.c.MatingPlan.list));
  assert.equal(restored.c.MatingPlan.list.length, 0); assert.equal(restored.c.Nursing.list.length, 0);
  assert.deepEqual(restored.c.OfflineSync.queue.map(op => op.type), ['recordMatingPlan', 'recordStatusChange']);
});

test('retirement defaults to today and 老産; chosen date and other reason survive durable storage', async () => {
  const env = screens();
  env.c.SowLocation.openRetirement('42');
  assert.equal(env.node('retirement-date').value, '2026-10-09');
  assert.equal(env.node('retirement-reason').value, '老産');
  assert.equal(env.node('retirement-other-group').style.display, 'none');
  env.fill({ 'retirement-date': '2026-10-08', 'retirement-reason': 'その他', 'retirement-other': '食欲低下' });
  env.c.SowLocation.updateRetirementReason();
  assert.equal(env.node('retirement-other').required, true);
  let confirmation = '';
  env.c.confirm = message => { confirmation = message; return true; };
  await env.c.SowLocation.submitRetirement();
  assert.match(confirmation, /No\.42/); assert.match(confirmation, /2026-10-08/); assert.match(confirmation, /食欲低下/);
  assert.deepEqual(env.c.OfflineSync.queue[0].args, ['42', '廃用（その他：食欲低下）', '2026-10-08']);
  assert.equal(screens({ saved: env.saved }).c.SowLocation.list.length, 0);
  assert.ok(env.hidden.includes('retirement-modal'));
  env.c.SowLocation.openRetirement('43');
  assert.equal(env.node('retirement-date').value, '2026-10-09');
  assert.equal(env.node('retirement-reason').value, '老産');
  assert.equal(env.node('retirement-other').value, '');
});

test('retirement rejects missing/future dates and missing/overlong other reasons before confirming', async () => {
  for (const values of [
    { 'retirement-date': '' }, { 'retirement-date': '2026-10-10' }, { 'retirement-date': '2026-02-30' },
    { 'retirement-reason': 'その他', 'retirement-other': ' ' },
    { 'retirement-reason': 'その他', 'retirement-other': 'あ'.repeat(201) }
  ]) {
    const env = screens(); env.c.SowLocation.openRetirement('42'); env.fill(values);
    env.c.confirm = () => assert.fail('invalid retirement must not reach confirmation');
    await env.c.SowLocation.submitRetirement();
    assert.equal(env.c.OfflineSync.queue.length, 0); assert.equal(env.c.SowLocation.list.length, 1);
    assert.equal(env.hidden.includes('retirement-modal'), false);
  }
});

test('cancelled or failed retirement keeps the form and animal unchanged', async () => {
  for (const failSave of [false, true]) {
    const env = screens({ failSave }); env.c.SowLocation.openRetirement('42');
    env.fill({ 'retirement-date': '2026-10-08', 'retirement-reason': '四肢故障' });
    env.c.confirm = () => failSave;
    await env.c.SowLocation.submitRetirement();
    assert.equal(env.c.OfflineSync.queue.length, 0); assert.equal(env.c.SowLocation.list.length, 1);
    assert.equal(env.node('retirement-date').value, '2026-10-08');
    assert.equal(env.node('retirement-reason').value, '四肢故障');
    assert.equal(env.hidden.includes('retirement-modal'), false);
    assert.equal(env.node('retirement-submit').disabled, false);
  }
});

test('older or same-day farrowing input preserves nursing events and group counts', () => {
  const env = screens();
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  env.c.Nursing.applyDeathLocal('42', '2026-10-02', 1, '圧死', 'kept');
  const item = env.c.Nursing.findItem('42'); item.groupCount = 9; item.currentCount = 8;
  item.weaning = { date: '2026-10-08', weaned: 8, deaths: 1, memo: '' };
  const before = copy(item);
  env.c.Nursing.addLocalFarrowing('42', '2026-09-01', 14, 2);
  assert.deepEqual(copy(item), before);
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 13, 2);
  assert.equal(item.totalBorn, 13); assert.equal(item.groupCount, 9); assert.equal(item.currentCount, 8);
  assert.deepEqual(copy(item.events), before.events); assert.deepEqual(copy(item.weaning), before.weaning);
});

test('current farrowing and weaning history edits/deletes update nursing; past-cycle edits cannot overwrite it', async () => {
  const env = screens();
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  env.c.Nursing.applyDeathLocal('42', '2026-10-03', 1, '圧死', 'kept');
  env.c.Nursing.applyWeaningLocal('42', '2026-10-08', 10, 1, 'kept memo');
  const card = { info: { sowNo: '42' }, currentPen: '2', timeline: [
    { event: '分娩', date: '2026-10-01', _total: 12, _still: 1 },
    { event: '離乳', date: '2026-10-08', _weaned: 10, _deaths: 1 }
  ] };
  env.c.SowCard.saveCached('42', card); env.c.SowCard.render(card);
  env.c.SowCard.openEdit(0);
  env.fill({ 'history-edit-date': '2026-09-30', 'history-edit-total': '13', 'history-edit-still': '1' });
  await env.c.SowCard.submitEdit();
  let item = env.c.Nursing.findItem('42');
  assert.equal(item.farrowDate, '2026-09-30'); assert.equal(item.liveBorn, 12); assert.equal(item.currentCount, 11); assert.equal(item.events.length, 1);
  env.c.SowCard.openEdit(1);
  env.fill({ 'history-edit-date': '2026-10-09', 'history-edit-weaned': '11', 'history-edit-deaths': '1' });
  await env.c.SowCard.submitEdit();
  assert.deepEqual(copy(item.weaning), { date: '2026-10-09', weaned: 11, deaths: 1, memo: 'kept memo' });
  env.c.Nursing.applyHistoryChangeLocal('42', '分娩', { date: '2026-09-01', _total: 10, _still: 0 }, { date: '2026-09-02', _total: 11, _still: 0 });
  assert.equal(item.farrowDate, '2026-09-30');
  await env.c.SowCard.confirmDeleteWeaning('42', '2026-10-09', 11, 1);
  assert.equal(item.weaning, null);
  await env.c.SowCard.confirmDeleteFarrowing('42', '2026-09-30', 13, 1);
  assert.equal(screens({ saved: env.saved }).c.Nursing.list.length, 0);
});

test('independently weaned sow opens a movement-only form instead of a second weaning registration', async () => {
  const env = screens();
  env.c.Nursing.addLocalFarrowing('42', '2026-10-01', 12, 1);
  env.c.Nursing.applyWeaningLocal('42', '2026-10-09', 10, 1, '');
  env.c.SowLocation.list[0].area = '分娩舎';
  env.c.Weaning.render();
  assert.match(env.node('weaning-list').innerHTML, /離乳記録済み/); assert.match(env.node('weaning-list').innerHTML, /繁殖舎へ移動/);
  env.c.Weaning.open('42', '100');
  assert.equal(env.c.SowLocation.moveSowNo, '42');
  env.fill({ 'loc-move-date': '2026-10-09', 'loc-move-pen': '6' });
  await env.c.SowLocation.submitMove();
  assert.deepEqual(env.c.OfflineSync.queue.map(op => op.type), ['recordMovement']);
});

test('linked sow master blocks opening and saving without adding or removing queued records', async () => {
  const env = screens();
  const prior = { id: 'existing-input', type: 'recordBTValue', args: ['42', 40, '2026-10-09'] };
  env.c.OfflineSync.queue.push(prior);
  let shown = 0;
  env.c.App.showModal = () => { shown++; };
  env.c.App.sowMasterReadOnly = true;
  env.c.Nursing.openSowMasterModal({ sowNo: '42' });
  env.fill({ 'sm-sow-no': '42', 'sm-birth-date': '2025-01-01', 'sm-ear-tag': 'changed' });
  await env.c.Nursing.submitSowMaster();
  assert.equal(shown, 0); assert.equal(env.hidden.length, 0);
  assert.deepEqual(env.c.OfflineSync.queue, [prior]);
  assert.equal(env.notices.at(-1), '母豚情報は連携元のスプレッドシートで編集してください');
  // Another tab may already have received the read-only flag while this view was open.
  env.c.App.sowMasterReadOnly = false;
  env.c.App.readSnapshot = () => ({ sowMasterReadOnly: true });
  await env.c.Nursing.submitSowMaster();
  assert.equal(env.c.App.sowMasterReadOnly, true);
  assert.deepEqual(env.c.OfflineSync.queue, [prior]);
});

test('sow master read-only metadata survives snapshots and omitted legacy flags without disabling ordinary source sheets', () => {
  const env = screens();
  env.c.__authToken = '';
  env.c.document.addEventListener = () => {};
  vm.runInContext(fs.readFileSync(path.join(root, 'js_app.js'), 'utf8'), env.c);
  env.c.App.applyData({ sowMasterReadOnly: true }, false, true);
  assert.equal(env.c.App.snapshotData().sowMasterReadOnly, true);
  env.c.App.applyData({}, false, true);
  env.c.App.writeSnapshot({ morningList: [] });
  assert.equal(env.c.App.readSnapshot().sowMasterReadOnly, true);
  env.c.App.applyData({ sowMasterReadOnly: false }, false, true);
  env.c.App.writeSnapshot(env.c.App.snapshotData());
  assert.equal(env.c.App.readSnapshot().sowMasterReadOnly, false);
});

test('GitHub Pages and Apps Script screen implementations match', async () => {
  for (const name of [...domains, 'app', 'offline', 'snapshot']) {
    const source = fs.readFileSync(path.join(root, `js_${name}.js`), 'utf8').trim();
    const gas = fs.readFileSync(path.join(root, `apps-script-project/js_${name}.html`), 'utf8').replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '').trim();
    assert.equal(gas, source, name);
  }
});

test('BT zero, negative, non-numeric values and impossible dates never enter the offline queue', async () => {
  for (const [value, date] of [['0', '2026-10-09'], ['-1', '2026-10-09'], ['40x', '2026-10-09'], ['40', '2026-02-30']]) {
    const env = screens();
    env.c.Breeding.openBTModal('42');
    env.fill({ 'bt-value': value, 'bt-date': date });
    const before = env.snapshot();
    await env.c.Breeding.submitBT();
    assert.equal(env.c.OfflineSync.queue.length, 0);
    assert.deepEqual(env.snapshot(), before);
    assert.equal(env.hidden.includes('bt-modal'), false);
    assert.ok(env.notices.length);
  }
});

test('BT history can remove a heat sign without changing another same-day same-value reading', async () => {
  const env = screens();
  const heat = { event: '繁殖管理', date: '2026-10-08', _bt: 40, _penNo: '', _status: '', heatSign: true, detail: 'BT 40 ♥' };
  const plain = { ...heat, heatSign: false, detail: 'BT 40' };
  env.c.SowCard.currentData = { info: { sowNo: '42' }, currentPen: '2', timeline: [copy(heat), copy(plain)] };
  for (const name of ['Breeding', 'PostMating', 'ReheatCheck']) env.c[name].list[0].btHistory = [{ date: heat.date, bt: 40, heatSign: true }, { date: heat.date, bt: 40 }];
  env.c.SowCard.openEdit(0);
  assert.equal(env.node('history-edit-heat').getAttribute('aria-pressed'), 'true');
  env.c.SowCard.toggleEditHeatSign();
  env.fill({ 'history-edit-date': '2026-10-09', 'history-edit-bt': 41 });
  await env.c.SowCard.submitEdit();
  const readings = env.c.SowCard.loadCached('42').timeline;
  assert.equal(readings.length, 2);
  assert.equal(readings[0]._bt, 40);
  assert.equal(readings[1]._bt, 41);
  assert.notEqual(readings[1].heatSign, true);
  assert.equal(env.c.OfflineSync.queue[0].args[5].oldHeatSign, true);
  assert.equal(env.c.OfflineSync.queue[0].args[5].heatSign, false);
  for (const name of ['Breeding', 'PostMating', 'ReheatCheck']) {
    assert.equal(env.c[name].list[0].btHistory.length, 2);
    assert.ok(env.c[name].list[0].btHistory.some(row => row.bt === 40 && row.heatSign !== true));
    assert.ok(env.c[name].list[0].btHistory.some(row => row.bt === 41 && row.heatSign !== true));
  }
});

test('indistinguishable BT duplicates are refused locally before edit or delete is queued', async () => {
  const env = screens();
  const record = { event: '繁殖管理', date: '2026-10-08', _bt: 40, _penNo: '', _status: '', heatSign: true, detail: 'BT 40 ♥' };
  env.c.SowCard.currentData = { info: { sowNo: '42' }, timeline: [copy(record), copy(record)] };
  env.c.SowCard.openEdit(0);
  await env.c.SowCard.confirmDelete('42', record.date, '', 40, '', true);
  env.c.Breeding.list[0].btHistory = [{ date: record.date, bt: 40, heatSign: true }, { date: record.date, bt: 40, heatSign: true }];
  await env.c.Breeding.confirmDeleteBT('42', record.date, 40, true);
  assert.equal(env.c.OfflineSync.queue.length, 0);
  assert.equal(env.c.Breeding.list[0].btHistory.length, 2);
  assert.equal(env.notices.length, 3);
  assert.ok(env.notices.every(message => /複数/.test(message)));
});

test('mating edits reject a date before collection and show recalculated age in offline history', async () => {
  const env = screens();
  const record = { event: '種付', date: '2026-10-09', detail: 'メーカー:全農デュロック', semenCollectionDate: '2026-10-07', semenAgeDays: 2 };
  env.c.SowCard.currentData = { info: { sowNo: '42' }, timeline: [copy(record)] };
  env.c.SowCard.openEdit(0);
  env.fill({ 'history-edit-date': '2026-10-06' });
  await env.c.SowCard.submitEdit();
  assert.equal(env.c.OfflineSync.queue.length, 0);
  assert.match(env.notices.at(-1), /精液採取日以降/);
  env.fill({ 'history-edit-date': '2026-10-10' });
  await env.c.SowCard.submitEdit();
  const saved = env.c.SowCard.loadCached('42').timeline[0];
  assert.equal(saved.semenCollectionDate, '2026-10-07');
  assert.equal(saved.semenAgeDays, 3);
  assert.match(env.node('card-result').innerHTML, /精液3日齢/);
});

for (const route of ['breeding', 'common']) {
  test(`${route}: an offline mating starts the current pen-task cycle and survives restart`, async () => {
    for (const status of ['空胎', '']) {
      const env = screens(), sow = env.c.SowLocation.list[0];
      sow.latestMatingDate = status ? '2026-09-01' : '';
      sow.status = status;
      sow.emptyDate = status ? '2026-10-01' : '';
      env.c.PenTask.list = [];
      if (route === 'breeding') {
        env.c.Breeding.openMatingModal('42');
        await env.c.Breeding.confirmStatus();
      } else {
        env.c.Mating.open('42');
        await env.c.Mating.submit();
      }
      for (const state of [env, screens({ saved: env.saved })]) {
        const savedSow = state.c.SowLocation.findSow('42');
        assert.equal(savedSow.latestMatingDate, '2026-10-09');
        assert.equal(savedSow.status, '通常');
        assert.equal(savedSow.emptyDate, '');
        const pen = state.c.PenTask.findPen('2');
        assert.equal(pen.startDate, '2026-10-09');
        assert.equal(pen.startSource, 'mating');
        assert.equal(pen.ageDays, 0);
        assert.deepEqual(copy(pen.sows), ['42']);
        assert.equal(pen.tasks['ワクチン'].state, 'pending');
        assert.equal(state.c.OfflineSync.queue[0].type, 'recordMating');
      }
    }
  });
  test(`${route}: backdated mating preserves newer current location and task cycle`, async () => {
    const env = screens(), sow = env.c.SowLocation.list[0];
    sow.latestMatingDate = '2026-10-08';
    sow.status = '通常';
    env.c.PenTask.refreshTargetsLocal();
    const before = copy({ sow, pens: env.c.PenTask.list });
    if (route === 'breeding') {
      env.c.Breeding.openMatingModal('42'); env.fill({ 'status-date': '2026-10-07' });
      await env.c.Breeding.confirmStatus();
    } else {
      env.c.Mating.open('42'); env.fill({ 'mating-date': '2026-10-07' });
      await env.c.Mating.submit();
    }
    assert.deepEqual(copy({ sow, pens: env.c.PenTask.list }), before);
    const restarted = screens({ saved: env.saved });
    assert.deepEqual(copy({ sow: restarted.c.SowLocation.findSow('42'), pens: restarted.c.PenTask.list }), before);
    assert.equal(env.c.OfflineSync.queue[0].args[1], '2026-10-07');
  });
}
