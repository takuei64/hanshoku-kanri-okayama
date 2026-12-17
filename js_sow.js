// 母豚現在地・個体カード

// === 画面2: 現在地一覧 ===
var SowLocation = {
  list: [],

  render: function() {
    SowLocation.filter();
  },

  moveSowNo: null,
  actionSowNo: null,

  findSow: function(sowNo) {
    return SowLocation.list.find(function(s) { return String(s.sowNo) === String(sowNo); });
  },

  penArea: function(penNo, fallback) {
    var pen = String(penNo);
    var master = App.penList || [];
    for (var i = 0; i < master.length; i++) {
      if (String(master[i].penNo) === pen) return master[i].area || '';
    }
    var known = SowLocation.list.find(function(s) { return String(s.penNo) === pen && s.area; });
    if (known) return known.area;
    var task = PenTask.findPen(pen);
    return task ? (task.areaType === 'breeding' ? '繁殖舎' : '分娩舎') : (fallback || '');
  },

  /** 全移動経路で同じ現在地を使い、作業の対象も移動先へ合わせる。 */
  applyMovementLocal: function(sowNo, penNo, dateStr, areaHint) {
    var sn = String(sowNo);
    var pen = String(penNo);
    var area = SowLocation.penArea(pen, areaHint);
    var location = SowLocation.findSow(sn);
    // 過去日付の記録は残すが、より新しい現在地を巻き戻さない。
    if (location && location.latestMoveDate && dateStr < location.latestMoveDate) return;
    var lists = [SowLocation.list, Breeding.list, PostMating.list, ReheatCheck.list, Farrowing.list, PregCheck.list];
    if (typeof Nursing !== 'undefined') lists.push(Nursing.list);
    if (typeof MatingPlan !== 'undefined') lists.push(MatingPlan.list);
    lists.forEach(function(list) {
      list.forEach(function(s) {
        if (String(s.sowNo) !== sn) return;
        s.penNo = pen;
        s.area = area;
        s.latestMoveDate = dateStr;
      });
    });
    if (!location) {
      location = { sowNo: sn, penNo: pen, area: area, latestMoveDate: dateStr, status: '', info: '' };
      SowLocation.list.push(location);
    }
    var isBreeding = /^(ストール|交配舎|種付舎|繁殖舎)$/.test(area);
    if (area && !isBreeding) {
      Breeding.list = Breeding.list.filter(function(s) { return String(s.sowNo) !== sn; });
    } else if (isBreeding && !Breeding.list.some(function(s) { return String(s.sowNo) === sn; })) {
      var movedAfterFarrow = location.latestFarrowingDate && (!location.latestMatingDate || location.latestFarrowingDate >= location.latestMatingDate);
      if (movedAfterFarrow || !location.latestMatingDate) {
        var days = Math.max(0, Math.floor((Date.parse(App.today()) - Date.parse(dateStr)) / 86400000)) || 0;
        Breeding.list.push({ sowNo: sn, penNo: pen, area: area, latestMoveDate: dateStr,
          reason: (movedAfterFarrow ? '離乳移動 ' : '育成/移動 ') + days + '日目',
          group: movedAfterFarrow ? 1 : 2, days: days, status: location.status || '', btHistory: [] });
      }
    }
    SowLocation.list.sort(function(a, b) { return (parseInt(a.penNo, 10) || 99999) - (parseInt(b.penNo, 10) || 99999); });
    PenTask.moveSowLocal(sn, pen, area, dateStr, location);
    var card = SowCard.loadCached(sn);
    if (card) {
      var baseline = JSON.parse(JSON.stringify(card));
      card.currentPen = pen;
      card.latestMoveDate = dateStr;
      SowCard.saveCached(sn, card, baseline);
    }
    SowLocation.renderRelated();
  },

  renderRelated: function() {
    if (App.currentPage === 'location') SowLocation.render();
    if (App.currentPage === 'breeding') Breeding.render();
    if (App.currentPage === 'farrowing') Farrowing.render();
    if (App.currentPage === 'weaning') Weaning.render();
    if (App.currentPage === 'pregcheck') PregCheck.render();
    if (App.currentPage === 'pentask') PenTask.render();
  },

  filter: function() {
    var query = (document.getElementById('location-search').value || '').trim();
    var filtered = SowLocation.list;
    if (query) {
      filtered = SowLocation.list.filter(function(s) {
        return String(s.sowNo).trim() === query;
      });
    }

    var container = document.getElementById('location-list');
    var countEl = document.getElementById('location-count');

    if (filtered.length === 0) {
      countEl.textContent = '';
      container.innerHTML = '<div class="empty-state"><div>該当する母豚がいません</div></div>';
      return;
    }

    countEl.textContent = 'アクティブ母豚 ' + filtered.length + '頭';

    // ペン番号昇順フラットリスト
    var html = '';
    for (var i = 0; i < filtered.length; i++) {
      var s = filtered[i];
      var statusBadge = '';
      if (s.status) {
        var cls = App.getStatusBadgeClass(s.status);
        statusBadge = '<span class="status-badge ' + cls + '" style="font-size:10px;padding:1px 4px;margin-left:6px">' + s.status + '</span>';
      }
      var areaLabel = s.area ? '<span style="font-size:10px;color:var(--text-sub);margin-left:4px">' + s.area + '</span>' : '';
      html += '<div class="list-item" onclick="SowLocation.openActionSheet(\'' + s.sowNo + '\')">';
      html += '<div style="flex:1"><strong>No.' + s.sowNo + '</strong>' + statusBadge;
      html += '<div style="font-size:11px;color:var(--text-sub)">' + s.info + '</div>';
      html += '</div>';
      if (s.penNo !== '未登録') {
        html += '<div class="pen-tap" onclick="event.stopPropagation();SowLocation.openMoveModal(\'' + s.sowNo + '\',\'' + s.penNo + '\')">Pen ' + s.penNo + areaLabel + '</div>';
      }
      html += '</div>';
    }
    container.innerHTML = html;
  },

  openActionSheet: function(sowNo) {
    var query = (document.getElementById('location-search').value || '').trim();
    if (query && String(sowNo).trim() !== query) {
      App.toast('検索した母豚Noと選択した母豚Noが一致しません');
      return;
    }
    SowLocation.actionSowNo = sowNo;
    document.getElementById('loc-action-sow-label').textContent = 'No.' + sowNo;
    App.showModal('loc-action-sheet');
  },

  actionCard: function() {
    App.hideModal('loc-action-sheet');
    App.navigateTo('sowcard', {sowNo: SowLocation.actionSowNo});
  },

  actionFarrowing: function() {
    App.hideModal('loc-action-sheet');
    Farrowing.openRecordModal(SowLocation.actionSowNo);
  },

  actionNursingGroup: function() {
    App.hideModal('loc-action-sheet');
    Nursing.openGroupModal(SowLocation.actionSowNo);
  },

  actionWeaning: function() {
    App.hideModal('loc-action-sheet');
    Nursing.openWeaningModal(SowLocation.actionSowNo);
  },

  actionAbortion: function() {
    App.hideModal('loc-action-sheet');
    Breeding.openStatusModal(SowLocation.actionSowNo, '流産');
  },

  actionDeath: function() {
    App.hideModal('loc-action-sheet');
    SowLocation.openDeathModal(SowLocation.actionSowNo);
  },

  actionRetire: function() {
    App.hideModal('loc-action-sheet');
    SowLocation.openRetirement(SowLocation.actionSowNo);
  },

  retirementSowNo: null,
  retirementSaving: false,
  retirementReasons: ['老産', '突然死', '四肢故障', '成績不良', '子豚を噛み殺す', 'その他'],

  openRetirement: function(sowNo) {
    if (SowLocation.retirementSaving) return;
    SowLocation.retirementSowNo = String(sowNo);
    document.getElementById('retirement-sow-label').textContent = 'No.' + sowNo;
    document.getElementById('retirement-date').value = App.today();
    document.getElementById('retirement-date').max = App.today();
    document.getElementById('retirement-reason').value = '老産';
    document.getElementById('retirement-other').value = '';
    SowLocation.updateRetirementReason();
    App.showModal('retirement-modal');
  },

  updateRetirementReason: function() {
    var other = document.getElementById('retirement-reason').value === 'その他';
    document.getElementById('retirement-other-group').style.display = other ? 'block' : 'none';
    document.getElementById('retirement-other').required = other;
  },

  submitRetirement: async function() {
    if (SowLocation.retirementSaving) return;
    var sowNo = SowLocation.retirementSowNo;
    var dateStr = document.getElementById('retirement-date').value;
    var parsed = Date.parse(dateStr + 'T00:00:00Z');
    var reason = document.getElementById('retirement-reason').value;
    var detail = document.getElementById('retirement-other').value.trim();
    if (!sowNo) { App.toast('母豚番号を確認してください'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== dateStr) {
      App.toast('廃用日を入力してください'); return;
    }
    if (dateStr > App.today()) { App.toast('廃用日は今日以前の日付にしてください'); return; }
    if (SowLocation.retirementReasons.indexOf(reason) < 0) { App.toast('廃用理由を選択してください'); return; }
    if (reason === 'その他' && (!detail || detail.length > 200)) { App.toast('その他の内容を200文字以内で入力してください'); return; }
    var label = reason === 'その他' ? reason + '：' + detail : reason;
    if (!confirm('No.' + sowNo + '\n廃用日：' + dateStr + '\n理由：' + label + '\nこの内容で廃用を登録しますか？')) return;
    SowLocation.retirementSaving = true;
    document.getElementById('retirement-submit').disabled = true;
    try {
      if (!await OfflineSync.enqueueDurably('recordStatusChange', [sowNo, '廃用（' + label + '）', dateStr], {
        applyLocal: function() { SowLocation.removeSowLocal(sowNo); }
      })) return;
      App.hideModal('retirement-modal');
      App.toast('廃用を記録しました');
    } finally {
      SowLocation.retirementSaving = false;
      document.getElementById('retirement-submit').disabled = false;
    }
  },

  removeSowLocal: function(sowNo) {
    sowNo = String(sowNo);
    SowLocation.list = SowLocation.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    Breeding.list = Breeding.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    Farrowing.list = Farrowing.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    ReheatCheck.list = ReheatCheck.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    PostMating.list = PostMating.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    PregCheck.list = PregCheck.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    // 離乳済みの子豚の接種予定は、母豚の廃用後も離乳日ごとに残す。
    if (PenTask.refreshWeaningLocal) PenTask.refreshWeaningLocal();
    Nursing.list = Nursing.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    MatingPlan.list = MatingPlan.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    Nursing.updateSubTabBadge();
    for (var i = 0; i < PenTask.list.length; i++) {
      if (PenTask.list[i].areaType === 'weaning') continue;
      PenTask.list[i].sows = PenTask.list[i].sows.filter(function(no) { return String(no) !== sowNo; });
    }
    PenTask.list = PenTask.list.filter(function(p) { return p.sows.length > 0; });
    if (App.currentPage === 'location') SowLocation.render();
    if (App.currentPage === 'breeding') Breeding.render();
    if (App.currentPage === 'farrowing') { Farrowing.render(); Nursing.render(); }
    if (App.currentPage === 'pregcheck') PregCheck.render();
    if (App.currentPage === 'pentask') PenTask.render();
  },

  actionMating: function() {
    App.hideModal('loc-action-sheet');
    Mating.open(SowLocation.actionSowNo);
  },

  actionPenTask: function() {
    App.hideModal('loc-action-sheet');
    var sowNo = SowLocation.actionSowNo;
    // 現在地リストから対象母豚のペンを引く
    var penNo = null;
    var area = '';
    for (var i = 0; i < SowLocation.list.length; i++) {
      if (String(SowLocation.list[i].sowNo) === String(sowNo)) {
        penNo = SowLocation.list[i].penNo;
        area = SowLocation.list[i].area || '';
        break;
      }
    }
    if (!penNo || penNo === '未登録') { App.toast('ペンが未登録です'); return; }
    // 現在地から開く場合も、作業一覧と同じ実分娩・種付の条件を使う。
    PenTask.refreshTargetsLocal();
    if (!PenTask.findPen(penNo)) {
      App.toast(area === '分娩舎' ? '今回の分娩記録がある母豚だけが子豚作業の対象です' : '現在の種付記録がある母豚だけが作業の対象です');
      return;
    }
    PenTask.openModal(penNo);
  },

  openDeathModal: function(sowNo) {
    SowLocation.actionSowNo = sowNo;
    document.getElementById('death-sow-label').textContent = 'No.' + sowNo;
    document.getElementById('death-count').value = '';
    document.getElementById('death-cause').value = '';
    document.getElementById('death-memo').value = '';
    document.getElementById('death-submit').disabled = false;
    App.setDateDefault('death-date');
    App.showModal('death-modal');
  },

  submitDeath: async function() {
    var sowNo = SowLocation.actionSowNo;
    var dateStr = document.getElementById('death-date').value;
    var count = Number(document.getElementById('death-count').value);
    var cause = document.getElementById('death-cause').value || 'その他';
    var memo = document.getElementById('death-memo').value.trim();

    if (!Number.isInteger(count) || count <= 0) { App.toast('頭数を入力してください'); return; }

    if (!await OfflineSync.enqueueDurably('recordNursingAccident', [sowNo, dateStr, count, cause, '', memo], {
      applyLocal: function() {
        Farrowing.accidentList.unshift({ sowNo: sowNo, date: dateStr, count: count, cause: cause, weightKg: '', memo: memo });
        Nursing.applyDeathLocal(sowNo, dateStr, count, cause, memo);
      }
    })) return;
    App.hideModal('death-modal');
    App.toast('子豚死亡を登録しました');
  },

  openMoveModal: function(sowNo, currentPen) {
    SowLocation.moveSowNo = sowNo;
    document.getElementById('loc-move-sow-label').textContent = 'No.' + sowNo + '（現在 Pen ' + currentPen + '）';
    document.getElementById('loc-move-pen').value = '';
    App.setDateDefault('loc-move-date');
    App.showModal('loc-move-modal');
  },

  submitMove: async function() {
    var penNo = document.getElementById('loc-move-pen').value.trim();
    var dateStr = document.getElementById('loc-move-date').value;
    if (!penNo) { App.toast('ペンNoを入力してください'); return; }
    if (!dateStr) { App.toast('移動日を入力してください'); return; }

    var sowNo = SowLocation.moveSowNo;
    if (!await OfflineSync.enqueueDurably('recordMovement', [sowNo, penNo, dateStr], {
      applyLocal: function() { SowLocation.applyMovementLocal(sowNo, penNo, dateStr); }
    })) return;
    App.hideModal('loc-move-modal');
    App.toast('移動を記録しました');
  }
};

// === 画面3: 個体カード ===
var SowCard = {
  searchSeq: 0,
  currentData: null,
  editIndex: -1,
  editOriginal: null,
  editBaseline: null,

  esc: function(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function(c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  },

  saveCached: function(sowNo, data, baseline) {
    try {
      var key = 'hanshoku-kanri-okayama-v1:sow-card:' + String(sowNo);
      // Local edits merge only their own changes into the latest card. Server
      // refreshes omit baseline and replace the card after the revision check.
      if (baseline && typeof SnapshotPatch !== 'undefined') {
        var latest = JSON.parse(localStorage.getItem(key) || 'null') || baseline;
        data = SnapshotPatch.apply(latest, SnapshotPatch.diff(baseline, data));
        if (data.timeline) data.timeline.sort(function(a, b) { return (a.date || '').localeCompare(b.date || ''); });
      }
      localStorage.setItem(key, JSON.stringify(data));
      if (SowCard.currentData && String(SowCard.currentData.info.sowNo) === String(sowNo)) SowCard.currentData = data;
      return true;
    } catch (e) { return false; }
  },

  loadCached: function(sowNo) {
    try {
      var saved = JSON.parse(localStorage.getItem('hanshoku-kanri-okayama-v1:sow-card:' + String(sowNo)) || 'null');
      if (saved) return saved;
    } catch (e) {}
    if (SowCard.currentData && String(SowCard.currentData.info.sowNo) === String(sowNo)) return SowCard.currentData;
    return null;
  },

  search: function(sowNo, refresh) {
    if (!sowNo) {
      sowNo = parseInt(document.getElementById('card-search-input').value);
    } else {
      document.getElementById('card-search-input').value = sowNo;
    }
    if (!sowNo) { App.toast('母豚番号を入力してください'); return; }
    var sequence = ++SowCard.searchSeq;

    var cached = SowCard.loadCached(sowNo);
    if (cached) {
      SowCard.render(cached);
      if (OfflineSync.queue.length || navigator.onLine === false) return;
    }

    var revision = OfflineSync.mutationRevision ? OfflineSync.mutationRevision() : '';
    if (!cached) App.showLoading();
    google.script.run
      .withSuccessHandler(function(data) {
        if (sequence !== SowCard.searchSeq) return;
        App.hideLoading();
        if (data.error) {
          App.toast(data.error);
          document.getElementById('card-result').innerHTML =
            '<div class="empty-state"><div>' + data.error + '</div></div>';
          return;
        }
        // 検索の通信中に入力された変更も、古い応答で上書きしない。
        if ((OfflineSync.mutationRevision && OfflineSync.mutationRevision() !== revision) ||
            (OfflineSync.queue.length && SowCard.loadCached(sowNo))) return;
        SowCard.saveCached(sowNo, data);
        SowCard.render(data);
      })
      .withFailureHandler(function(e) {
        if (sequence !== SowCard.searchSeq) return;
        App.hideLoading();
        App.toast('エラー: ' + e.message);
      })
      .getSowCard(sowNo, App.authToken);
  },

  render: function(data) {
    SowCard.currentData = data;
    var c = document.getElementById('card-result');
    var html = '';

    // 基本情報
    html += '<div class="card">';
    html += '<div class="card-header">';
    html += '<span class="sow-no">No.' + data.info.sowNo + '</span>';
    html += '<span class="pen-no">Pen ' + data.currentPen + '</span>';
    html += '</div>';
    if (data.info.earTag) html += '<div style="font-size:13px;color:var(--text-sub)">耳刻: ' + SowCard.esc(data.info.earTag) + '</div>';
    if (data.info.birthDate) html += '<div style="font-size:13px;color:var(--text-sub)">生年月日: ' + SowCard.esc(data.info.birthDate) + '</div>';
    html += '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">';
    html += '<button class="btn-mate" onclick="Mating.open(\'' + data.info.sowNo + '\')">種付登録</button>';
    html += '<button class="btn-mate" style="background:#0d904f" onclick="Nursing.openWeaningModal(\'' + data.info.sowNo + '\')">離乳記録</button>';
    html += '<button class="btn-mate" style="background:#5f6368" onclick="SowCard.openMasterEdit()">生年月日編集</button>';
    html += '</div>';
    html += '</div>';

    // タイムライン（全イベント日付昇順）
    var tl = data.timeline || [];
    if (tl.length === 0) {
      html += '<div class="history-item" style="color:var(--text-sub)">記録なし</div>';
    } else {
      var eventColors = { '種付': '#d93025', '分娩': '#1a73e8', '離乳': '#0d904f', '繁殖管理': '#5f6368' };
      for (var i = 0; i < tl.length; i++) {
        var t = tl[i];
        var color = eventColors[t.event] || '#5f6368';
        var editable = SowCard.isEditable(t);
        var editAction = editable ? ' onclick="SowCard.openEdit(' + i + ')"' : '';
        if (t.event === '離乳') {
          editAction = ' data-weaning="' + SowCard.esc(SowCard.weaningKey(data, t)) + '"' +
            ' onclick="SowCard.openWeaningHistory(' + i + ', false, this.dataset.weaning)"';
        }
        html += '<div class="tl-item' + (editable ? ' tl-editable' : '') + '"' +
          editAction + '>';
        html += '<div class="tl-date">' + (t.date || '') + '</div>';
        html += '<span class="tl-event" style="background:' + color + '">' + t.event + '</span>';
        var detailHtml = SowCard.esc(t.detail || '');
        if (t.heatSign === true) {
          detailHtml = detailHtml.indexOf('♥') >= 0
            ? detailHtml.replace(/♥/g, Breeding.heatSignHtml(true).trim())
            : detailHtml + Breeding.heatSignHtml(true);
        }
        if (detailHtml) html += '<span class="tl-detail">' + detailHtml + '</span>';
        if (t.event === '種付' && t.semenCollectionDate && String(t.detail || '').indexOf('精液') < 0) {
          html += '<span class="tl-detail">精液' + SowCard.esc(t.semenAgeDays) + '日齢（採取 ' + SowCard.esc(t.semenCollectionDate) + '）</span>';
        }
        if (editable) html += '<span class="tl-edit-hint">修正</span>';
        if (t.event === '繁殖管理' && String(t._status || '').indexOf('廃用') < 0) {
          html += '<span class="tl-delete" onclick="event.stopPropagation();SowCard.confirmDelete(\'' + data.info.sowNo + '\',\'' + (t.date || '') + '\',\'' + (t._penNo || '') + '\',\'' + (t._bt || '') + '\',\'' + (t._status || '') + '\',' + (t.heatSign === true) + ')">&times;</span>';
        }
        if (t.event === '種付') {
          html += '<span class="tl-delete" onclick="event.stopPropagation();SowCard.confirmDeleteMating(\'' + data.info.sowNo + '\',\'' + (t.date || '') + '\')">&times;</span>';
        }
        if (t.event === '分娩') {
          html += '<span class="tl-delete" onclick="event.stopPropagation();SowCard.confirmDeleteFarrowing(\'' + data.info.sowNo + '\',\'' + (t.date || '') + '\',\'' + (t._total || '') + '\',\'' + (t._still || '') + '\')">&times;</span>';
        }
        if (t.event === '離乳') {
          html += '<span class="tl-delete" onclick="event.stopPropagation();SowCard.openWeaningHistory(' + i + ', true, this.parentNode.dataset.weaning)">&times;</span>';
        }
        html += '</div>';
      }
    }

    c.innerHTML = html;
  },

  isEditable: function(record) {
    if (!record) return false;
    if (record.event === '種付' || record.event === '分娩' || record.event === '離乳') return true;
    return record.event === '繁殖管理' &&
      record._bt !== '' && record._bt !== null && record._bt !== undefined;
  },

  weaningKey: function(data, row) {
    return JSON.stringify([String(data.info.sowNo), row.date, row._weaned, row._deaths]);
  },

  // 今回の分娩分は哺乳履歴と同じ訂正画面を使い、過去分は従来の個体カードで扱う。
  openWeaningHistory: function(index, deleting, displayedKey) {
    var data = SowCard.currentData;
    var row = data && data.timeline && data.timeline[index];
    function stale() { App.toast('離乳記録が変わっています。再読み込みして履歴を確認してください'); }
    if (!row || row.event !== '離乳' || SowCard.weaningKey(data, row) !== displayedKey) return stale();
    var sowNo = String(data.info.sowNo), item = Nursing.findItem(sowNo);
    if (!item || row.date < item.farrowDate) {
      if (deleting) return SowCard.confirmDeleteWeaning(sowNo, row.date, String(row._weaned), String(row._deaths));
      return SowCard.openEdit(index);
    }
    var current = item.weaning;
    if (!current || current.date !== row.date || Number(current.weaned) !== Number(row._weaned) ||
        Number(current.deaths) !== Number(row._deaths) || data.timeline.some(function(other, i) {
          return (other.event === '分娩' && other.date > item.farrowDate) ||
            (i !== index && other.event === '離乳' && other.date >= item.farrowDate);
        })) return stale();
    return Nursing.openRecordEdit(sowNo, '離乳', -1, deleting);
  },

  openMasterEdit: function() {
    if (!SowCard.currentData || !SowCard.currentData.info) return;
    var info = SowCard.currentData.info;
    Nursing.openSowMasterModal({ sowNo: info.sowNo, birthDate: info.birthDate || '',
      earTag: info.earTag || '', introductionParity: info.introductionParity || '', lockSowNo: true });
  },

  openEdit: function(index) {
    var data = SowCard.currentData;
    var record = data && data.timeline ? data.timeline[index] : null;
    if (!SowCard.isEditable(record)) return;
    if (record.event === '繁殖管理' && SowCard.matchingBreedingRecords(data, record) > 1) {
      App.toast('同じ条件のBT記録が複数あります。対象を確認してください'); return;
    }

    SowCard.editIndex = index;
    SowCard.editOriginal = JSON.parse(JSON.stringify(record));
    SowCard.editBaseline = JSON.parse(JSON.stringify(data));
    var label = record.event === '繁殖管理' ? 'BT値' : record.event;
    document.getElementById('history-edit-title').textContent = label + 'を修正';
    document.getElementById('history-edit-sow').textContent = '母豚No.' + data.info.sowNo;

    var html = '<div class="form-group"><label>日付</label>' +
      '<input type="date" id="history-edit-date" value="' + (record.date || '') + '"></div>';
    if (record.event === '種付' && record.semenCollectionDate) {
      html += '<p class="semen-summary">精液採取日 ' + SowCard.esc(record.semenCollectionDate) + '（日齢は種付日に合わせて計算します）</p>';
    }
    if (record.event === '分娩') {
      html += '<div class="form-row">' +
        '<div class="form-group" style="flex:1"><label>総産子数</label><input type="number" id="history-edit-total" inputmode="numeric" min="1" step="1" value="' + record._total + '"></div>' +
        '<div class="form-group" style="flex:1"><label>死産数</label><input type="number" id="history-edit-still" inputmode="numeric" min="0" step="1" value="' + record._still + '"></div>' +
        '</div>';
    } else if (record.event === '離乳') {
      html += '<div class="form-row">' +
        '<div class="form-group" style="flex:1"><label>離乳頭数</label><input type="number" id="history-edit-weaned" inputmode="numeric" min="0" step="1" value="' + record._weaned + '"></div>' +
        '<div class="form-group" style="flex:1"><label>死亡数</label><input type="number" id="history-edit-deaths" inputmode="numeric" min="0" step="1" value="' + record._deaths + '"></div>' +
        '</div>';
    } else if (record.event === '繁殖管理') {
      html += '<div class="form-group"><label>BT値</label>' +
        '<div class="bt-input-row"><input type="number" id="history-edit-bt" inputmode="decimal" step="0.1" value="' + record._bt + '">' +
        '<button type="button" id="history-edit-heat" class="bt-heat-toggle" aria-pressed="false" onclick="SowCard.toggleEditHeatSign()">発情兆候</button></div></div>';
    }
    document.getElementById('history-edit-fields').innerHTML = html;
    SowCard.editHeatSignSelected = null;
    if (record.event === '繁殖管理') SowCard.setEditHeatSign(record.heatSign === true);
    App.showModal('history-edit-modal');
  },

  matchingBreedingRecords: function(data, record) {
    return (data && data.timeline || []).filter(function(row) {
      return row.event === '繁殖管理' && row.date === record.date &&
        String(row._bt || '') === String(record._bt || '') &&
        String(row._penNo || '') === String(record._penNo || '') &&
        String(row._status || '') === String(record._status || '') &&
        (row.heatSign === true) === (record.heatSign === true);
    }).length;
  },

  setEditHeatSign: function(selected) {
    SowCard.editHeatSignSelected = selected === true;
    var button = document.getElementById('history-edit-heat');
    if (button) {
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      button.classList.toggle('selected', selected === true);
    }
  },

  toggleEditHeatSign: function() { SowCard.setEditHeatSign(!SowCard.editHeatSignSelected); },

  readInteger: function(id, label, minimum) {
    var value = (document.getElementById(id).value || '').trim();
    var number = Number(value);
    if (value === '' || !isFinite(number) || Math.floor(number) !== number || number < minimum) {
      App.toast(label + 'を確認してください');
      return null;
    }
    return number;
  },

  editSummary: function(record) {
    if (record.event === '分娩') {
      return record.date + '／総産子 ' + record._total + '／死産 ' + record._still;
    }
    if (record.event === '離乳') {
      return record.date + '／離乳 ' + record._weaned + '／死亡 ' + record._deaths;
    }
    if (record.event === '繁殖管理') return record.date + '／BT ' + record._bt + (record.heatSign === true ? ' ♥発情兆候' : '');
    return record.date;
  },

  submitEdit: async function() {
    var data = SowCard.currentData;
    var original = SowCard.editOriginal;
    if (!data || !original || SowCard.editIndex < 0) return;
    var baseline = SowCard.editBaseline || JSON.parse(JSON.stringify(data));
    data = JSON.parse(JSON.stringify(baseline));

    var sowNo = String(data.info.sowNo);
    var newDate = document.getElementById('history-edit-date').value;
    if (SemenCollection.parseIso(newDate) === null) { App.toast('日付を確認してください'); return; }

    var updated = JSON.parse(JSON.stringify(original));
    updated.date = newDate;
    var operationType = '';
    var operationArgs = [];
    var label = original.event === '繁殖管理' ? 'BT値' : original.event;

    if (original.event === '種付') {
      if (original.semenCollectionDate) {
        var collectedMs = SemenCollection.parseIso(original.semenCollectionDate);
        var matingMs = SemenCollection.parseIso(newDate);
        if (collectedMs === null || matingMs === null || matingMs < collectedMs) {
          App.toast('種付日は精液採取日以降で入力してください'); return;
        }
        updated.semenAgeDays = Math.round((matingMs - collectedMs) / 86400000);
      }
      operationType = 'updateMatingRecord';
      operationArgs = [sowNo, original.date, newDate];
    } else if (original.event === '分娩') {
      var total = SowCard.readInteger('history-edit-total', '総産子数', 1);
      if (total === null) return;
      var still = SowCard.readInteger('history-edit-still', '死産数', 0);
      if (still === null) return;
      if (still > total) { App.toast('死産数は総産子数以下で入力してください'); return; }
      updated._total = total;
      updated._still = still;
      updated.detail = '総産子:' + total + ' 死産:' + still;
      operationType = 'updateFarrowingRecord';
      operationArgs = [sowNo, original.date, original._total, original._still, newDate, total, still];
    } else if (original.event === '離乳') {
      var weaned = SowCard.readInteger('history-edit-weaned', '離乳頭数', 0);
      if (weaned === null) return;
      var deaths = SowCard.readInteger('history-edit-deaths', '死亡数', 0);
      if (deaths === null) return;
      updated._weaned = weaned;
      updated._deaths = deaths;
      updated.detail = '離乳頭数:' + weaned + ' 死亡:' + deaths;
      operationType = 'updateWeaningRecord';
      operationArgs = [sowNo, original.date, original._weaned, original._deaths, newDate, weaned, deaths];
    } else if (original.event === '繁殖管理') {
      if (SowCard.matchingBreedingRecords(data, original) > 1) { App.toast('同じ条件のBT記録が複数あります。対象を確認してください'); return; }
      var btText = (document.getElementById('history-edit-bt').value || '').trim();
      var bt = Number(btText);
      if (btText === '' || !isFinite(bt) || bt <= 0) { App.toast('BT値を確認してください'); return; }
      updated._bt = bt;
      var heatSign = typeof SowCard.editHeatSignSelected === 'boolean' ? SowCard.editHeatSignSelected : original.heatSign === true;
      if (heatSign) updated.heatSign = true;
      else delete updated.heatSign;
      var details = [];
      if (updated._penNo) details.push('Pen ' + updated._penNo);
      details.push('BT ' + bt + (updated.heatSign === true ? ' ♥' : ''));
      if (updated._status) details.push(updated._status);
      updated.detail = details.join(' / ');
      operationType = 'updateBTRecord';
      operationArgs = [sowNo, original.date, original._bt, newDate, bt, {
        oldHeatSign: original.heatSign === true, oldPenNo: String(original._penNo || ''),
        oldStatus: String(original._status || ''), heatSign: heatSign
      }];
    } else {
      return;
    }

    if (!confirm(
      'No.' + sowNo + ' の' + label + 'を修正しますか？\n' +
      '変更前: ' + SowCard.editSummary(original) + '\n' +
      '変更後: ' + SowCard.editSummary(updated)
    )) return;

    if (!await OfflineSync.enqueueDurably(operationType, operationArgs, {
      applyLocal: function() {
        data.timeline[SowCard.editIndex] = updated;
        data.timeline.sort(function(a, b) { return (a.date || '').localeCompare(b.date || ''); });
        var saved = SowCard.saveCached(sowNo, data, baseline);
        SowCard.render(saved ? SowCard.loadCached(sowNo) : data);
        Nursing.applyHistoryChangeLocal(sowNo, original.event, original, updated);
        if (original.event === '繁殖管理') {
          Breeding.removeBTLocal(sowNo, original.date, original._bt, original.heatSign === true);
          Breeding.addBTLocal(sowNo, updated._bt, newDate, updated.heatSign);
          PostMating.addBTLocal(sowNo, updated._bt, newDate, updated.heatSign);
          ReheatCheck.addBTLocal(sowNo, updated._bt, newDate, updated.heatSign);
        }
      },
      onSuccess: function() { SowCard.refreshIfVisible(sowNo); }
    })) return;
    App.hideModal('history-edit-modal');
    SowCard.editIndex = -1;
    SowCard.editOriginal = null;
    SowCard.editBaseline = null;
    SowCard.editHeatSignSelected = null;
    App.toast(label + 'を修正しました');
  },

  refreshIfVisible: function(sowNo) {
    if (OfflineSync.queue.length) return;
    var cardPage = document.getElementById('page-sowcard');
    var input = document.getElementById('card-search-input');
    if (cardPage && cardPage.classList.contains('active') && input && String(input.value) === String(sowNo)) {
      SowCard.search(sowNo, true);
    }
  },

  removeRecordLocal: function(sowNo, event, dateStr, fields) {
    var data = SowCard.loadCached(sowNo);
    if (!data) return;
    var baseline = JSON.parse(JSON.stringify(data));
    var timeline = data.timeline || [];
    for (var i = timeline.length - 1; i >= 0; i--) {
      var record = timeline[i];
      if (record.event !== event || String(record.date) !== String(dateStr)) continue;
      var matches = Object.keys(fields || {}).every(function(key) {
        var expected = fields[key];
        if (key === 'heatSign') return (record.heatSign === true) === (expected === true);
        if (event === '繁殖管理' && (key === '_penNo' || key === '_status')) return String(record[key] || '') === String(expected || '');
        return expected === '' || expected === null || expected === undefined || String(record[key]) === String(expected);
      });
      if (!matches) continue;
      timeline.splice(i, 1);
      break;
    }
    var saved = SowCard.saveCached(sowNo, data, baseline);
    if (App.currentPage === 'sowcard') SowCard.render(saved ? SowCard.loadCached(sowNo) : data);
  },

  confirmDelete: async function(sowNo, dateStr, penNo, bt, status, heatSign) {
    if (SowCard.matchingBreedingRecords(SowCard.currentData, { date: dateStr, _penNo: penNo, _bt: bt, _status: status, heatSign: heatSign }) > 1) {
      App.toast('同じ条件の繁殖記録が複数あります。対象を確認してください'); return;
    }
    var desc = [];
    if (penNo) desc.push('Pen ' + penNo);
    if (bt) desc.push('BT ' + bt);
    if (status) desc.push(status);
    if (!confirm(dateStr + '「' + desc.join(' / ') + '」を削除しますか？')) return;

    var args = [sowNo, dateStr, penNo, bt || '', status];
    var fields = { _penNo: penNo, _bt: bt, _status: status };
    if (typeof heatSign === 'boolean') {
      args.push({ oldHeatSign: heatSign, oldPenNo: String(penNo || ''), oldStatus: String(status || '') });
      fields.heatSign = heatSign;
    }
    if (!await OfflineSync.enqueueDurably('deleteBreedingRecord', args, {
      applyLocal: function() {
        SowCard.removeRecordLocal(sowNo, '繁殖管理', dateStr, fields);
        if (bt !== '' && bt !== null && bt !== undefined) Breeding.removeBTLocal(sowNo, dateStr, bt, heatSign);
      },
      onSuccess: function() { SowCard.refreshIfVisible(sowNo); }
    })) return;
    App.toast('削除を記録しました');
  },

  confirmDeleteMating: async function(sowNo, dateStr) {
    if (!confirm(dateStr + ' の種付記録を削除しますか？')) return;
    if (!await OfflineSync.enqueueDurably('deleteMatingRecord', [sowNo, dateStr], {
      applyLocal: function() { SowCard.removeRecordLocal(sowNo, '種付', dateStr, {}); },
      onSuccess: function() { SowCard.refreshIfVisible(sowNo); }
    })) return;
    App.toast('種付記録の削除を受け付けました');
  },

  confirmDeleteFarrowing: async function(sowNo, dateStr, total, still) {
    if (!confirm(dateStr + ' の分娩記録を削除しますか？')) return;
    if (!await OfflineSync.enqueueDurably('deleteFarrowingRecord', [sowNo, dateStr, total, still], {
      applyLocal: function() {
        SowCard.removeRecordLocal(sowNo, '分娩', dateStr, { _total: total, _still: still });
        Nursing.applyHistoryChangeLocal(sowNo, '分娩', { date: dateStr, _total: total, _still: still }, null);
      },
      onSuccess: function() { SowCard.refreshIfVisible(sowNo); }
    })) return;
    App.toast('分娩記録の削除を受け付けました');
  },

  confirmDeleteWeaning: async function(sowNo, dateStr, weaned, deaths) {
    if (!confirm(dateStr + ' の離乳記録を削除しますか？')) return;
    if (!await OfflineSync.enqueueDurably('deleteWeaningRecord', [sowNo, dateStr, weaned, deaths], {
      applyLocal: function() {
        SowCard.removeRecordLocal(sowNo, '離乳', dateStr, { _weaned: weaned, _deaths: deaths });
        Nursing.applyHistoryChangeLocal(sowNo, '離乳', { date: dateStr, _weaned: weaned, _deaths: deaths }, null);
      },
      onSuccess: function() { SowCard.refreshIfVisible(sowNo); }
    })) return;
    App.toast('離乳記録の削除を受け付けました');
  }
};

// === 共通: 種付登録モーダル ===
var Mating = {
  sowNo: null,

  // Persist the current cycle together with the queued mating, so offline tasks use its actual date.
  applyLocal: function(sowNo, dateStr) {
    var sow = SowLocation.findSow(sowNo);
    if (!sow) return;
    // 過去分・同日分の追加で、それ以降に登録した判定や分娩を消さない。
    if (sow.latestMatingDate >= dateStr) return;
    sow.latestMatingDate = dateStr;
    sow.mateDays = Math.max(0, Math.floor((Date.parse(App.today()) - Date.parse(dateStr)) / 86400000));
    if (sow.latestFarrowingDate >= dateStr) return;
    sow.info = '種付' + sow.mateDays + '日目';
    if (sow.emptyDate >= dateStr || sow.pregnancyDoneDate >= dateStr) {
      PenTask.refreshTargetsLocal();
      SowLocation.renderRelated();
      return;
    }
    sow.status = '通常';
    sow.matingStatus = '通常';
    sow.emptyDate = '';
    sow.pregnancyDoneDate = '';
    // 再種付した母豚を前回の種付日で鑑定しないよう、通信待ちでも一覧を更新する。
    var otherSow = function(row) { return String(row.sowNo) !== String(sowNo); };
    if (sow.mateDays < PregCheck.startDays) {
      PregCheck.list = PregCheck.list.filter(otherSow);
    } else {
      var row = PregCheck.list.find(function(item) { return !otherSow(item); });
      if (row) { row.mateDate = dateStr; row.days = sow.mateDays; }
    }
    if (sow.mateDays < 15) ReheatCheck.list = ReheatCheck.list.filter(otherSow);
    PenTask.refreshTargetsLocal();
    SowLocation.renderRelated();
  },

  open: function(sowNo) {
    Mating.sowNo = sowNo;
    document.getElementById('mating-sow-label').textContent = 'No.' + sowNo;
    App.setDateDefault('mating-date');
    SemenCollection.bind('mating-semen-chips', 'mating-date');
    SemenCollection.mount('mating-semen-chips', document.getElementById('mating-date').value, null);
    SemenMaker.open('mating-maker-chips');
    App.showModal('mating-modal');
  },

  submit: async function() {
    var sowNo = Mating.sowNo;
    var dateStr = document.getElementById('mating-date').value;
    if (!sowNo) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) { App.toast('種付日を確認してください'); return; }
    var maker = SemenMaker.read('mating-maker-chips');
    var collection = SemenCollection.forMating('mating-semen-chips', dateStr);
    if (!collection) return;
    var meta = SemenMaker.withMaker(collection, maker);

    if (!await OfflineSync.enqueueDurably('recordMating', [sowNo, dateStr], {
      applyLocal: function() { Mating.applyLocal(sowNo, dateStr); },
      onSuccess: function() { SowCard.refreshIfVisible(sowNo); }
    }, meta)) return;
    App.hideModal('mating-modal');
    App.toast('種付を記録しました' + SemenCollection.toastSuffix(meta) + SemenMaker.toastSuffix(maker));
  }
};
