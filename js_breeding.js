// 繁殖管理画面（移動記録統合）

var Breeding = {
  list: [],
  selectedSow: null,
  pendingAction: null,
  moveFormOpen: false,
  heatSignSelected: false,
  btSaving: false,

  /** 繁殖・種後・再発の3リストをペン番号昇順の1本に統合する
      （ブリードテスタ計測をストール順に一筆書きで回れるようにするため） */
  buildMergedList: function() {
    var merged = [];
    var i;
    for (i = 0; i < Breeding.list.length; i++) merged.push({ kind: 'breeding', s: Breeding.list[i] });
    for (i = 0; i < PostMating.list.length; i++) merged.push({ kind: 'postmating', s: PostMating.list[i] });
    for (i = 0; i < ReheatCheck.list.length; i++) merged.push({ kind: 'reheat', s: ReheatCheck.list[i] });
    merged.sort(function(a, b) {
      var penA = parseInt(a.s.penNo, 10) || 99999;
      var penB = parseInt(b.s.penNo, 10) || 99999;
      if (penA !== penB) return penA - penB;
      return (parseInt(a.s.sowNo, 10) || 0) - (parseInt(b.s.sowNo, 10) || 0);
    });
    return merged;
  },

  /** カードの種別（色分けクラスとラベル）。ステータス判定ロジック自体は従来のまま */
  typeInfo: function(item) {
    if (item.kind === 'postmating') return { cls: 'type-postmating', label: '種後' };
    if (item.kind === 'reheat') return { cls: 'type-reheat', label: '再発チェック' };
    var reason = String(item.s.reason || '');
    if (reason.indexOf('流産') >= 0) return { cls: 'type-empty', label: '流産' };
    if (reason.indexOf('空胎') >= 0) return { cls: 'type-empty', label: '空胎' };
    if (reason.indexOf('離乳') >= 0) return { cls: 'type-weaned', label: '離乳' };
    return { cls: 'type-rearing', label: '育成' };
  },

  /** 測定終了に関係なく、現役母豚の現在の繁殖状態を判定する。 */
  attentionReason: function(s, timeline) {
  var status = String(s.status || s.matingStatus || '');
  if (/廃用|死亡|淘汰/.test(status)) return '';
  var date = function(v) { var m = String(v || '').match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/); return m ? m[1] + '-' + ('0'+m[2]).slice(-2) + '-' + ('0'+m[3]).slice(-2) : ''; };
  var failureType = function(v) {
    v = String(v || '');
    if (/流産/.test(v)) return '流産後未種付け';
    if (/空胎|不受胎|妊娠陰性/.test(v)) return '空胎・不受胎';
    if (/^再発(?:情)?(?:確認済み?|あり)?$/.test(v)) return '再発情後未種付け';
    return '';
  };
  var mate = date(s.latestMatingDate), farrow = date(s.latestFarrowingDate), move = date(s.latestMoveDate), preg = date(s.pregnancyDoneDate);
  var failure = date(s.emptyDate), type = failureType(status), wean = '';
  if (failure && !type) type = '空胎・不受胎';
  (timeline || []).forEach(function(e) {
    var d = date(e.date), label = e.event === '繁殖管理' ? failureType(e._status) : '';
    if (e.event === '離乳' && d > wean) wean = d;
    if (label && d && d >= failure) { failure = d; type = label; }
    if (e.event === '種付') {
      String(e.detail || '').split(' / ').forEach(function(part) {
        var match = part.match(/^(再発情|流産):\s*(.*)$/);
        if (!match) return;
        var fd = date(match[2]);
        if (fd && fd >= failure) { failure = fd; type = failureType(match[1]); }
      });
    }
  });
  if (failure && failure > farrow && failure >= mate && !(preg && preg > failure)) {
    return mate && mate === failure ? '要確認（同日種付・判定）' : type || '空胎・不受胎';
  }
  if (!failure && type && (status !== '妊娠鑑定済') && (!farrow || (mate && mate >= farrow))) return type;
  if (!mate && !farrow) return '育成・未種付け';
  // 生後/離乳記録がない経産豚でも、分娩後に繁殖舎へ移動済みなら拾う。
  if (farrow && (!mate || farrow > mate)) {
    if (wean && wean >= farrow && wean > mate) return '離乳後未種付け';
    var breedingArea = /^(ストール|交配舎|種付舎|繁殖舎)$/.test(String(s.area || '').trim());
    if (breedingArea && move && move >= farrow) return '離乳後未種付け（移動）';
  }
  return '';
},

  renderAttentionPanel: function() {
    var page = document.getElementById('page-breeding');
    if (!page) return;
    var panel = document.getElementById('attention-sows-panel');
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'attention-sows-panel';
      panel.className = 'card';
      panel.style.borderLeft = '4px solid #c62828';
      page.insertBefore(panel, page.firstChild);
    }
    // All active locations, not the time-limited BT measurement lists.
    var groups = Object.create(null), seen = Object.create(null);
    var active = (typeof SowLocation !== 'undefined' && SowLocation.list) || [];
    active.forEach(function(s) {
      var id = String(s.sowNo || '');
      if (!id || seen[id]) return;
      seen[id] = true;
      var card = typeof SowCard !== 'undefined' && SowCard.loadCached ? SowCard.loadCached(id) : null;
      var reason = Breeding.attentionReason(s, card && card.timeline || []);
      if (!reason) return;
      (groups[reason] || (groups[reason] = [])).push(id);
    });
    var order = ['空胎・不受胎', '再発情後未種付け', '流産後未種付け', '育成・未種付け', '離乳後未種付け', '離乳後未種付け（移動）', '要確認（同日種付・判定）'];
    var count = 0, unsure = 0;
    order.forEach(function(reason) {
      var n = (groups[reason] || []).length;
      if (reason.indexOf('要確認') === 0) unsure += n; else count += n;
    });
    panel.textContent = '';
    var title = document.createElement('strong');
    title.style.cssText = 'display:block;font-size:16px;color:#b71c1c;margin-bottom:6px';
    title.textContent = '要注意母豚（' + count + '頭' + (unsure ? '・要確認 ' + unsure + '頭' : '') + '）';
    panel.appendChild(title);
    if (!App.dataLoaded) {
      var loading = document.createElement('div');
      loading.textContent = 'データ読み込み中';
      panel.appendChild(loading);
      return;
    }
    if (!count && !unsure) {
      var empty = document.createElement('div');
      empty.textContent = '対象母豚なし';
      panel.appendChild(empty);
      return;
    }
    order.forEach(function(reason) {
      var ids = groups[reason];
      if (!ids || !ids.length) return;
      ids.sort(function(a, b) { return (Number(a) - Number(b)) || a.localeCompare(b); });
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:baseline;flex-wrap:wrap;column-gap:7px;row-gap:3px;margin:5px 0;font-size:14px;line-height:1.4';
      var label = document.createElement('span');
      label.className = 'type-chip ' + (reason.indexOf('育成') === 0 ? 'type-rearing' : reason.indexOf('離乳') === 0 ? 'type-weaned' : 'type-empty');
      label.textContent = reason + ' ' + ids.length;
      var numbers = document.createElement('span');
      numbers.textContent = ids.join('・');
      row.appendChild(label); row.appendChild(numbers); panel.appendChild(row);
    });
  },

  /** キャッシュ済みデータで描画（サーバー呼出し不要） */
  render: function() {
    App.setDateDefault('move-date');
    Breeding.renderAttentionPanel();
    MatingPlan.renderPanel();

    var container = document.getElementById('breeding-list');
    var merged = Breeding.buildMergedList();
    if (merged.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div class="icon">&#10003;</div>' +
          '<div>チェック対象はありません</div>' +
        '</div>';
      return;
    }

    // 種別サマリー（凡例を兼ねる）
    var counts = {};
    var order = ['離乳', '育成', '空胎', '流産', '種後', '再発チェック'];
    var clsMap = { '離乳': 'type-weaned', '育成': 'type-rearing', '空胎': 'type-empty', '流産': 'type-empty', '種後': 'type-postmating', '再発チェック': 'type-reheat' };
    for (var m = 0; m < merged.length; m++) {
      var label = Breeding.typeInfo(merged[m]).label;
      counts[label] = (counts[label] || 0) + 1;
    }
    var html = '<div class="type-summary">';
    for (var o = 0; o < order.length; o++) {
      if (counts[order[o]]) {
        html += '<span class="type-chip ' + clsMap[order[o]] + '">' + order[o] + ' ' + counts[order[o]] + '</span>';
      }
    }
    html += '</div>';
    var today = App.today();

    for (var i = 0; i < merged.length; i++) {
      var item = merged[i];
      var s = item.s;
      var t = Breeding.typeInfo(item);
      var cardId = item.kind === 'postmating' ? 'postmating-' + s.sowNo
                 : item.kind === 'reheat' ? 'reheat-' + s.sowNo
                 : 'card-' + s.sowNo;

      var planned = MatingPlan.isChecked(s.sowNo);
      html += '<div class="card ' + t.cls + (planned ? ' plan-checked' : '') + '" id="' + cardId + '">';
      html += '<div class="card-header">';
      html += '<span class="sow-no"><span><small>No.</small>' + s.sowNo + '</span> <span class="type-chip ' + t.cls + '">' + t.label + '</span></span>';
      html += '<span class="pen-no"><small>Pen</small> ' + s.penNo + '</span>';
      html += '</div>';

      if (item.kind === 'postmating') {
        html += '<div class="reason-label">種付' + s.days + '日目（' + s.mateDate + '）</div>';
      } else if (item.kind === 'reheat') {
        html += '<div class="reason-label">' + (s.detailPrefix || '種付後') + s.days + '日目（' + (s.eventDate || s.mateDate) + '）</div>';
      } else {
        html += '<div class="reason-label">' + s.reason + '</div>';
      }

      if (s.status) {
        html += '<span class="status-badge ' + App.getStatusBadgeClass(s.status) + '">' + s.status + '</span>';
      }

      html += Breeding.renderHistory(s);

      if (s.btHistory && s.btHistory.length > 0) {
        html += '<div class="bt-history">';
        for (var j = 0; j < s.btHistory.length; j++) {
          var b = s.btHistory[j];
          // 今日入力したBT値だけ枠の色を変え、どこまで入力したか一目で分かるようにする
          var todayCls = String(b.date || '') === today ? ' bt-today' : '';
          html += '<span class="bt-chip bt-deletable' + todayCls + '" onclick="event.stopPropagation();Breeding.confirmDeleteBT(\'' + s.sowNo + '\',\'' + b.date + '\',' + b.bt + ',' + (b.heatSign === true) + ')">' +
            '<span class="bt-day">' + (b.date || '').slice(5) + '</span> ' +
            '<span class="bt-reading">' + b.bt + Breeding.heatSignHtml(b.heatSign) + '</span></span>';
        }
        html += '</div>';
      }

      html += '<div class="action-buttons">';
      html += '<button class="btn-bt" onclick="Breeding.openBTModal(\'' + s.sowNo + '\')">BT値</button>';
      html += '<button class="btn-plan' + (planned ? ' on' : '') + '" onclick="MatingPlan.toggle(\'' + s.sowNo + '\',\'' + s.penNo + '\',\'' + t.label + '\')">' +
        (planned ? '&#10003; 種付予定' : '種付チェック') + '</button>';
      if (item.kind === 'postmating') {
        html += '<button class="btn-mate" onclick="Breeding.openMatingModal(\'' + s.sowNo + '\')">追い種付</button>';
        html += '<button class="btn-done" onclick="PostMating.confirmDone(\'' + s.sowNo + '\')">測定終了</button>';
      } else if (item.kind === 'reheat') {
        html += '<button class="btn-mate" onclick="Breeding.openMatingModal(\'' + s.sowNo + '\')">再種付</button>';
        html += '<button class="btn-pregnant" onclick="Breeding.openStatusModal(\'' + s.sowNo + '\', \'妊娠鑑定済\')">妊娠鑑定</button>';
        html += '<button class="btn-done" onclick="ReheatCheck.confirmDone(\'' + s.sowNo + '\')">再発情確認終了</button>';
      } else {
        html += '<button class="btn-mate" onclick="Breeding.openMatingModal(\'' + s.sowNo + '\')">種付</button>';
        html += '<button class="btn-done" onclick="Breeding.openStatusModal(\'' + s.sowNo + '\', \'測定終了\')">測定終了</button>';
      }
      html += '</div>';
      html += '</div>';
    }
    container.innerHTML = html;
  },

  /** 同期済みの履歴と未送信の変更を分けて表示する。 */
  renderHistory: function(s) {
    function esc(value) {
      return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function(c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }
    var pending = typeof OfflineSync !== 'undefined' && (OfflineSync.queue || []).some(function(op) {
      return String((op.args || [])[0]) === String(s.sowNo) &&
        /^(recordMating|recordStatusChange|recordFarrowing|recordWeaning|deleteMatingRecord|deleteBreedingRecord|deleteFarrowingRecord|deleteWeaningRecord|updateMatingRecord|updateFarrowingRecord|updateWeaningRecord)$/.test(op.type);
    });
    var h = s.reproductiveHistory;
    var html = '<div class="reproductive-history">';
    if (pending) html += '<div class="history-pending">未同期の変更あり・履歴は同期後に更新</div>';
    if (!h) return html + '<div class="history-note">繁殖履歴はオンライン更新後に表示</div></div>';
    html += '<div class="history-counts"><strong>' + esc(h.origin) + '・種付 ' + esc(h.attempts) + '回' +
      (h.attempts ? '目' : '') + '（目安）</strong>';
    if (h.returns) html += '<span class="history-failure">再発歴 ' + esc(h.returns) + '回</span>';
    if (h.empties) html += '<span class="history-failure">空胎歴 ' + esc(h.empties) + '回</span>';
    html += '</div>';
    var events = h.events || [];
    var path = [h.origin];
    events.forEach(function(e) { if (e.type !== 'mating' || e.label.indexOf('追い') !== 0) path.push(e.label + (e.note ? '（日付不明）' : '')); });
    html += '<div class="history-path">' + path.map(esc).join(' → ') + '</div>';
    if (events.length) {
      html += '<details class="history-details"><summary>日付・追い種付を確認</summary><ol>';
      if (h.originDate) html += '<li><time>' + esc(h.originDate) + '</time> ' + esc(h.origin) + '</li>';
      events.forEach(function(e) {
        html += '<li><time>' + esc(e.date || '日付不明') + '</time> ' + esc(e.label) + (e.note ? '（' + esc(e.note) + '）' : '') + '</li>';
      });
      html += '</ol><div class="history-note">直近の分娩・離乳以降の記録。種付初日から3日以内は追い種付として集計。再種付の理由は記録がある場合に表示。</div>';
      if (h.sameDayUncertain) html += '<div class="history-note">同日の種付と判定は前後関係を確認してください。</div>';
      html += '</details>';
    }
    return html + '</div>';
  },

  getBadgeClass: function(status) {
    return App.getStatusBadgeClass(status);
  },

  /** カードをローカルで除去（サーバー再取得不要）
      統合リストでは再発・種後のリストにも同じ豚がいる可能性があるため全部から外す */
  removeCard: function(sowNo) {
    sowNo = String(sowNo);
    Breeding.list = Breeding.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    ReheatCheck.list = ReheatCheck.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    PostMating.list = PostMating.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    Breeding.render();
  },

  /** BT値をローカルのカードに追加表示 */
  addBTLocal: function(sowNo, bt, dateStr, heatSign) {
    sowNo = String(sowNo);
    for (var i = 0; i < Breeding.list.length; i++) {
      if (String(Breeding.list[i].sowNo) === sowNo) {
        if (!Breeding.list[i].btHistory) Breeding.list[i].btHistory = [];
        var entry = { date: dateStr, bt: bt };
        if (heatSign === true) entry.heatSign = true;
        Breeding.list[i].btHistory.unshift(entry);
        if (Breeding.list[i].btHistory.length > 7) Breeding.list[i].btHistory.pop();
        break;
      }
    }
    Breeding.render();
  },

  // --- 移動記録フォーム ---
  toggleMoveForm: function() {
    Breeding.moveFormOpen = !Breeding.moveFormOpen;
    document.getElementById('move-form').style.display = Breeding.moveFormOpen ? 'block' : 'none';
    document.getElementById('move-toggle-label').textContent =
      Breeding.moveFormOpen ? '－ 閉じる' : '＋ 移動記録を追加';
    if (Breeding.moveFormOpen) App.setDateDefault('move-date');
  },

  submitMove: async function() {
    var sowNo = document.getElementById('move-sow').value.trim();
    var penNo = document.getElementById('move-pen').value.trim();
    var dateStr = document.getElementById('move-date').value;

    if (!sowNo) { App.toast('母豚番号を入力してください'); return; }
    if (!penNo) { App.toast('ペンNoを入力してください'); return; }
    if (!dateStr) { App.toast('移動日を入力してください'); return; }

    if (!await OfflineSync.enqueueDurably('recordMovement', [sowNo, penNo, dateStr], {
      applyLocal: function() { SowLocation.applyMovementLocal(sowNo, penNo, dateStr); }
    })) return;
    document.getElementById('move-sow').value = '';
    document.getElementById('move-pen').value = '';
    App.toast('移動を記録しました');
  },

  // --- BT値入力 ---
  heatSignHtml: function(selected) {
    return selected === true ? ' <span class="bt-heat-mark" role="img" aria-label="発情兆候あり" title="発情兆候あり">♥</span>' : '';
  },

  setHeatSign: function(selected) {
    Breeding.heatSignSelected = selected === true;
    var button = document.getElementById('bt-heat-sign');
    if (button) {
      button.setAttribute('aria-pressed', Breeding.heatSignSelected ? 'true' : 'false');
      button.classList.toggle('selected', Breeding.heatSignSelected);
    }
  },

  toggleHeatSign: function() {
    Breeding.setHeatSign(!Breeding.heatSignSelected);
  },

  openBTModal: function(sowNo) {
    if (Breeding.btSaving) return;
    Breeding.selectedSow = sowNo;
    document.getElementById('bt-sow-label').textContent = 'No.' + sowNo;
    document.getElementById('bt-value').value = '';
    Breeding.setHeatSign(false);
    App.setDateDefault('bt-date');
    App.showModal('bt-modal');
  },

  closeBTModal: function() {
    if (Breeding.btSaving) return;
    Breeding.selectedSow = null;
    App.hideModal('bt-modal');
  },

  // 端末によって送信キーは Enter、改行入力、またはフォーム送信となる。
  handleBTEnter: function(event) {
    if (event.defaultPrevented) return;
    if (event.type === 'keydown') {
      if (event.key !== 'Enter' && event.keyCode !== 13) return;
      // Android の 229 は変換中以外にも届くため、改行入力・フォーム送信を妨げない。
      if (event.keyCode === 229 && !event.isComposing && !event.repeat) return;
    } else if (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph') return;
    event.preventDefault();
    if (event.repeat || event.isComposing) return;
    Breeding.submitBT();
  },

  setBTSaving: function(saving) {
    Breeding.btSaving = saving;
    document.getElementById('bt-value').readOnly = saving;
    document.getElementById('bt-date').readOnly = saving;
    document.getElementById('bt-heat-sign').disabled = saving;
    var button = document.getElementById('bt-submit');
    button.setAttribute('aria-busy', String(saving));
    button.textContent = saving ? '保存中…' : '記録する';
  },

  submitBT: async function() {
    if (Breeding.btSaving || Breeding.selectedSow == null) return;
    var btText = document.getElementById('bt-value').value.trim();
    var bt = Number(btText);
    var dateStr = document.getElementById('bt-date').value;
    if (!btText || !isFinite(bt) || bt <= 0) { App.toast('BT値は0より大きい数値で入力してください'); return; }
    if (SemenCollection.parseIso(dateStr) === null) { App.toast('測定日を確認してください'); return; }

    var sowNo = Breeding.selectedSow;
    var heatSign = Breeding.heatSignSelected;
    var args = [sowNo, bt, dateStr];
    if (heatSign) args.push(true);
    Breeding.setBTSaving(true);
    try {
      if (!await OfflineSync.enqueueDurably('recordBTValue', args, { applyLocal: function() {
        Breeding.addBTLocal(sowNo, bt, dateStr, heatSign);
        ReheatCheck.addBTLocal(sowNo, bt, dateStr, heatSign);
        PostMating.addBTLocal(sowNo, bt, dateStr, heatSign);
      } })) return;
    } finally {
      Breeding.setBTSaving(false);
    }
    Breeding.closeBTModal();
    App.toast(heatSign ? 'BT値と♥発情兆候を記録しました' : 'BT値を記録しました');
  },

  // --- 種付実施（モーダル） ---
  openMatingModal: function(sowNo) {
    Breeding.pendingAction = { type: 'mating', sowNo: sowNo };
    document.getElementById('status-modal-title').textContent = '種付実施 No.' + sowNo;
    document.getElementById('status-modal-desc').textContent = '種付シートに追加されます';
    document.getElementById('status-semen-block').hidden = false;
    App.setDateDefault('status-date');
    SemenCollection.bind('status-semen-chips', 'status-date');
    SemenCollection.mount('status-semen-chips', document.getElementById('status-date').value, null);
    if (typeof SemenMaker !== 'undefined') SemenMaker.open('status-maker-chips');
    App.showModal('status-modal');
  },

  // --- ステータス変更（モーダル） ---
  openStatusModal: function(sowNo, status) {
    Breeding.pendingAction = { type: 'status', sowNo: sowNo, status: status };
    document.getElementById('status-modal-title').textContent = status + ' No.' + sowNo;
    document.getElementById('status-modal-desc').textContent = status === '流産' ? '流産日を記録し、再種付けのチェック対象にします' : 'チェック対象から外れます';
    document.getElementById('status-semen-block').hidden = true;
    App.setDateDefault('status-date');
    App.showModal('status-modal');
  },

  /** ステータス/種付モーダルの確定ボタン */
  confirmStatus: async function() {
    var action = Breeding.pendingAction;
    if (!action) return;
    var dateStr = document.getElementById('status-date').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) { App.toast('記録日を確認してください'); return; }
    if (action.type === 'mating') {
      var meta = SemenCollection.forMating('status-semen-chips', dateStr);
      if (!meta) return;
      var maker = SemenMaker.read('status-maker-chips');
      meta = SemenMaker.withMaker(meta, maker);
      if (!await OfflineSync.enqueueDurably('recordMating', [action.sowNo, dateStr], {
        applyLocal: function() { Mating.applyLocal(action.sowNo, dateStr); }
      }, meta)) return;
      App.toast('種付実施を記録しました' + SemenCollection.toastSuffix(meta) + SemenMaker.toastSuffix(maker));
    } else {
      if (!await OfflineSync.enqueueDurably('recordStatusChange', [action.sowNo, action.status, dateStr], { applyLocal: function() {
        if (action.status === '流産') Breeding.applyAbortionLocal(action.sowNo, dateStr);
        else if (action.status === '廃用') SowLocation.removeSowLocal(action.sowNo);
        else if (action.status === '妊娠鑑定済') {
          if (PregCheck.finishLocal(action.sowNo, action.status, dateStr)) Breeding.removeCard(action.sowNo);
        } else Breeding.removeCard(action.sowNo);
      } })) return;
      App.toast(action.status + ' を記録しました');
    }
    App.hideModal('status-modal');
    Breeding.pendingAction = null;
  },

  /** 流産は再種付け対象へ移し、妊娠中の一覧から外す。 */
  applyAbortionLocal: function(sowNo, dateStr) {
    sowNo = String(sowNo);
    var source = {};
    var lists = [Breeding, SowLocation, PregCheck, PostMating, ReheatCheck, Farrowing];
    lists.forEach(function(owner) {
      owner.list.forEach(function(row) {
        if (String(row.sowNo) === sowNo) {
          Object.keys(row).forEach(function(key) { source[key] = row[key]; });
          row.status = '流産';
          if (owner === SowLocation) row.emptyDate = dateStr;
        }
      });
      if (owner !== SowLocation) owner.list = owner.list.filter(function(row) { return String(row.sowNo) !== sowNo; });
    });
    var days = Math.max(0, Math.round((new Date(App.today() + 'T00:00:00') - new Date(dateStr + 'T00:00:00')) / 86400000));
    Breeding.list.push({ sowNo: sowNo, penNo: source.penNo || '不明',
      reason: '流産 ' + days + '日目', status: '流産', group: 0, days: days,
      reproductiveHistory: source.reproductiveHistory, btHistory: source.btHistory || [] });
    if (App.currentPage === 'location') SowLocation.render();
    if (App.currentPage === 'pregcheck') PregCheck.render();
    if (App.currentPage === 'breeding') Breeding.render();
  },

  removeBTLocal: function(sowNo, dateStr, bt, heatSign) {
    sowNo = String(sowNo);
    var lists = [Breeding.list];
    if (typeof PostMating !== 'undefined') lists.push(PostMating.list);
    if (typeof ReheatCheck !== 'undefined') lists.push(ReheatCheck.list);

    for (var l = 0; l < lists.length; l++) {
      for (var i = 0; i < lists[l].length; i++) {
        var sow = lists[l][i];
        if (String(sow.sowNo) !== sowNo || !sow.btHistory) continue;
        for (var j = 0; j < sow.btHistory.length; j++) {
          var item = sow.btHistory[j];
          var sameValue = Math.abs(Number(item.bt) - Number(bt)) <= 0.001;
          if (String(item.date) === String(dateStr) && sameValue && (heatSign === undefined || (item.heatSign === true) === heatSign)) {
            sow.btHistory.splice(j, 1);
            break;
          }
        }
      }
    }
  },

  // --- タップ削除 ---
  confirmDeleteBT: async function(sowNo, dateStr, bt, heatSign) {
    var ambiguous = [Breeding.list, PostMating.list, ReheatCheck.list].some(function(list) {
      return list.some(function(sow) {
        return String(sow.sowNo) === String(sowNo) && (sow.btHistory || []).filter(function(row) {
          return row.date === dateStr && Math.abs(Number(row.bt) - Number(bt)) <= 0.001 && (heatSign === undefined || (row.heatSign === true) === heatSign);
        }).length > 1;
      });
    });
    if (ambiguous) { App.toast('同じ条件のBT記録が複数あります。対象を確認してください'); return; }
    if (!confirm('BT値 ' + bt + '（' + dateStr + '）を削除しますか？')) return;
    sowNo = String(sowNo);
    var args = [sowNo, dateStr, '', bt, ''];
    if (typeof heatSign === 'boolean') args.push({ oldHeatSign: heatSign });
    if (!await OfflineSync.enqueueDurably('deleteBreedingRecord', args, { applyLocal: function() {
      Breeding.removeBTLocal(sowNo, dateStr, bt, heatSign);
      Breeding.render();
    } })) return;
    App.toast('削除しました');
  }
};

/**
 * 今日の種付リスト（種付チェック）。
 * 現場で今日打つ豚をピックアップするだけ。種付記録（実績）とは連携しない。
 */
var MatingPlan = {
  list: [],
  panelOpen: false,

  esc: function(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function(c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  },

  setList: function(list) {
    // 未送信操作は App の snapshot patch で順番どおり適用済み。
    // ここで再生すると、その後の廃用で消したチェックを復活させてしまう。
    MatingPlan.list = Array.isArray(list) ? list.slice() : [];
  },

  todayList: function() {
    var today = App.today();
    var seen = {};
    var rows = MatingPlan.list.filter(function(r) {
      var key = String(r.sowNo);
      if (r.date !== today || seen[key]) return false;
      seen[key] = true;
      return true;
    });
    rows.sort(function(a, b) {
      var penA = parseInt(a.penNo, 10) || 99999;
      var penB = parseInt(b.penNo, 10) || 99999;
      if (penA !== penB) return penA - penB;
      return (parseInt(a.sowNo, 10) || 0) - (parseInt(b.sowNo, 10) || 0);
    });
    return rows;
  },

  isChecked: function(sowNo) {
    var today = App.today();
    sowNo = String(sowNo);
    for (var i = 0; i < MatingPlan.list.length; i++) {
      if (MatingPlan.list[i].date === today && String(MatingPlan.list[i].sowNo) === sowNo) return true;
    }
    return false;
  },

  toggle: async function(sowNo, penNo, kind) {
    sowNo = String(sowNo);
    var today = App.today();
    var removing = MatingPlan.isChecked(sowNo);
    var type = removing ? 'deleteMatingPlan' : 'recordMatingPlan';
    var args = removing ? [sowNo, today] : [sowNo, String(penNo || ''), today, kind || ''];
    // Keep both operations: a previous record may already be in flight in another
    // tab or the service worker, so deleting its local queue entry is not safe.
    if (!await OfflineSync.enqueueDurably(type, args, { applyLocal: function() {
      MatingPlan.list = MatingPlan.list.filter(function(r) { return !(r.date === today && String(r.sowNo) === sowNo); });
      if (!removing) MatingPlan.list.push({ date: today, sowNo: sowNo, penNo: String(penNo || ''), kind: kind || '', at: '' });
      Breeding.render();
    } })) return;
    App.toast('No.' + sowNo + (removing ? ' を種付リストから外しました' : ' を種付リストに入れました'));
  },

  togglePanel: function() {
    MatingPlan.panelOpen = !MatingPlan.panelOpen;
    MatingPlan.renderPanel();
  },

  renderPanel: function() {
    var label = document.getElementById('plan-toggle-label');
    var body = document.getElementById('plan-body');
    if (!label || !body || !body.style) return;
    var rows = MatingPlan.todayList();
    label.textContent = (MatingPlan.panelOpen ? '－ ' : '＋ ') + '今日の種付リスト（' + rows.length + '頭）';
    body.style.display = MatingPlan.panelOpen ? 'block' : 'none';
    if (!MatingPlan.panelOpen) return;
    if (!rows.length) {
      body.innerHTML = '<div class="plan-empty">まだありません。各カードの「種付チェック」で追加します。</div>';
      return;
    }
    var html = '<table class="plan-table"><thead><tr><th>Pen</th><th>母豚No</th><th>区分</th><th></th></tr></thead><tbody>';
    rows.forEach(function(r) {
      html += '<tr><td>' + MatingPlan.esc(r.penNo) + '</td><td><strong>' + MatingPlan.esc(r.sowNo) + '</strong></td>' +
        '<td>' + MatingPlan.esc(r.kind) + '</td>' +
        '<td><button class="plan-remove" onclick="MatingPlan.toggle(\'' + MatingPlan.esc(r.sowNo) + '\',\'' + MatingPlan.esc(r.penNo) + '\',\'\')">外す</button></td></tr>';
    });
    html += '</tbody></table>';
    body.innerHTML = html;
  }
};

/** 種付日までに入荷した最新便を初期選択し、当日〜8日前の範囲で変更できる。 */
var SemenCollection = {
  MAX_AGE: 8,

  parseIso: function(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return null;
    var year = Number(m[1]);
    var month = Number(m[2]);
    var day = Number(m[3]);
    var ms = Date.UTC(year, month - 1, day);
    var d = new Date(ms);
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
    return ms;
  },

  formatIso: function(ms) {
    var d = new Date(ms);
    var month = d.getUTCMonth() + 1;
    var day = d.getUTCDate();
    return d.getUTCFullYear() + '-' + (month < 10 ? '0' : '') + month + '-' + (day < 10 ? '0' : '') + day;
  },

  addDays: function(iso, days) {
    var ms = SemenCollection.parseIso(iso);
    if (ms === null || !isFinite(Number(days))) return '';
    return SemenCollection.formatIso(ms + Number(days) * 86400000);
  },

  // 火曜便は月曜採取、土曜便は金曜採取。入荷当日は新しい便の1日齢。
  deliveryAge: function(matingDate) {
    var ms = SemenCollection.parseIso(matingDate);
    if (ms === null) return null;
    // 日・月・火・水・木・金・土。端末のタイムゾーンに左右されない日付を使う。
    return [2, 3, 1, 2, 3, 4, 1][new Date(ms).getUTCDay()];
  },

  datesForMating: function(matingDate) {
    var ms = SemenCollection.parseIso(matingDate);
    if (ms === null) return [];
    var list = [];
    for (var age = 0; age <= SemenCollection.MAX_AGE; age++) {
      list.push({
        ageDays: age,
        date: SemenCollection.formatIso(ms - age * 86400000),
        label: age === 0 ? '当日' : (age + '日前')
      });
    }
    return list;
  },

  toastSuffix: function(meta) {
    if (!meta || !meta.semenCollectionDate) return '';
    return '（精液' + meta.semenAgeDays + '日齢・採取' + String(meta.semenCollectionDate).slice(5) + '）';
  },

  renderHtml: function(matingDate, selected, automatic) {
    var dates = SemenCollection.datesForMating(matingDate);
    if (!dates.length) {
      return '<div class="semen-summary">種付日を選ぶと採取日が自動で入ります</div>';
    }
    var summary = dates[selected] ? (automatic ? '自動選択　' : '手動選択　') +
      '採取 ' + dates[selected].date + '（' + selected + '日齢）' : '採取日を確認してください';
    var html = '<div class="semen-summary">' + summary + '</div>';
    var weekday = new Date(SemenCollection.parseIso(matingDate)).getUTCDay();
    for (var i = 0; i < dates.length; i++) {
      var item = dates[i];
      var on = selected === item.ageDays;
      var day = '日月火水木金土'[(weekday - i + 14) % 7];
      html += '<button type="button" class="semen-chip' + (on ? ' selected' : '') + '" data-age="' + item.ageDays + '" aria-pressed="' + on + '">';
      html += item.label + '<span class="collection-weekday">（' + day + '）</span>';
      html += '<small>' + item.date.slice(5).replace('-', '/') + '・' + item.ageDays + '日齢</small>';
      html += '</button>';
    }
    return html;
  },

  mount: function(containerId, matingDate, selectedAge) {
    var container = document.getElementById(containerId);
    if (!container) return;
    var automatic = selectedAge == null || selectedAge === '';
    var defaultAge = SemenCollection.deliveryAge(matingDate);
    var age = automatic ? defaultAge : Number(selectedAge);
    if (defaultAge === null || !Number.isInteger(age) || age < 0 || age > SemenCollection.MAX_AGE) age = null;
    container.setAttribute('data-mating-date', defaultAge === null ? '' : String(matingDate));
    container.setAttribute('data-age-days', age === null ? '' : String(age));
    container.innerHTML = SemenCollection.renderHtml(matingDate, age, automatic);
  },

  // 同じ日付で input と change が続いたときは手選択を保持する。
  syncDate: function(containerId, container) {
    var inputId = container.getAttribute('data-date-input');
    var input = inputId && document.getElementById(inputId);
    if (input && input.value !== container.getAttribute('data-mating-date')) {
      SemenCollection.mount(containerId, input.value, null);
    }
  },

  read: function(containerId) {
    var container = document.getElementById(containerId);
    if (!container) return null;
    // 種付日の変更イベントが届かなかった場合も、保存前に現在の日付と照合する。
    SemenCollection.syncDate(containerId, container);
    var ageAttr = container.getAttribute('data-age-days');
    if (ageAttr === null || ageAttr === '') return null;
    var age = Number(ageAttr);
    var mating = container.getAttribute('data-mating-date') || '';
    var date = SemenCollection.addDays(mating, -age);
    if (!date || age < 0 || age > SemenCollection.MAX_AGE || Math.floor(age) !== age) return null;
    return { semenCollectionDate: date, semenAgeDays: age };
  },

  // 新しい種付登録では、採取日と日齢がそろった場合だけ保存する。過去の送信待ちは変更しない。
  forMating: function(containerId, matingDate) {
    var meta = SemenCollection.read(containerId);
    if (!meta || meta.semenCollectionDate !== SemenCollection.addDays(matingDate, -meta.semenAgeDays)) {
      App.toast('精液の採取日を選び直してください');
      return null;
    }
    return meta;
  },

  bind: function(containerId, dateInputId) {
    var container = document.getElementById(containerId);
    var input = document.getElementById(dateInputId);
    if (!container || container.getAttribute('data-semen-bound') === '1') return;
    container.setAttribute('data-semen-bound', '1');
    container.addEventListener('click', function(e) {
      var node = e.target;
      var btn = null;
      while (node && node !== container) {
        if (node.getAttribute && node.getAttribute('data-age') !== null) { btn = node; break; }
        node = node.parentNode;
      }
      if (!btn) return;
      var age = Number(btn.getAttribute('data-age'));
      var mating = input ? input.value : container.getAttribute('data-mating-date');
      if (mating === container.getAttribute('data-mating-date') && String(age) === container.getAttribute('data-age-days')) return;
      SemenCollection.mount(containerId, mating, age);
    });
    if (input && input.getAttribute('data-semen-bound') !== '1') {
      input.setAttribute('data-semen-bound', '1');
      container.setAttribute('data-date-input', dateInputId);
      var sync = function() { SemenCollection.syncDate(containerId, container); };
      input.addEventListener('change', sync);
      input.addEventListener('input', sync);
    }
  }
};
