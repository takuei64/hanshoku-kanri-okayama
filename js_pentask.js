// ペン作業（子豚向け処置・母豚ワクチン）画面

var PenTask = {
  list: [],
  farrowingTaskTypes: [],
  breedingTaskTypes: [],
  taskTypes: [],
  dueDays: {},
  selectedPen: null,
  masterLoaded: false,
  masterRefreshing: false,
  masterCheckedAt: 0,
  masterMessage: '',
  displayDay: '',
  dayTimer: null,

  setMaster: function(config) {
    if (!config || !Array.isArray(config.farrowingTypes) || !Array.isArray(config.breedingTypes) || !config.days || typeof config.days !== 'object') return false;
    PenTask.farrowingTaskTypes = config.farrowingTypes.slice();
    PenTask.breedingTaskTypes = config.breedingTypes.slice();
    PenTask.dueDays = Object.assign({}, config.days);
    PenTask.masterLoaded = true;
    return true;
  },

  showMasterStatus: function() {
    ['pentask-master-status', 'pentask-modal-master-status'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.textContent = PenTask.masterMessage;
    });
  },

  refreshVisible: function() {
    if (App.currentPage === 'pentask') PenTask.render();
    var modal = document.getElementById('pentask-modal');
    if (modal && modal.classList.contains('active') && PenTask.selectedPen) PenTask.openModal(PenTask.selectedPen, true);
  },

  // 開いたままでも日本時間の翌日になったら端末内で再表示。定期通信はしない。
  scheduleDayRefresh: function() {
    var today = App.today();
    if (PenTask.displayDay === today) return;
    PenTask.displayDay = today;
    if (typeof window === 'undefined') return;
    clearTimeout(PenTask.dayTimer);
    var midnight = Date.parse(today + 'T00:00:00+09:00') + 86400000;
    PenTask.dayTimer = setTimeout(PenTask.refreshVisible, Math.max(1000, midnight - Date.now() + 100));
  },

  /** Read only the master, even while unsent animal records prevent a full refresh. */
  refreshMaster: function(force) {
    // スリープ復帰時は圏外でも日付を更新する。
    if (force && PenTask.displayDay && PenTask.displayDay !== App.today()) PenTask.refreshVisible();
    if (PenTask.masterRefreshing || (!force && Date.now() - PenTask.masterCheckedAt < 30000)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      PenTask.masterMessage = '圏外のため、保存済みの作業設定を表示しています';
      PenTask.showMasterStatus(); return;
    }
    if (typeof google === 'undefined' || !google.script || !google.script.run) return;
    PenTask.masterRefreshing = true;
    PenTask.masterMessage = '作業マスターの最新設定を確認しています…';
    PenTask.showMasterStatus();
    function failed(error) {
      PenTask.masterRefreshing = false;
      PenTask.masterCheckedAt = Date.now();
      PenTask.masterMessage = error && (error.authRequired || error.category === 'auth' || /認証|ログイン/.test(error.message || ''))
        ? '最新設定の確認には再ログインが必要です。保存済みの設定は使えます'
        : '最新設定を確認できませんでした。保存済みの設定を表示しています';
      PenTask.showMasterStatus();
    }
    try {
      google.script.run.withSuccessHandler(function(config) {
        if (!config || !Array.isArray(config.farrowingTypes) || !Array.isArray(config.breedingTypes) || !config.days) { failed(); return; }
        // Read the latest saved snapshot at response time, preserving every queued local change.
        var data = App.replaySnapshot(App.readSnapshot() || App.snapshotData());
        data.penTaskConfig = config;
        App.applyData(data, false, true);
        PenTask.refreshTargetsLocal();
        var saved = App.writeSnapshot(App.snapshotData());
        PenTask.masterRefreshing = false;
        PenTask.masterCheckedAt = Date.now();
        PenTask.masterMessage = saved ? '作業マスターの最新設定を反映しました' : '設定を表示しましたが、端末への保存を確認してください';
        PenTask.showMasterStatus();
        PenTask.refreshVisible();
      }).withFailureHandler(failed).getPenTaskMaster(App.authToken);
    } catch (error) { failed(error); }
  },

  findPen: function(penNo) {
    for (var i = 0; i < PenTask.list.length; i++) {
      if (String(PenTask.list[i].penNo) === String(penNo)) return PenTask.list[i];
    }
    return null;
  },

  getTaskTypes: function(pen) {
    if (PenTask.masterLoaded) return (pen && pen.areaType === 'breeding' ? PenTask.breedingTaskTypes : PenTask.farrowingTaskTypes) || [];
    if (pen && pen.taskTypes && pen.taskTypes.length) return pen.taskTypes;
    var areaType = pen && pen.areaType;
    var masterTypes = areaType === 'breeding' ? PenTask.breedingTaskTypes : PenTask.farrowingTaskTypes;
    if (masterTypes && masterTypes.length) return masterTypes;
    for (var i = 0; i < PenTask.list.length; i++) {
      if (PenTask.list[i].areaType === areaType && PenTask.list[i].taskTypes && PenTask.list[i].taskTypes.length) {
        return PenTask.list[i].taskTypes;
      }
    }
    return [];
  },

  targetForSow: function(sow, area) {
    if (!sow || /^(廃用|死亡|淘汰)$/.test(sow.status || sow.matingStatus || '')) return null;
    var areaType = /^(ストール|交配舎|種付舎|繁殖舎)$/.test(area) ? 'breeding' : area === '分娩舎' ? 'farrowing' : '';
    if (!areaType) return null;
    var matingDate = sow.latestMatingDate || '';
    var farrowDate = sow.latestFarrowingDate || '';
    // 圏外で登録した実分娩も、同期前から同じ起点で扱う。
    var nursing = typeof Nursing !== 'undefined' && Nursing.findItem ? Nursing.findItem(sow.sowNo) : null;
    if (nursing && nursing.farrowDate > farrowDate) farrowDate = nursing.farrowDate;
    var startDate;
    if (areaType === 'farrowing') {
      if (!farrowDate || (matingDate && farrowDate <= matingDate)) return null;
      startDate = farrowDate;
    } else {
      if (!matingDate || (farrowDate && farrowDate > matingDate)) return null;
      if (/^(空胎|流産)$/.test(sow.status || sow.matingStatus || '') || (sow.emptyDate && sow.emptyDate >= matingDate)) return null;
      startDate = matingDate;
    }
    var age = Math.floor((Date.parse(App.today()) - Date.parse(startDate)) / 86400000);
    if (!Number.isFinite(age) || age < 0 || age > (areaType === 'farrowing' ? 50 : 150)) return null;
    return { areaType: areaType, startDate: startDate, startSource: areaType === 'farrowing' ? 'farrow' : 'mating', ageDays: age };
  },

  addTargetLocal: function(sowNo, penNo, target, previous) {
    if (!target) return;
    var pen = String(penNo), sn = String(sowNo);
    var destination = PenTask.findPen(pen);
    var startDate = destination && destination.startDate > target.startDate ? destination.startDate : target.startDate;
    var age = Math.floor((Date.parse(App.today()) - Date.parse(startDate)) / 86400000);
    var types = PenTask.getTaskTypes({ areaType: target.areaType });
    if (!PenTask.masterLoaded && !types.length && previous && previous.taskTypes) types = previous.taskTypes.slice();
    var priorTasks = destination && destination.tasks || previous && previous.tasks || {};
    var tasks = Object.assign({}, priorTasks);
    types.forEach(function(type) {
      var prior = priorTasks[type] || {};
      var date = prior.date && prior.date >= startDate ? prior.date : '';
      var dueDay = Object.prototype.hasOwnProperty.call(PenTask.dueDays, type) ? Number(PenTask.dueDays[type]) || 0 : Number(prior.dueDay) || 0;
      tasks[type] = { date: date, state: date ? 'done' : dueDay > 0 && age >= dueDay ? 'overdue' : 'pending', dueDay: dueDay };
    });
    if (!destination) {
      destination = { penNo: pen, sows: [] };
      PenTask.list.push(destination);
    }
    destination.areaType = target.areaType;
    destination.startDate = startDate;
    destination.startSource = target.startSource;
    destination.ageDays = age;
    destination.dayLabel = target.areaType === 'breeding' ? '種付後' : '日齢';
    destination.taskTypes = types.slice();
    destination.tasks = tasks;
    if (!destination.sows.some(function(no) { return String(no) === sn; })) destination.sows.push(sn);
    destination.sows.sort(function(a, b) { return (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0); });
  },

  refreshTargetsLocal: function() {
    if (typeof SowLocation === 'undefined' || !Array.isArray(SowLocation.list)) return;
    var previous = PenTask.list;
    PenTask.list = [];
    SowLocation.list.forEach(function(sow) {
      var prior = previous.find(function(p) { return String(p.penNo) === String(sow.penNo); });
      PenTask.addTargetLocal(sow.sowNo, sow.penNo, PenTask.targetForSow(sow, sow.area), prior);
    });
    PenTask.list.sort(function(a, b) {
      if (a.areaType !== b.areaType) return a.areaType === 'farrowing' ? -1 : 1;
      return (parseInt(a.penNo, 10) || 99999) - (parseInt(b.penNo, 10) || 99999);
    });
  },

  moveSowLocal: function(sowNo, penNo, area, dateStr, sow) {
    var sn = String(sowNo);
    var pen = String(penNo);
    var previous = PenTask.findPen(pen);
    var target = PenTask.targetForSow(sow, area);
    PenTask.list.forEach(function(p) {
      p.sows = (p.sows || []).filter(function(no) { return String(no) !== sn; });
    });
    PenTask.addTargetLocal(sn, pen, target, previous);
    // 作業はPen単位なので、移動元の実施済み履歴を移動先へコピーしない。
    PenTask.list = PenTask.list.filter(function(p) { return p.sows.length; });
    PenTask.list.sort(function(a, b) { return (parseInt(a.penNo, 10) || 99999) - (parseInt(b.penNo, 10) || 99999); });
  },

  escapeText: function(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  },

  renderTaskHeading: function(type) {
    // 表示だけを改行し、作業マスター名・記録キーは元の文字列を使う。
    var text = String(type);
    var dose = text.match(/^(.*?)(\s*)([0-9０-９]+回目)$/);
    return '<span class="pt-task-name">' + PenTask.escapeText(dose ? dose[1] : text) + '</span>' +
      (dose ? dose[2].replace(/\s+/g, ' ') + '<span class="pt-task-dose">' + PenTask.escapeText(dose[3]) + '</span>' : '');
  },

  // 色分けは表示専用。保存済みの実施日・同期用の状態は書き換えない。
  taskDisplay: function(pen, type) {
    var task = pen.tasks[type] || {};
    if (task.state === 'done') return { state: 'done', label: (task.date || '').slice(5) };
    // 分娩舎の4項目は当日から「×」。離乳後の2項目は事前の予告を出さない。
    var noPreview = pen.areaType === 'farrowing' && /^(離乳後サーコ|離乳後丹毒生)$/.test(type);
    var useCross = noPreview || (pen.areaType === 'farrowing' && /^(去勢|豚熱)$/.test(type));
    var scheduled = useCross || pen.areaType === 'breeding' || /ワクチン|予防接種|豚熱|サーコ|丹毒/.test(type);
    if (scheduled && task.dueDay > 0) {
      var days = task.dueDay - pen.ageDays;
      if (!noPreview && days > 0 && days <= 7) return { state: 'soon', label: 'あと' + days + '日' };
      if (useCross && days <= 0) return { state: days === 0 ? 'today' : 'overdue', label: '×' };
      if (days === 0) return { state: 'today', label: '本日' };
      if (days < 0) return { state: 'overdue', label: -days + '日超過' };
    } else if (!scheduled && task.state === 'overdue') {
      return { state: 'overdue', label: '✗', detail: '期限超過' };
    }
    return { state: 'pending', label: '－' };
  },

  displayClass: function(display) {
    return 'pt-' + display.state + (display.label === '×' ? ' pt-cross' : '');
  },

  renderGroup: function(rows, areaType) {
    var isBreeding = areaType === 'breeding';
    var title = isBreeding ? '交配舎ペン' : '分娩舎ペン';
    var note = isBreeding
      ? '種付日からの日数、母豚ワクチン'
      : '最新分娩日からの日齢、子豚作業＋母豚ワクチン';
    var taskTypes = rows.length && rows[0].taskTypes ? rows[0].taskTypes : [];
    var html = '<div class="loc-group-header">' + title + ' ' + rows.length + '件（' + note + '）</div>';
    if (rows.length === 0) {
      return html + '<div class="pentask-group-empty">現在の対象ペンはありません</div>';
    }
    if (taskTypes.length === 0) {
      return html + '<div class="pentask-group-empty">保存済みの作業設定はありません。オンライン時に作業マスターを自動確認します</div>';
    }

    html += '<table class="pentask-table' + (isBreeding && taskTypes.length <= 3 ? ' pentask-table-breeding' : '') + '">';
    html += '<thead><tr>';
    html += '<th>Pen</th>';
    html += '<th>母豚</th>';
    html += '<th>' + (isBreeding ? '種付後' : '日齢') + '</th>';
    for (var i = 0; i < taskTypes.length; i++) {
      html += '<th>' + (isBreeding ? PenTask.renderTaskHeading(taskTypes[i]) : taskTypes[i]) + '</th>';
    }
    html += '</tr></thead><tbody>';
    for (var r = 0; r < rows.length; r++) {
      var p = rows[r];
      html += '<tr onclick="PenTask.openModal(\'' + p.penNo + '\')">';
      html += '<td><strong>' + p.penNo + '</strong></td>';
      var sowLabels = (p.sows || []).join(',');
      if (isBreeding && taskTypes.length <= 3) {
        sowLabels = (p.sows || []).map(function(no) {
          return '<span class="pt-sow-number">' + PenTask.escapeText(no) + '</span>';
        }).join(',<wbr>');
      }
      html += '<td style="font-size:11px">' + sowLabels + '</td>';
      var ageMark = !isBreeding && p.startSource && p.startSource !== 'farrow'
        ? ' <span style="font-size:10px;color:var(--text-sub)" title="分娩記録なし: ' +
          (p.startSource === 'estimated' ? '種付+114日推定' : '移動日基準') + '">(推)</span>'
        : '';
      html += '<td>' + p.ageDays + '日' + ageMark + '</td>';
      for (var t = 0; t < taskTypes.length; t++) {
        var display = PenTask.taskDisplay(p, taskTypes[t]);
        html += '<td class="' + PenTask.displayClass(display) + '">' + display.label + '</td>';
      }
      html += '</tr>';
    }
    return html + '</tbody></table>';
  },

  render: function() {
    PenTask.scheduleDayRefresh();
    PenTask.refreshTargetsLocal();
    PenTask.showMasterStatus();
    var container = document.getElementById('pentask-list');
    var farrowingRows = [];
    var breedingRows = [];
    var list = PenTask.list || [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.areaType === 'breeding') breedingRows.push(p);
      else farrowingRows.push(p); // 旧キャッシュの行は分娩舎として扱う
    }
    container.innerHTML = PenTask.renderGroup(farrowingRows, 'farrowing') +
      PenTask.renderGroup(breedingRows, 'breeding');
  },

  openModal: function(penNo, preserveInput) {
    PenTask.scheduleDayRefresh();
    var savedDate = preserveInput ? document.getElementById('pentask-date').value : '';
    var selected = preserveInput ? Array.prototype.map.call(document.querySelectorAll('input[name="pentask-type"]:checked'), function(el) { return el.value; }) : [];
    PenTask.refreshTargetsLocal();
    var pen = PenTask.findPen(penNo);
    if (!pen) { App.toast('今回の分娩・種付の記録がある作業対象ペンを選んでください'); return; }
    PenTask.selectedPen = penNo;
    var dayText = pen && pen.areaType === 'breeding'
      ? '種付後' + pen.ageDays + '日'
      : '日齢' + (pen ? pen.ageDays : 0) + '日';
    document.getElementById('pentask-pen-label').textContent = 'Pen ' + penNo +
      (pen ? ' （' + dayText + '）' : '');

    // チェックボックス生成（既に実施済みなら表示のみ、未済はチェック可）
    var box = document.getElementById('pentask-checks');
    var html = '';
    var taskTypes = PenTask.getTaskTypes(pen);
    for (var j = 0; j < taskTypes.length; j++) {
      var type = taskTypes[j];
      var display = PenTask.taskDisplay(pen, type);
      var disabled = display.state === 'done';
      var labelExtra = '';
      if (disabled) {
        var t = pen.tasks[type];
        labelExtra = ' <span style="color:var(--success);font-size:11px">実施済 ' + t.date +
          ' <span class="pt-undo" onclick="event.stopPropagation();PenTask.undo(\'' + type + '\',\'' + (t.date || '') + '\')">取消</span></span>';
      } else if (display.state !== 'pending') {
        labelExtra = '<span class="pt-deadline ' + PenTask.displayClass(display) + '">' + (display.detail || display.label) + '</span>';
      }
      html += '<label class="pt-check-row">';
      html += '<input type="checkbox" name="pentask-type" value="' + type + '"' + (disabled ? ' disabled' : selected.indexOf(type) >= 0 ? ' checked' : '') + '>';
      html += '<span class="pt-check-name">' + PenTask.escapeText(type) + '</span>';
      html += labelExtra;
      html += '</label>';
    }
    box.innerHTML = html;

    if (preserveInput) document.getElementById('pentask-date').value = savedDate;
    else App.setDateDefault('pentask-date');
    App.showModal('pentask-modal');
    if (!preserveInput) PenTask.refreshMaster(false);
  },

  submit: async function() {
    var penNo = PenTask.selectedPen;
    var dateStr = document.getElementById('pentask-date').value;
    var checks = document.querySelectorAll('input[name="pentask-type"]:checked');
    var types = [];
    for (var i = 0; i < checks.length; i++) types.push(checks[i].value);
    if (types.length === 0) { App.toast('作業を1つ以上選択してください'); return; }

    if (!await OfflineSync.enqueueDurably('recordPenTasks', [penNo, types, dateStr], { applyLocal: function() {
      for (var p = 0; p < PenTask.list.length; p++) {
      if (String(PenTask.list[p].penNo) !== String(penNo)) continue;
      for (var j = 0; j < types.length; j++) {
        var oldTask = PenTask.list[p].tasks[types[j]] || {};
        PenTask.list[p].tasks[types[j]] = { date: dateStr, state: 'done', dueDay: oldTask.dueDay || 0 };
      }
      break;
      }
      PenTask.render();
    } })) return;
    App.hideModal('pentask-modal');
    App.toast(types.length + '件記録しました');
  },

  undo: async function(type, dateStr) {
    var penNo = PenTask.selectedPen;
    if (!confirm(type + ' (' + dateStr + ') を取り消しますか？')) return;
    if (!await OfflineSync.enqueueDurably('deletePenTask', [penNo, type, dateStr], { applyLocal: function() {
      for (var i = 0; i < PenTask.list.length; i++) {
      if (String(PenTask.list[i].penNo) !== String(penNo)) continue;
      var t = PenTask.list[i].tasks[type];
      var dueDay = t ? t.dueDay : 21;
      var newState = PenTask.list[i].ageDays >= dueDay ? 'overdue' : 'pending';
      PenTask.list[i].tasks[type] = { date: '', state: newState, dueDay: dueDay };
      break;
      }
      PenTask.openModal(penNo);
      PenTask.render();
    } })) return;
    App.toast('取り消しました');
  }
};
