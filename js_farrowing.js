// 分娩舎移動ページ

var Farrowing = {
  list: [],
  selectedSow: null,
  recordSowNo: null,
  lotReport: null,
  lotPanelOpen: false,
  selectedLotKey: '',
  lotNeedsRefresh: false,
  lotLoading: false,

  render: function() {
    if (Farrowing.lotPanelOpen && (!Farrowing.lotReport || Farrowing.lotNeedsRefresh)) Farrowing.ensureLotReportLoaded();
    var container = document.getElementById('farrowing-list');
    if (Farrowing.list.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div class="icon">&#10003;</div>' +
          '<div>対象の母豚はいません</div>' +
        '</div>';
      return;
    }

    var html = '<table class="farrow-table">';
    html += '<thead><tr>';
    html += '<th>母豚No</th><th>ペン</th><th>種付日</th><th>経過</th><th>分娩予定</th><th></th>';
    html += '</tr></thead><tbody>';

    for (var i = 0; i < Farrowing.list.length; i++) {
      var s = Farrowing.list[i];
      var statusBadge = '';
      if (s.status) {
        var cls = App.getStatusBadgeClass(s.status);
        statusBadge = ' <span class="status-badge ' + cls + '" style="font-size:10px;padding:1px 4px">' + s.status + '</span>';
      }
      var daysLeft = 114 - s.daysSinceMate;
      var urgency = daysLeft <= 7 ? ' class="urgent"' : daysLeft <= 14 ? ' class="soon"' : '';

      // 精液メーカー: 左帯の色＋名前バッジ（色だけに頼らない）。未設定は従来どおり何も出さない。
      var makerBadge = Farrowing.makerHtml(s);
      var stripe = Farrowing.makerStripe(s);
      html += '<tr' + urgency + (stripe ? ' data-maker="1"' : '') + '>';
      html += '<td' + (stripe ? ' class="maker-cell" style="box-shadow:inset 6px 0 0 ' + stripe + '"' : '') + '>' +
        s.sowNo + statusBadge + (makerBadge ? '<div class="maker-line">' + makerBadge + '</div>' : '') + '</td>';
      html += '<td>' + s.penNo + '</td>';
      html += '<td>' + (s.matingDate || '').slice(5) + '</td>';
      html += '<td>' + s.daysSinceMate + '日</td>';
      html += '<td>' + (s.dueDate || '').slice(5) + '</td>';
      html += '<td><button class="btn-move-sm" style="background:var(--success)" onclick="Farrowing.openRecordModal(\'' + s.sowNo + '\')">分娩</button> <button class="btn-move-sm" onclick="Farrowing.openMoveModal(\'' + s.sowNo + '\')">移動</button></td>';
      html += '</tr>';
    }
    html += '</tbody></table>';
    container.innerHTML = html;
  },

  makerHtml: function(s) {
    return typeof SemenMaker !== 'undefined' ? SemenMaker.badgeHtml(s) : '';
  },

  makerStripe: function(s) {
    return typeof SemenMaker !== 'undefined' ? SemenMaker.stripeHex(s) : '';
  },

  findItem: function(sowNo) {
    for (var i = 0; i < Farrowing.list.length; i++) {
      if (String(Farrowing.list[i].sowNo) === String(sowNo)) return Farrowing.list[i];
    }
    return null;
  },

  toggleLotPanel: function() {
    Farrowing.lotPanelOpen = !Farrowing.lotPanelOpen;
    document.getElementById('lot-panel').style.display = Farrowing.lotPanelOpen ? 'block' : 'none';
    document.getElementById('lot-toggle-label').textContent = Farrowing.lotPanelOpen ? '－ 種付月別一覧' : '＋ 種付月別一覧';
    if (Farrowing.lotPanelOpen) Farrowing.ensureLotReportLoaded();
  },

  ensureLotReportLoaded: function() {
    var alreadyLoaded = !!Farrowing.lotReport;
    if (!Farrowing.lotReport) {
      try { Farrowing.lotReport = JSON.parse(localStorage.getItem('hanshoku-kanri-okayama-v1:mating-lot-report') || 'null'); } catch (e) {}
    }
    if (Farrowing.lotReport) {
      Farrowing.prepareLotPanel();
    }
    if (alreadyLoaded && !Farrowing.lotNeedsRefresh) return;
    if (navigator.onLine === false || OfflineSync.hasUnresolved()) {
      Farrowing.lotNeedsRefresh = true;
      if (!Farrowing.lotReport) App.toast('種付月別一覧は通信・未送信記録の同期後に取得できます');
      return;
    }
    if (Farrowing.lotLoading) return;
    Farrowing.lotLoading = true;
    var revision = OfflineSync.mutationRevision();
    if (!Farrowing.lotReport) App.showLoading();
    google.script.run
      .withSuccessHandler(function(data) {
        App.hideLoading();
        Farrowing.lotLoading = false;
        if (revision !== OfflineSync.mutationRevision() || OfflineSync.hasUnresolved()) { Farrowing.lotNeedsRefresh = true; return; }
        Farrowing.lotNeedsRefresh = false;
        Farrowing.lotReport = data;
        try { localStorage.setItem('hanshoku-kanri-okayama-v1:mating-lot-report', JSON.stringify(data)); } catch (e) {}
        Farrowing.prepareLotPanel();
      })
      .withFailureHandler(function(e) {
        App.hideLoading();
        Farrowing.lotLoading = false;
        Farrowing.lotNeedsRefresh = true;
        App.toast('ロット一覧: ' + (e.message || '取得できませんでした'));
      })
      .getMatingLotReport(App.authToken);
  },

  prepareLotPanel: function() {
    if (!Farrowing.lotReport || !Farrowing.lotReport.lots) {
      document.getElementById('lot-summary').innerHTML = '<div class="history-note">ロットデータがありません。更新してください。</div>';
      document.getElementById('lot-detail').innerHTML = '';
      return;
    }
    var select = document.getElementById('lot-select');
    if (!select) return;
    var previous = select.value;
    select.innerHTML = '';
    if (select.options.length === 0) {
      for (var i = 0; i < Farrowing.lotReport.lots.length; i++) {
        var lot = Farrowing.lotReport.lots[i];
        var opt = document.createElement('option');
        opt.value = String(lot.month || lot.lotNo);
        var uniq = lot.uniqueSows != null ? lot.uniqueSows : lot.count;
        opt.textContent = (lot.label || lot.month) + '（' + uniq + '頭）';
        select.appendChild(opt);
      }
    }
    if (Array.prototype.some.call(select.options, function(opt) { return opt.value === previous; })) select.value = previous;
    Farrowing.selectedLotKey = select.value;
    Farrowing.renderLotDetail();
  },

  renderLotDetail: function() {
    var select = document.getElementById('lot-select');
    if (!select || !Farrowing.lotReport) return;
    Farrowing.selectedLotKey = select.value;
    var lot = null;
    for (var i = 0; i < Farrowing.lotReport.lots.length; i++) {
      var key = String(Farrowing.lotReport.lots[i].month || Farrowing.lotReport.lots[i].lotNo);
      if (key === String(Farrowing.selectedLotKey)) {
        lot = Farrowing.lotReport.lots[i];
        break;
      }
    }
    if (!lot) return;

    var summaryEl = document.getElementById('lot-summary');
    var s = lot.summary || {};
    var buckets = s.histBornBuckets || {};
    var range = (lot.from || '—') + ' 〜 ' + (lot.to || '—');
    summaryEl.innerHTML =
      '<div class="lot-summary-grid">' +
        '<div><strong>種付月</strong><br>' + (lot.label || lot.month || '—') + '</div>' +
        '<div><strong>頭数</strong><br>' + (lot.uniqueSows || s.uniqueSows || lot.count) + '頭' +
          (lot.departedCount ? '（離脱' + lot.departedCount + '）' : '') + '</div>' +
        '<div><strong>範囲</strong><br>' + (lot.scopeLabel || '—') + '</div>' +
        '<div><strong>過去平均産子</strong><br>' + (s.avgHistTotalBorn != null ? s.avgHistTotalBorn : '—') + '</div>' +
        '<div><strong>今回分娩済</strong><br>' + (s.farrowed || 0) + ' / 平均' + (s.avgTotalBorn || 0) + '</div>' +
        '<div><strong>産子分布</strong><br>&lt;10:' + (buckets.low || 0) +
          ' / 10-12:' + (buckets.mid || 0) + ' / 12+:' + (buckets.high || 0) +
          ' / 初:' + (buckets.unknown || 0) + '</div>' +
        '<div><strong>死産計</strong><br>' + (s.stillSum || 0) + ' (白' + (s.stillWhiteSum || 0) + '/黒' + (s.stillBlackSum || 0) + ')</div>' +
      '</div>' +
      '<div class="history-note">' + (Farrowing.lotReport.target || '') + '</div>';

    var html = '<table class="farrow-table lot-table"><thead><tr>' +
      '<th>No</th><th>Pen</th><th>種付</th><th>日</th><th>産次</th><th>平均</th><th>前回</th><th>今回</th><th>死産</th><th>保</th>' +
      '</tr></thead><tbody>';
    for (var r = 0; r < lot.rows.length; r++) {
      var row = lot.rows[r];
      var f = row.farrowing;
      var born = f ? f.totalBorn : '—';
      var stillDetail = f ? ((f.stillWhite || 0) + '/' + (f.stillBlack || 0)) : '—';
      if (f && !(f.stillWhite || f.stillBlack) && f.stillTotal) stillDetail = String(f.stillTotal);
      var avgHist = row.avgHistTotalBorn != null ? row.avgHistTotalBorn : '—';
      var lastBorn = row.lastTotalBorn != null ? row.lastTotalBorn : '—';
      var days = row.daysSinceMating !== '' && row.daysSinceMating != null ? row.daysSinceMating : '—';
      html += '<tr onclick="App.navigateTo(\'sowcard\', { sowNo: ' + SowCard.esc(JSON.stringify(String(row.sowNo))) + ' })">';
      html += '<td>' + row.sowNo + '</td>';
      html += '<td>' + (row.penNo || '—') + '</td>';
      var mateLabel = (row.latestMatingDate || '').slice(5);
      if (row.servicesInMonth > 1) mateLabel += ' 再';
      else if (row.followups > 0) mateLabel += ' +' + row.followups;
      html += '<td>' + mateLabel + '</td>';
      html += '<td>' + days + '</td>';
      html += '<td>' + (row.parity != null ? row.parity : '—') + '</td>';
      html += '<td>' + avgHist + '</td>';
      html += '<td>' + lastBorn + '</td>';
      html += '<td>' + born + '</td>';
      html += '<td>' + stillDetail + '</td>';
      html += '<td>' + (row.nurseryDeaths || 0) + '</td>';
      html += '</tr>';
    }
    html += '</tbody></table>';
    document.getElementById('lot-detail').innerHTML = html;
  },

  openMoveModal: function(sowNo) {
    Farrowing.selectedSow = sowNo;
    document.getElementById('farrow-move-sow-label').textContent = 'No.' + sowNo;
    document.getElementById('farrow-move-pen').value = '';
    App.setDateDefault('farrow-move-date');
    App.showModal('farrow-move-modal');
  },

  openRecordModal: function(sowNo) {
    Farrowing.recordSowNo = sowNo;
    document.getElementById('farrow-record-sow-label').textContent = 'No.' + sowNo;
    var makerEl = document.getElementById('farrow-record-maker');
    if (makerEl) {
      var makerBadge = Farrowing.makerHtml(Farrowing.findItem(sowNo));
      makerEl.innerHTML = makerBadge ? '<span class="maker-info-label">精液メーカー</span>' + makerBadge : '';
      makerEl.hidden = !makerBadge;
    }
    document.getElementById('farrow-record-total').value = '';
    document.getElementById('farrow-record-still-white').value = '';
    document.getElementById('farrow-record-still-black').value = '';
    document.getElementById('farrow-record-size').value = '';
    document.getElementById('farrow-record-variation').value = '';
    document.getElementById('farrow-record-memo').value = '';
    App.setDateDefault('farrow-record-date');
    App.showModal('farrow-record-modal');
  },

  confirmRecord: async function() {
    var sowNo = Farrowing.recordSowNo;
    var dateStr = document.getElementById('farrow-record-date').value;
    var total = Number(document.getElementById('farrow-record-total').value);
    var white = Number(document.getElementById('farrow-record-still-white').value || 0);
    var black = Number(document.getElementById('farrow-record-still-black').value || 0);
    var size = document.getElementById('farrow-record-size').value;
    var variation = document.getElementById('farrow-record-variation').value;
    var memo = document.getElementById('farrow-record-memo').value.trim();
    if (!sowNo || !dateStr) { App.toast('母豚Noと分娩日を確認してください'); return; }
    if (!Number.isInteger(total) || total <= 0) { App.toast('総産子数を入力してください'); return; }
    if (!Number.isInteger(white) || !Number.isInteger(black) || white < 0 || black < 0 || white + black > total) { App.toast('死産数を確認してください'); return; }
    if (!confirm('No.' + sowNo + ' の分娩を登録しますか？\n分娩日: ' + dateStr + '\n総産子数: ' + total + '\n死産数: 白 ' + white + '・黒 ' + black)) return;
    if (!await OfflineSync.enqueueDurably('recordFarrowing', [sowNo, dateStr, total, white, black, size, variation, memo], {
      applyLocal: function() { Nursing.addLocalFarrowing(sowNo, dateStr, total, white + black); }
    })) return;
    App.hideModal('farrow-record-modal');
    App.toast('分娩を記録しました');
  },

  accidentFormOpen: false,
  accidentList: [],

  toggleAccidentForm: function() {
    Farrowing.accidentFormOpen = !Farrowing.accidentFormOpen;
    document.getElementById('accident-form').style.display = Farrowing.accidentFormOpen ? 'block' : 'none';
    document.getElementById('accident-toggle-label').textContent = Farrowing.accidentFormOpen ? '－ ほ育事故を記録' : '＋ ほ育事故を記録';
    if (Farrowing.accidentFormOpen) App.setDateDefault('accident-date');
  },

  submitAccident: async function() {
    var sowNo = document.getElementById('accident-sow').value.trim();
    var dateStr = document.getElementById('accident-date').value;
    var count = Number(document.getElementById('accident-count').value);
    var cause = document.getElementById('accident-cause').value || 'その他';
    var memo = document.getElementById('accident-memo').value.trim();
    if (!sowNo || !dateStr) { App.toast('母豚Noと日付を入力してください'); return; }
    if (!Number.isInteger(count) || count <= 0) { App.toast('頭数を入力してください'); return; }
    if (!await OfflineSync.enqueueDurably('recordNursingAccident', [sowNo, dateStr, count, cause, '', memo], { applyLocal: function() {
      Farrowing.accidentList.unshift({ sowNo: sowNo, date: dateStr, count: count, cause: cause, weightKg: '', memo: memo });
      Nursing.applyDeathLocal(sowNo, dateStr, count, cause, memo);
      Farrowing.renderAccidents();
    } })) return;
    ['accident-sow','accident-count','accident-cause','accident-memo'].forEach(function(id) { document.getElementById(id).value = ''; });
    App.toast('ほ育事故を記録しました');
  },

  renderAccidents: function() {
    var container = document.getElementById('accident-list');
    if (Farrowing.accidentList.length === 0) { container.innerHTML = ''; return; }

    var html = '<div class="section-title" style="margin-top:12px">ほ育事故履歴</div>';
    html += '<table class="farrow-table"><thead><tr><th>日付</th><th>母豚No</th><th>頭数</th><th>原因</th><th>履歴</th></tr></thead><tbody>';
    for (var i = 0; i < Farrowing.accidentList.length; i++) {
      var a = Farrowing.accidentList[i];
      var item = Nursing.findItem(a.sowNo);
      var index = item && a.date >= item.farrowDate ? Nursing.deathIndex(item, Nursing.deathValues(a)) : -1;
      var edit = index >= 0 && item.events[index].deathSource !== 'nursing'
        ? '<button type="button" class="accident-edit" onclick="Farrowing.editAccident(' + i + ')">修正・削除</button>' : '—';
      html += '<tr><td>' + SowCard.esc((a.date || '').slice(5)) + '</td><td>' + SowCard.esc(a.sowNo) + '</td><td>' + a.count + '</td>' +
        '<td>' + SowCard.esc(a.cause || '—') + '</td><td>' + edit + '</td></tr>';
    }
    html += '</tbody></table>';
    container.innerHTML = html;
  },

  editAccident: function(i) {
    var a = Farrowing.accidentList[i], item = a && Nursing.findItem(a.sowNo);
    var index = item ? Nursing.deathIndex(item, Nursing.deathValues(a)) : -1;
    if (index < 0 || item.events[index].deathSource === 'nursing') return App.toast('死亡記録を再確認してください');
    Nursing.openRecordEdit(a.sowNo, '死亡', index);
  },

  confirmMove: async function() {
    var sowNo = Farrowing.selectedSow;
    var penNo = document.getElementById('farrow-move-pen').value.trim();
    var dateStr = document.getElementById('farrow-move-date').value;
    if (!penNo) { App.toast('移動先ペンNoを入力してください'); return; }
    if (!dateStr) { App.toast('移動日を入力してください'); return; }

    if (!await OfflineSync.enqueueDurably('recordMovement', [sowNo, penNo, dateStr], {
      applyLocal: function() { SowLocation.applyMovementLocal(sowNo, penNo, dateStr, '分娩舎'); }
    })) return;
    App.hideModal('farrow-move-modal');
    App.toast('分娩舎移動を記録しました');
  }
};
