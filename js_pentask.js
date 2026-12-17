// ペン作業（子豚向け処置・母豚ワクチン）画面

var PenTask = {
  list: [],
  farrowingTaskTypes: [],
  breedingTaskTypes: [],
  weaningTaskTypes: [],
  weaningStartDate: '2026-12-17',
  weaningDueDays: 7,
  taskTypes: [],
  dueDays: {},
  selectedPen: null,
  selectedLot: '',
  masterLoaded: false,
  masterRefreshing: false,
  masterCheckedAt: 0,
  masterMessage: '',
  displayDay: '',
  dayTimer: null,

  isWeaningTask: function(type) {
    return type === '離乳後サーコ' || type === '離乳後丹毒生';
  },

  setMaster: function(config) {
    if (!config || !Array.isArray(config.farrowingTypes) || !Array.isArray(config.breedingTypes) || !config.days || typeof config.days !== 'object') return false;
    // 旧版の保存データでは離乳後の2項目も分娩舎に含まれていた。
    var weaning = Array.isArray(config.weaningTypes) ? config.weaningTypes :
      config.farrowingTypes.concat(Object.keys(config.days));
    PenTask.weaningTaskTypes = weaning.filter(function(type, i) {
      return PenTask.isWeaningTask(type) && weaning.indexOf(type) === i;
    });
    PenTask.farrowingTaskTypes = config.farrowingTypes.filter(function(type) { return !PenTask.isWeaningTask(type); });
    PenTask.breedingTaskTypes = config.breedingTypes.slice();
    PenTask.dueDays = Object.assign({}, config.days);
    PenTask.weaningTaskTypes.forEach(function(type) { PenTask.dueDays[type] = PenTask.weaningDueDays; });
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
    var areaType = pen && pen.areaType;
    var masterTypes = areaType === 'breeding' ? PenTask.breedingTaskTypes :
      areaType === 'weaning' ? PenTask.weaningTaskTypes : PenTask.farrowingTaskTypes;
    if (PenTask.masterLoaded) return masterTypes;
    if (pen && pen.taskTypes && pen.taskTypes.length) return pen.taskTypes;
    if (masterTypes && masterTypes.length) return masterTypes;
    for (var i = 0; i < PenTask.list.length; i++) {
      if (PenTask.list[i].areaType === areaType && PenTask.list[i].taskTypes && PenTask.list[i].taskTypes.length) {
        return PenTask.list[i].taskTypes;
      }
    }
    return [];
  },

  // 作業名の全角・半角だけが変わっても、記録済みの接種日を使う。
  taskKey: function(type) {
    return String(type).normalize('NFKC').trim();
  },

  alignTaskNames: function(tasks, types) {
    Object.keys(tasks).forEach(function(oldName) {
      if (types.indexOf(oldName) !== -1) return;
      var key = PenTask.taskKey(oldName);
      var name = types.find(function(type) { return PenTask.taskKey(type) === key; });
      if (!name) return;
      if (!tasks[name] || tasks[oldName].date > (tasks[name].date || '')) tasks[name] = tasks[oldName];
      delete tasks[oldName];
    });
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
    if (!PenTask.masterLoaded) types = types.filter(function(t) { return !PenTask.isWeaningTask(t); });
    var priorTasks = destination && destination.tasks || previous && previous.tasks || {};
    var tasks = Object.assign({}, priorTasks);
    if (target.areaType === 'breeding') PenTask.alignTaskNames(tasks, types);
    types.forEach(function(type) {
      var prior = tasks[type] || {};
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

  // 1日1群。各母豚の離乳頭数を保持して、移動や再読込のたびに足し直さない。
  refreshWeaningLocal: function(operation) {
    var today = App.today(), groups = Object.create(null);
    var types = PenTask.weaningTaskTypes.slice();
    function groupFor(date) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < PenTask.weaningStartDate || date > today) return null;
      if (groups[date]) return groups[date];
      var age = (Date.parse(today) - Date.parse(date)) / 86400000;
      if (!Number.isInteger(age)) return null;
      return groups[date] = { areaType: 'weaning', penNo: '離乳:' + date, startDate: date,
        startSource: 'weaning', ageDays: age, dayLabel: '離乳後', counts: Object.create(null), tasks: {} };
    }
    function include(date, sn, count) {
      if (!sn || !Number.isInteger(Number(count)) || Number(count) <= 0) return;
      var group = groupFor(date);
      if (group) group.counts[sn] = Number(count);
    }
    // 哺乳履歴の表示期間を過ぎた母豚や廃用母豚の子豚も、離乳記録を基に残す。
    PenTask.list = PenTask.list.filter(function(p) {
      if (!PenTask.masterLoaded && p.taskTypes) p.taskTypes.forEach(function(type) {
        if (PenTask.isWeaningTask(type) && types.indexOf(type) < 0) types.push(type);
      });
      if (p.areaType !== 'weaning') return true;
      var group = groupFor(p.startDate);
      if (group) {
        group.tasks = Object.assign({}, p.tasks);
        Object.keys(p.counts || {}).forEach(function(sn) { include(p.startDate, sn, p.counts[sn]); });
      }
      return false;
    });
    var nursing = typeof Nursing !== 'undefined' && Nursing.list || [];
    nursing.forEach(function(item) {
      var sn = String(item.sowNo), w = item.weaning;
      if (!item.farrowDate) return;
      // 現在の分娩周期だけを置き換える。離乳日・頭数の訂正と取消にも追従。
      Object.keys(groups).forEach(function(date) {
        if (date >= item.farrowDate) delete groups[date].counts[sn];
      });
      if (w && w.date >= item.farrowDate) include(w.date, sn, w.weaned);
    });
    // 哺乳履歴が端末にないときも、個体カードや離乳・移動の入力を即時反映する。
    if (operation) {
      var args = operation.args, sn = String(args[0]);
      if (operation.type === 'recordWeaning' || operation.type === 'recordNursingWeaning') {
        include(args[1], sn, args[2]);
      } else if (operation.type === 'updateWeaningRecord' || operation.type === 'deleteWeaningRecord') {
        if (groups[args[1]]) delete groups[args[1]].counts[sn];
        if (operation.type === 'updateWeaningRecord') include(args[4], sn, args[5]);
      }
    }
    Object.keys(groups).sort().forEach(function(date) {
      var group = groups[date];
      group.sows = Object.keys(group.counts).sort(function(a, b) {
        return (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0) || a.localeCompare(b);
      });
      if (!group.sows.length) return;
      group.headCount = group.sows.reduce(function(total, sn) { return total + group.counts[sn]; }, 0);
      group.taskTypes = types.slice();
      types.forEach(function(type) {
        var done = (group.tasks[type] || {}).date || '';
        if (done < date) done = '';
        group.tasks[type] = { date: done, dueDay: PenTask.weaningDueDays,
          state: done ? 'done' : group.ageDays >= PenTask.weaningDueDays ? 'overdue' : 'pending' };
      });
      PenTask.list.push(group);
    });
  },

  showWeaningGroup: function(group) {
    if (!group.taskTypes.length) return false;
    // 一覧を短く保つ。完了直後は誤登録を取り消せるよう少なくとも7日間残す。
    return group.ageDays < 14 || group.taskTypes.some(function(type) {
      var task = group.tasks[type];
      return !task.date || Date.parse(App.today()) - Date.parse(task.date) < 7 * 86400000;
    });
  },

  refreshTargetsLocal: function() {
    if (typeof SowLocation === 'undefined' || !Array.isArray(SowLocation.list)) return;
    PenTask.refreshWeaningLocal();
    var previous = PenTask.list;
    PenTask.list = previous.filter(function(p) { return p.areaType === 'weaning'; });
    SowLocation.list.forEach(function(sow) {
      var prior = previous.find(function(p) { return String(p.penNo) === String(sow.penNo); });
      PenTask.addTargetLocal(sow.sowNo, sow.penNo, PenTask.targetForSow(sow, sow.area), prior);
    });
    var order = { farrowing: 0, weaning: 1, breeding: 2 };
    PenTask.list.sort(function(a, b) {
      if (a.areaType !== b.areaType) return order[a.areaType] - order[b.areaType];
      if (a.areaType === 'weaning') return a.startDate.localeCompare(b.startDate);
      return (parseInt(a.penNo, 10) || 99999) - (parseInt(b.penNo, 10) || 99999);
    });
  },

  moveSowLocal: function(sowNo, penNo, area, dateStr, sow) {
    PenTask.refreshWeaningLocal();
    var sn = String(sowNo);
    var pen = String(penNo);
    var previous = PenTask.findPen(pen);
    var target = PenTask.targetForSow(sow, area);
    PenTask.list.forEach(function(p) {
      if (p.areaType === 'weaning') return;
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
    if (pen.areaType === 'weaning') {
      if (pen.ageDays < PenTask.weaningDueDays) return { state: 'pending', label: '－' };
      return { state: pen.ageDays === PenTask.weaningDueDays ? 'today' : 'overdue', label: '×' };
    }
    var useCross = pen.areaType === 'farrowing' && /^(去勢|豚熱)$/.test(type);
    var scheduled = useCross || pen.areaType === 'breeding' || /ワクチン|予防接種|豚熱|サーコ|丹毒/.test(type);
    if (scheduled && task.dueDay > 0) {
      var days = task.dueDay - pen.ageDays;
      if (days > 0 && days <= 7) return { state: 'soon', label: 'あと' + days + '日' };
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

  renderTaskCells: function(pen, types) {
    return types.map(function(type) {
      var display = PenTask.taskDisplay(pen, type);
      return '<td class="' + PenTask.displayClass(display) + '">' + display.label + '</td>';
    }).join('');
  },

  renderWeaning: function(rows) {
    if (!rows.length && !PenTask.weaningTaskTypes.length) return '';
    var html = '<div class="loc-group-header">離乳舎　' + rows.length + '群（離乳から7日後）</div>';
    if (!rows.length) return html + '<div class="pentask-group-empty">現在の対象はありません</div>';
    var types = rows[0].taskTypes;
    function shortDate(date) { return date.slice(5).replace('-', '/'); }
    html += '<table class="pentask-table pentask-table-weaning"><thead><tr><th>離乳日</th><th>頭数</th><th>予定日</th>';
    types.forEach(function(type) { html += '<th>' + PenTask.escapeText(type.replace(/^離乳後/, '')) + '</th>'; });
    html += '</tr></thead><tbody>';
    rows.forEach(function(group) {
      var due = new Date(Date.parse(group.startDate) + PenTask.weaningDueDays * 86400000).toISOString().slice(0, 10);
      html += '<tr onclick="PenTask.openModal(\'' + group.penNo + '\')">' +
        '<td><strong>' + shortDate(group.startDate) + '</strong></td><td>' + group.headCount +
        '頭</td><td>' + shortDate(due) + '</td>' + PenTask.renderTaskCells(group, types) + '</tr>';
    });
    return html + '</tbody></table>';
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

    var tableClass = isBreeding ? (taskTypes.length <= 3 ? ' pentask-table-breeding' : '') : ' pentask-table-farrowing';
    html += '<table class="pentask-table' + tableClass + '">';
    html += '<thead><tr>';
    html += '<th>Pen</th>';
    html += '<th>母豚</th>';
    html += '<th>' + (isBreeding ? '種付後' : '日齢') + '</th>';
    for (var i = 0; i < taskTypes.length; i++) {
      html += '<th>' + (isBreeding ? PenTask.renderTaskHeading(taskTypes[i]) : PenTask.escapeText(taskTypes[i])) + '</th>';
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
      html += PenTask.renderTaskCells(p, taskTypes) + '</tr>';
    }
    return html + '</tbody></table>';
  },

  render: function() {
    PenTask.scheduleDayRefresh();
    PenTask.refreshTargetsLocal();
    PenTask.showMasterStatus();
    var container = document.getElementById('pentask-list');
    var farrowingRows = [];
    var weaningRows = [];
    var breedingRows = [];
    var list = PenTask.list || [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.areaType === 'breeding') breedingRows.push(p);
      else if (p.areaType === 'weaning') {
        if (PenTask.showWeaningGroup(p)) weaningRows.push(p);
      }
      else farrowingRows.push(p); // 旧キャッシュの行は分娩舎として扱う
    }
    container.innerHTML = PenTask.renderGroup(farrowingRows, 'farrowing') +
      PenTask.renderWeaning(weaningRows) +
      PenTask.renderGroup(breedingRows, 'breeding');
  },

  openModal: function(penNo, preserveInput) {
    PenTask.scheduleDayRefresh();
    var input = document.getElementById('pentask-date');
    var savedDate = preserveInput ? input.value : '';
    var selected = preserveInput ? Array.prototype.map.call(document.querySelectorAll('input[name="pentask-type"]:checked'), function(el) { return PenTask.taskKey(el.value); }) : [];
    PenTask.refreshTargetsLocal();
    var pen = PenTask.findPen(penNo);
    if (String(penNo).indexOf('離乳:') === 0 && (!pen || !pen.taskTypes.length ||
        (preserveInput && PenTask.selectedLot !== JSON.stringify(pen.counts)))) {
      App.hideModal('pentask-modal');
      App.toast('離乳記録が変わりました。対象の群を選び直してください');
      return;
    }
    if (!pen) { App.toast('今回の分娩・種付の記録がある作業対象ペンを選んでください'); return; }
    PenTask.selectedPen = penNo;
    var isLot = pen.areaType === 'weaning';
    PenTask.selectedLot = isLot ? JSON.stringify(pen.counts) : '';
    input.min = isLot ? pen.startDate : '';
    input.max = isLot ? App.today() : '';
    var dayText = pen.areaType === 'breeding' ? '種付後' + pen.ageDays + '日' : '日齢' + pen.ageDays + '日';
    document.getElementById('pentask-pen-label').textContent = isLot
      ? pen.startDate + ' 離乳・' + pen.headCount + '頭\n母豚No. ' + pen.sows.join('、')
      : 'Pen ' + penNo + ' （' + dayText + '）';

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
          ' <button type="button" class="pt-undo" data-type="' + PenTask.escapeText(type) + '" data-date="' + PenTask.escapeText(t.date || '') +
          '" onclick="event.stopPropagation();PenTask.undo(this.dataset.type,this.dataset.date)">取消</button></span>';
      } else if (display.state !== 'pending') {
        labelExtra = '<span class="pt-deadline ' + PenTask.displayClass(display) + '">' + (display.detail || display.label) + '</span>';
      }
      html += disabled ? '<div class="pt-check-row">' : '<label class="pt-check-row">';
      html += '<input type="checkbox" name="pentask-type" value="' + PenTask.escapeText(type) + '"' +
        (disabled ? ' disabled' : selected.indexOf(PenTask.taskKey(type)) >= 0 ? ' checked' : '') + '>';
      html += '<span class="pt-check-name">' + PenTask.escapeText(type) + '</span>';
      html += labelExtra;
      html += disabled ? '</div>' : '</label>';
    }
    box.innerHTML = html;

    if (preserveInput) input.value = savedDate;
    else App.setDateDefault('pentask-date');
    App.showModal('pentask-modal');
    if (!preserveInput) PenTask.refreshMaster(false);
  },

  // 保存直前に他画面の入力も読み直した後、離乳ロットを再構成して対象を確認する。
  validateLot: function(penNo, types, date, undo) {
    if (String(penNo).indexOf('離乳:') !== 0) return true;
    PenTask.refreshWeaningLocal();
    var lot = PenTask.findPen(penNo);
    if (!lot || PenTask.selectedLot !== JSON.stringify(lot.counts) || types.some(function(type) {
      var task = lot.tasks[type];
      return !task || lot.taskTypes.indexOf(type) < 0 || (undo ? task.date !== date : !!task.date);
    })) {
      App.hideModal('pentask-modal');
      PenTask.render();
      App.toast('離乳群または作業記録が変わりました。選び直してください');
      return false;
    }
    if (!undo && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < lot.startDate || date > App.today())) {
      App.toast('実施日は離乳日から今日までの日付を選んでください');
      return false;
    }
    return true;
  },

  submit: async function() {
    var penNo = PenTask.selectedPen;
    var dateStr = document.getElementById('pentask-date').value;
    var checks = document.querySelectorAll('input[name="pentask-type"]:checked');
    var types = [];
    for (var i = 0; i < checks.length; i++) types.push(checks[i].value);
    if (types.length === 0) { App.toast('作業を1つ以上選択してください'); return; }

    if (!await OfflineSync.enqueueDurably('recordPenTasks', [penNo, types, dateStr], {
      validateLocal: function() { return PenTask.validateLot(penNo, types, dateStr, false); },
      applyLocal: function() {
        var pen = PenTask.findPen(penNo);
        if (pen) types.forEach(function(type) {
          var oldTask = pen.tasks[type] || {};
          pen.tasks[type] = { date: dateStr, state: 'done', dueDay: oldTask.dueDay || 0 };
        });
        PenTask.render();
      }
    })) return;
    App.hideModal('pentask-modal');
    App.toast(types.length + '件記録しました');
  },

  undo: async function(type, dateStr) {
    var penNo = PenTask.selectedPen;
    if (!confirm(type + ' (' + dateStr + ') を取り消しますか？')) return;
    if (!await OfflineSync.enqueueDurably('deletePenTask', [penNo, type, dateStr], {
      validateLocal: function() { return PenTask.validateLot(penNo, [type], dateStr, true); },
      applyLocal: function() {
        var pen = PenTask.findPen(penNo);
        if (pen) {
          if (pen.areaType === 'breeding') PenTask.alignTaskNames(pen.tasks, PenTask.getTaskTypes(pen));
          var dueDay = (pen.tasks[type] || {}).dueDay || 0;
          pen.tasks[type] = { date: '', state: dueDay > 0 && pen.ageDays >= dueDay ? 'overdue' : 'pending', dueDay: dueDay };
        }
        PenTask.openModal(penNo);
        PenTask.render();
      }
    })) return;
    App.toast('取り消しました');
  }
};
