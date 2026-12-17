// ナビゲーション・ローディング・トースト・データキャッシュ

var App = {
  currentPage: 'breeding',
  dataLoaded: false,
  authToken: __authToken || '',
  penList: [],
  sowMasterReadOnly: false,
  refreshing: false,
  snapshotKey: 'hanshoku-kanri-okayama-v1:data-snapshot',

  /** 今日の日付を "yyyy-MM-dd" で返す（JST固定。端末タイムゾーンに依存しない） */
  today: function() {
    var jstMs = Date.now() + (9 * 60 * 60 * 1000);
    var d = new Date(jstMs);
    var y = d.getUTCFullYear();
    var m = ('0' + (d.getUTCMonth() + 1)).slice(-2);
    var day = ('0' + d.getUTCDate()).slice(-2);
    return y + '-' + m + '-' + day;
  },

  /** 指定IDのdate inputに今日をセット */
  setDateDefault: function(id) {
    var el = document.getElementById(id);
    if (el) el.value = App.today();
  },

  init: function() {
    try { if (App.authToken) localStorage.setItem('hanshoku-kanri-okayama-v1:auth-token', App.authToken); } catch (e) {}
    document.querySelectorAll('.tab-bar button').forEach(function(btn) {
      btn.addEventListener('click', function() { App.navigateTo(btn.dataset.page); });
    });
    document.addEventListener('click', App.prepareActionTap, true);
    document.addEventListener('touchend', App.prepareActionTap, true);
    function refreshVisibleTaskMaster() {
      var modal = document.getElementById('pentask-modal');
      if (App.currentPage === 'pentask' || (modal && modal.classList.contains('active'))) PenTask.refreshMaster(true);
    }
    window.addEventListener('online', refreshVisibleTaskMaster);
    window.addEventListener('focus', refreshVisibleTaskMaster);
    document.addEventListener('visibilitychange', function() { if (document.visibilityState === 'visible') refreshVisibleTaskMaster(); });
    var data = __initialData || {};
    var masterReadOnly = typeof data.sowMasterReadOnly === 'boolean' ? data.sowMasterReadOnly : null;
    // Pending local inputs take priority over server-rendered initial data.
    OfflineSync.queue = OfflineSync.loadQueue();
    if (OfflineSync.hasUnresolved()) {
      try { data = JSON.parse(localStorage.getItem(App.snapshotKey)) || data; } catch (e) {}
    }
    if (masterReadOnly !== null) data.sowMasterReadOnly = masterReadOnly;
    data = App.replaySnapshot(data);
    App.applyData(data, false, true);
    App.dataLoaded = true;
    if (typeof PwaStore === 'undefined' || OfflineSync.hasUnresolved()) App.writeSnapshot(data);
    OfflineSync.init();
    App.navigateTo('breeding');
  },

  navigateTo: function(page, opts) {
    // ページ切替
    document.querySelectorAll('.page').forEach(function(p) { p.classList.remove('active'); });
    var el = document.getElementById('page-' + page);
    if (el) el.classList.add('active');

    // タブ切替
    document.querySelectorAll('.tab-bar button').forEach(function(b) { b.classList.remove('active'); });
    var tab = document.querySelector('.tab-bar button[data-page="' + page + '"]');
    if (tab) tab.classList.add('active');

    // ヘッダー更新
    var titles = { breeding: '繁殖チェック', pregcheck: '妊娠鑑定', farrowing: '分娩移動', weaning: '離乳', location: '現在地', pentask: '作業', sowcard: '個体' };
    document.getElementById('header-title').textContent = titles[page] || '';

    App.currentPage = page;

    // キャッシュ済みデータで描画（サーバー呼出し不要）
    if (page === 'breeding') Breeding.render();
    if (page === 'pregcheck') PregCheck.render();
    if (page === 'farrowing') {
      Farrowing.render(); Farrowing.renderAccidents();
      if (typeof Nursing !== 'undefined') {
        Nursing.updateSubTabBadge();
        if (Nursing.activeSubTab === 'nursing') Nursing.render();
      }
      if (Farrowing.lotPanelOpen) Farrowing.ensureLotReportLoaded();
    }
    if (page === 'weaning') Weaning.render();
    if (page === 'location') SowLocation.render();
    if (page === 'pentask') { PenTask.render(); PenTask.refreshMaster(false); }
    if (page === 'sowcard' && opts && opts.sowNo) SowCard.search(opts.sowNo);
  },

  applyData: function(data, render, preserveCards) {
    if (typeof data.sowMasterReadOnly === 'boolean') App.sowMasterReadOnly = data.sowMasterReadOnly;
    if (typeof Nursing !== 'undefined') Nursing.updateSowMasterAvailability();
    App.snapshotApplied = data.__offlineApplied || [];
    Breeding.list = data.morningList || [];
    PostMating.list = data.postMatingList || [];
    Farrowing.list = data.farrowingList || [];
    Farrowing.accidentList = data.accidentList || [];
    if (typeof Nursing !== 'undefined') Nursing.list = data.nursingList || [];
    if (typeof MatingPlan !== 'undefined') MatingPlan.setList(data.matingPlanList);
    if (typeof SemenMaker !== 'undefined') {
      if (Array.isArray(data.semenMakers)) SemenMaker.setList(data.semenMakers);
      else SemenMaker.load();
    }
    if (!preserveCards) {
      Farrowing.lotReport = data.matingLotReport || null;
      var lotSelect = document.getElementById('lot-select');
      if (lotSelect) lotSelect.options.length = 0;
    }
    SowLocation.list = data.locationList || [];
    ReheatCheck.list = data.reheatCheckList || [];
    PregCheck.list = data.pregnancyCheckList || [];
    PenTask.list = data.penTaskList || [];
    App.penList = data.penList || [];
    if (data.penTaskConfig) {
      PenTask.setMaster(data.penTaskConfig);
    }
    if (data.sowCards && typeof SowCard !== 'undefined' && SowCard.saveCached) {
      App.cardSaveFailed = false;
      Object.keys(data.sowCards).forEach(function(no) {
        if (!preserveCards || !SowCard.loadCached(no)) {
          if (!SowCard.saveCached(no, data.sowCards[no])) App.cardSaveFailed = true;
        }
      });
    }
    if (render !== false) App.writeSnapshot(data);
    if (render !== false) App.navigateTo(App.currentPage);
  },
  snapshotData: function() {
    return JSON.parse(JSON.stringify({
      morningList: Breeding.list, postMatingList: PostMating.list,
      farrowingList: Farrowing.list, accidentList: Farrowing.accidentList,
      locationList: SowLocation.list, reheatCheckList: ReheatCheck.list,
      pregnancyCheckList: PregCheck.list, penTaskList: PenTask.list, penList: App.penList,
      nursingList: typeof Nursing !== 'undefined' ? Nursing.list : [],
      matingPlanList: typeof MatingPlan !== 'undefined' ? MatingPlan.list : [],
      semenMakers: typeof SemenMaker !== 'undefined' ? SemenMaker.load() : [],
      sowMasterReadOnly: App.sowMasterReadOnly,
      penTaskConfig: {farrowingTypes: PenTask.farrowingTaskTypes, breedingTypes: PenTask.breedingTaskTypes,
        weaningTypes: PenTask.weaningTaskTypes && PenTask.weaningTaskTypes.length ? PenTask.weaningTaskTypes : undefined,
        days: PenTask.dueDays},
      __offlineApplied: App.snapshotApplied || []
    }));
  },
  readSnapshot: function() {
    try { return JSON.parse(localStorage.getItem(App.snapshotKey)) || null; } catch (e) { return null; }
  },
  replaySnapshot: function(data) {
    if (typeof SnapshotPatch === 'undefined') return data;
    OfflineSync.loadQueue().forEach(function(op) {
      if (op.localPatch) data = SnapshotPatch.apply(data, op.localPatch, op.id);
    });
    return data;
  },
  writeSnapshot: function(data) {
    // Cards have their own durable cache; avoid storing every full timeline twice.
    var snapshot = Object.assign({}, data); delete snapshot.sowCards;
    snapshot.sowMasterReadOnly = App.sowMasterReadOnly;
    try {
      localStorage.setItem(App.snapshotKey, JSON.stringify(snapshot));
      localStorage.setItem(App.snapshotKey + '-time', new Date().toISOString());
      App.snapshotSaveFailed = !!App.cardSaveFailed; return !App.cardSaveFailed;
    } catch (e) { App.snapshotSaveFailed = true; return false; }
  },
  prepareLocalMutation: function() {
    var data = App.readSnapshot();
    if (data) App.applyData(App.replaySnapshot(data), false, true);
    return App.snapshotData();
  },
  commitLocalMutation: function(op, before) {
    if (/^(recordWeaning|recordNursingWeaning|changeNursingWeaning|updateWeaningRecord|deleteWeaningRecord)$/.test(op.type)) {
      PenTask.refreshWeaningLocal(op);
    }
    if (typeof SnapshotPatch === 'undefined') return App.captureSnapshot();
    op.localPatch = SnapshotPatch.diff(before, App.snapshotData());
    if (!OfflineSync.persist(op)) {
      // If the enlarged operation hits quota, the original args are still saved.
      // Attempt the smaller snapshot update without replacing another tab's changes.
      var fallback = SnapshotPatch.apply(App.replaySnapshot(App.readSnapshot() || before), op.localPatch, op.id);
      App.applyData(fallback, false, true);
      var saved = App.writeSnapshot(fallback);
      if (!saved) App.toast('記録は保存済みですが一覧保存を再確認してください');
      return saved;
    }
    var data = App.replaySnapshot(App.readSnapshot() || before);
    App.applyData(data, false, true);
    return App.writeSnapshot(data);
  },
  captureSnapshot: function() {
    // A stale/background tab may replay durable deltas, never replace a newer view.
    var latest = App.readSnapshot();
    if (!latest) return App.writeSnapshot(App.snapshotData());
    return App.writeSnapshot(App.replaySnapshot(latest));
  },
  refresh: function() { App.refreshQuietly(false); },
  refreshQuietly: function(quiet) {
    if (App.refreshing) return;
    OfflineSync.queue = OfflineSync.loadQueue();
    if (OfflineSync.hasUnresolved()) {
      OfflineSync.retryPendingNow();
      if (quiet === false) App.toast('未送信・要確認の記録を保持しています。解決後に自動更新します');
      return;
    }
    App.refreshing = true;
    var revision = OfflineSync.mutationRevision();
    if (quiet === false) App.showLoading();
    google.script.run.withSuccessHandler(function(data) {
      App.refreshing = false; App.hideLoading();
      // Reject replies that predate an input made while the request was in flight.
      OfflineSync.queue = OfflineSync.loadQueue();
      if (OfflineSync.hasUnresolved() || revision !== OfflineSync.mutationRevision()) { OfflineSync.schedule(100); return; }
      App.applyData(data); OfflineSync.refreshCompleted();
      if (quiet === false) App.toast('更新しました');
    }).withFailureHandler(function(e) {
      App.refreshing = false; App.hideLoading();
      if (quiet === false) App.toast('更新エラー: ' + e.message);
      if (OfflineSync.needsRefresh) OfflineSync.schedule(15000);
    }).refreshAllData(App.authToken);
  },

  showLoading: function() { document.getElementById('loading').classList.add('active'); },
  hideLoading: function() { document.getElementById('loading').classList.remove('active'); },

  getStatusBadgeClass: function(status) {
    if (status === '継続') return 'check';
    if (status === '妊娠鑑定済') return 'pregnant';
    if (String(status || '').indexOf('廃用') >= 0) return 'empty';
    if (String(status || '').indexOf('空胎') >= 0 || status === '流産') return 'empty';
    if (status === '種付待ち') return 'check';
    if (status === '通常') return 'mated';
    return 'done';
  },

  toast: function(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    setTimeout(function() { el.classList.remove('show'); }, 2500);
  },

  tapShieldUntil: 0,
  actionGuards: {},
  armTapShield: function(ms) { App.tapShieldUntil = Date.now() + (ms || 400); },
  tapShielded: function() { return Date.now() < App.tapShieldUntil; },
  tryAction: function(key, ms) {
    if (App.tapShielded() || App.actionGuards[key]) return false;
    App.actionGuards[key] = true;
    setTimeout(function() { delete App.actionGuards[key]; }, ms || 450);
    return true;
  },
  confirmAction: function(message) {
    if (App.tapShielded() || !confirm(message)) return false;
    App.armTapShield(450);
    return true;
  },
  isFormField: function(el) {
    return el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
  },

  blurActiveElement: function() {
    var el = document.activeElement;
    if (App.isFormField(el) && typeof el.blur === 'function') el.blur();
  },

  prepareActionTap: function(e) {
    var target = e.target;
    if (App.isFormField(target)) return;
    if (e.type === 'click' && App.tapShielded()) {
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (target && target.closest && target.closest('button,[onclick],.tab-bar button,.section-toggle,.list-item,.pen-tap,.bt-chip,.tl-delete')) {
      App.blurActiveElement();
    }
  },

  showModal: function(id) { document.getElementById(id).classList.add('active'); },
  hideModal: function(id) {
    App.blurActiveElement();
    document.getElementById(id).classList.remove('active');
  }
};

document.addEventListener('DOMContentLoaded', App.init);
