// 哺乳・群編成・里子・死亡・21日齢離乳記録（母豚ステータス非連動）・母豚生年月日マスター

var Nursing = {
  list: [],
  activeSubTab: 'schedule', // 'schedule' | 'nursing'
  selectedSow: null,
  selectedFarrowDate: '',
  selectedSize: '',
  selectedFosterType: '里子出',
  selectedFosterPen: '',
  fosterPens: {},
  fosterOwnPen: '',
  fosterSaving: false,

  switchSubTab: function(tab) {
    Nursing.activeSubTab = tab === 'nursing' ? 'nursing' : 'schedule';
    var schedBtn = document.getElementById('farrow-subtab-schedule');
    var nursBtn = document.getElementById('farrow-subtab-nursing');
    var schedView = document.getElementById('farrowing-schedule-view');
    var nursView = document.getElementById('farrowing-nursing-view');
    if (schedBtn) schedBtn.classList.toggle('active', Nursing.activeSubTab === 'schedule');
    if (nursBtn) nursBtn.classList.toggle('active', Nursing.activeSubTab === 'nursing');
    if (schedView) schedView.style.display = Nursing.activeSubTab === 'schedule' ? 'block' : 'none';
    if (nursView) nursView.style.display = Nursing.activeSubTab === 'nursing' ? 'block' : 'none';
    if (Nursing.activeSubTab === 'nursing') Nursing.render();
  },

  // 一覧は現在分娩舎にいる未離乳の母豚だけ。履歴・重複登録の判定用に元の list は残す。
  currentLocation: function(item) {
    var locations = typeof SowLocation !== 'undefined' && SowLocation.list || [];
    for (var i = 0; i < locations.length; i++) {
      if (String(locations[i].sowNo) === String(item.sowNo)) return locations[i];
    }
    return item;
  },

  activeList: function() {
    return Nursing.list.filter(function(item) {
      return !item.weaning && Nursing.currentLocation(item).area === '分娩舎';
    });
  },

  updateSubTabBadge: function() {
    var el = document.getElementById('farrow-subtab-nursing-count');
    var count = Nursing.activeList().length;
    if (el) el.textContent = count > 0 ? '（' + count + '）' : '';
  },

  findItem: function(sowNo) {
    for (var i = 0; i < Nursing.list.length; i++) {
      if (String(Nursing.list[i].sowNo) === String(sowNo)) return Nursing.list[i];
    }
    return null;
  },

  // 旧ほ育事故入力も哺乳入力も、サーバーと同じ分娩周期に集計する。
  applyDeathLocal: function(sowNo, dateStr, count, cause, memo, farrowDate) {
    var item = Nursing.findItem(sowNo);
    if (!item || !dateStr || dateStr < item.farrowDate || (farrowDate && farrowDate !== item.farrowDate)) return;
    item.deaths = (Number(item.deaths) || 0) + count;
    var base = item.groupCount !== null && item.groupCount !== undefined ? Number(item.groupCount) : Number(item.liveBorn);
    item.currentCount = Math.max(0, base + (Number(item.fosterIn) || 0) - (Number(item.fosterOut) || 0) - item.deaths);
    if (!item.events) item.events = [];
    item.events.unshift({ date: dateStr, kind: '死亡', count: count, sizeClass: '', cause: cause || '', weightKg: '', memo: memo || '' });
    item.events.sort(function(a, b) { return (b.date || '').localeCompare(a.date || ''); });
    item.events = item.events.slice(0, 12);
    Nursing.render();
  },

  applyWeaningLocal: function(sowNo, dateStr, weaned, deaths, memo, farrowDate) {
    var item = Nursing.findItem(sowNo);
    if (!item || !dateStr || dateStr < item.farrowDate || (farrowDate && farrowDate !== item.farrowDate)) return;
    item.weaning = { date: dateStr, weaned: weaned, deaths: deaths, memo: memo || '' };
    Nursing.render();
  },

  // 個体カードで現在の周期を修正した場合は、次の哺乳入力にも同じ日付を使う。
  applyHistoryChangeLocal: function(sowNo, event, original, updated) {
    var item = Nursing.findItem(sowNo);
    if (!item) return;
    if (event === '分娩' && item.farrowDate === original.date &&
        Number(item.totalBorn) === Number(original._total) && Number(item.stillBorn) === Number(original._still)) {
      if (!updated) {
        Nursing.list = Nursing.list.filter(function(row) { return row !== item; });
      } else {
        item.farrowDate = updated.date;
        item.ageDays = Math.max(0, Math.floor((Date.parse(App.today()) - Date.parse(updated.date)) / 86400000));
        Nursing.addLocalFarrowing(sowNo, updated.date, updated._total, updated._still);
      }
      Nursing.render();
    } else if (event === '離乳' && item.weaning && item.weaning.date === original.date &&
        Number(item.weaning.weaned) === Number(original._weaned) && Number(item.weaning.deaths) === Number(original._deaths)) {
      item.weaning = updated && updated.date >= item.farrowDate
        ? { date: updated.date, weaned: updated._weaned, deaths: updated._deaths, memo: item.weaning.memo || '' } : null;
      Nursing.render();
    }
  },

  /** 分娩記録直後に哺乳一覧へローカル追加（画面更新を待たずに群編成できる） */
  addLocalFarrowing: function(sowNo, dateStr, totalBorn, stillBorn) {
    var existing = Nursing.findItem(sowNo);
    var live = Math.max(0, (Number(totalBorn) || 0) - (Number(stillBorn) || 0));
    if (existing && existing.farrowDate > dateStr) return;
    if (existing && existing.farrowDate === dateStr) {
      existing.totalBorn = Number(totalBorn) || 0;
      existing.stillBorn = Number(stillBorn) || 0;
      existing.liveBorn = live;
      var base = existing.groupCount !== null && existing.groupCount !== undefined ? Number(existing.groupCount) : live;
      existing.currentCount = Math.max(0, base + (Number(existing.fosterIn) || 0) - (Number(existing.fosterOut) || 0) - (Number(existing.deaths) || 0));
      Nursing.render();
      return;
    }
    var penNo = '未登録';
    var area = '';
    if (typeof SowLocation !== 'undefined' && SowLocation.list) {
      for (var i = 0; i < SowLocation.list.length; i++) {
        if (String(SowLocation.list[i].sowNo) === String(sowNo)) {
          penNo = SowLocation.list[i].penNo || '未登録';
          area = SowLocation.list[i].area || '';
          break;
        }
      }
    }
    var item = {
      sowNo: String(sowNo),
      penNo: penNo,
      area: area,
      farrowDate: dateStr || App.today(),
      ageDays: 0,
      totalBorn: Number(totalBorn) || 0,
      stillBorn: Number(stillBorn) || 0,
      liveBorn: live,
      groupCount: null,
      sizeClass: '',
      groupDate: '',
      groupMemo: '',
      fosterIn: 0,
      fosterOut: 0,
      deaths: 0,
      currentCount: live,
      events: [],
      weaning: null
    };
    if (existing) {
      var idx = Nursing.list.indexOf(existing);
      if (idx >= 0) Nursing.list.splice(idx, 1);
    }
    Nursing.list.push(item);
    Nursing.updateSubTabBadge();
    if (Nursing.activeSubTab === 'nursing') Nursing.render();
  },

  esc: function(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function(c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  },

  render: function() {
    Nursing.updateSubTabBadge();
    var container = document.getElementById('nursing-list');
    if (!container) return;

    var query = (document.getElementById('nursing-search') && document.getElementById('nursing-search').value || '').trim();
    var items = Nursing.activeList();
    if (query) {
      items = items.filter(function(it) {
        return String(it.sowNo).indexOf(query) >= 0 || String(Nursing.currentLocation(it).penNo).indexOf(query) >= 0;
      });
    }

    if (items.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div>' + (query ? '該当する哺乳中の母豚がいません' : '哺乳中の母豚がいません（分娩舎の未離乳・直近45日以内の分娩が対象）') + '</div>' +
        '</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var ageBadgeCls = it.ageDays >= 20 && !it.weaning ? 'nursing-badge-wean' : 'nursing-badge-age';
      var ageText = it.ageDays + '日齢' + (it.ageDays >= 20 && !it.weaning ? ' 離乳目安' : '');
      var sizeBadge = it.sizeClass
        ? '<span class="nursing-badge nursing-badge-size-' + (it.sizeClass === '大' ? 'l' : it.sizeClass === '中' ? 'm' : 's') + '">サイズ:' + Nursing.esc(it.sizeClass) + '</span>'
        : '';
      var weanBadge = it.weaning
        ? '<span class="nursing-badge nursing-badge-done">離乳済 ' + Nursing.esc((it.weaning.date || '').slice(5)) + '（' + it.weaning.weaned + '頭）</span>'
        : '';

      html += '<div class="card nursing-card">';
      html += '<div class="nursing-head">';
      html += '<div class="nursing-head-left" onclick="App.navigateTo(\'sowcard\', { sowNo: \'' + Nursing.esc(it.sowNo) + '\' })">';
      html += '<span class="sow-no">No.' + Nursing.esc(it.sowNo) + '</span>';
      html += '<span class="nursing-pen">Pen ' + Nursing.esc(Nursing.currentLocation(it).penNo || '未登録') + '</span>';
      html += '</div>';
      html += '<span class="nursing-badge ' + ageBadgeCls + '">' + ageText + '</span>';
      html += '</div>';

      html += '<div class="nursing-badges">' + sizeBadge + weanBadge + '</div>';

      html += '<div class="nursing-stats">';
      html += '<div><span class="ns-label">分娩日</span><span class="ns-val">' + Nursing.esc((it.farrowDate || '').slice(5)) + '</span></div>';
      html += '<div><span class="ns-label">開始頭数</span><span class="ns-val">' + (it.groupCount !== null ? it.groupCount + '頭' : '産' + it.liveBorn) + '</span></div>';
      html += '<div><span class="ns-label">里子</span><span class="ns-val">+' + it.fosterIn + ' / -' + it.fosterOut + '</span></div>';
      html += '<div><span class="ns-label">死亡</span><span class="ns-val' + (it.deaths > 0 ? ' ns-danger' : '') + '">' + it.deaths + '頭</span></div>';
      html += '<div><span class="ns-label">現在</span><span class="ns-val ns-now">' + it.currentCount + '頭</span></div>';
      html += '</div>';

      if (it.events && it.events.length > 0) {
        html += '<div class="nursing-events">';
        var limit = Math.min(it.events.length, 4);
        for (var j = 0; j < limit; j++) {
          var ev = it.events[j];
          var evDesc = (ev.date || '').slice(5) + ' ' + ev.kind;
          if (ev.kind === '群編成') {
            evDesc += ' ' + ev.count + '頭' + (ev.sizeClass ? '(' + ev.sizeClass + ')' : '');
          } else {
            evDesc += ' ' + ev.count + '頭' + (ev.cause ? ' ' + ev.cause : '');
          }
          if (ev.memo) evDesc += '・' + ev.memo;
          html += '<div class="nursing-event-line">' + Nursing.esc(evDesc) + '</div>';
        }
        html += '</div>';
      }

      html += '<div class="nursing-actions">';
      html += '<button class="n-btn n-btn-foster" onclick="Nursing.openFosterModal(\'' + Nursing.esc(it.sowNo) + '\')">里子</button>';
      html += '<button class="n-btn n-btn-death" onclick="Nursing.openDeathModal(\'' + Nursing.esc(it.sowNo) + '\')">死亡</button>';
      html += '<button class="n-btn n-btn-wean" onclick="Nursing.openWeaningModal(\'' + Nursing.esc(it.sowNo) + '\')">離乳</button>';
      html += '</div>';
      html += '</div>';
    }
    container.innerHTML = html;
  },

  // === 群編成モーダル ===
  validateEntryCycle: function(sowNo, farrowDate, dateStr) {
    var item = Nursing.findItem(sowNo);
    if (!item || !farrowDate || item.farrowDate !== farrowDate) {
      App.toast('対象の分娩記録が変わっています。画面を更新して確認してください');
      return null;
    }
    if (dateStr < farrowDate) {
      App.toast('記録日は分娩日（' + farrowDate + '）以降を指定してください');
      return null;
    }
    var snapshot = typeof App.readSnapshot === 'function' ? App.readSnapshot() : null;
    var saved = snapshot && snapshot.nursingList || [];
    for (var i = 0; i < saved.length; i++) {
      if (String(saved[i].sowNo) === String(sowNo) && saved[i].farrowDate > farrowDate) {
        App.toast('新しい分娩記録があります。画面を更新して確認してください');
        return null;
      }
    }
    return item;
  },

  validateLossCount: function(item, count, label) {
    if (count > Number(item.currentCount)) {
      App.toast(label + '頭数が記録上の残り' + item.currentCount + '頭を超えています。開始頭数・里子・死亡の記録を確認してください');
      return false;
    }
    return true;
  },

  openGroupModal: function(sowNo) {
    var it = Nursing.findItem(sowNo);
    Nursing.selectedSow = String(sowNo);
    Nursing.selectedFarrowDate = it ? (it.farrowDate || '') : '';
    document.getElementById('ng-sow-label').textContent = 'No.' + sowNo + (Nursing.selectedFarrowDate ? '（分娩 ' + Nursing.selectedFarrowDate.slice(5) + '）' : '');
    App.setDateDefault('ng-date');
    document.getElementById('ng-count').value = it && it.groupCount !== null ? it.groupCount : (it ? it.liveBorn : '');
    document.getElementById('ng-memo').value = it ? (it.groupMemo || '') : '';
    Nursing.selectSize(it && it.sizeClass ? it.sizeClass : '中');
    App.showModal('nursing-group-modal');
  },

  selectSize: function(size) {
    Nursing.selectedSize = size;
    var btns = document.querySelectorAll('#ng-size-chips button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('selected', btns[i].dataset.val === size);
    }
  },

  submitGroup: async function() {
    var sowNo = Nursing.selectedSow;
    var farrowDate = Nursing.selectedFarrowDate;
    var dateStr = document.getElementById('ng-date').value;
    var countVal = document.getElementById('ng-count').value;
    var count = Number(countVal);
    var sizeClass = Nursing.selectedSize;
    var memo = document.getElementById('ng-memo').value.trim();

    if (!sowNo) return;
    if (!dateStr) { App.toast('記録日を入力してください'); return; }
    if (!Nursing.validateEntryCycle(sowNo, farrowDate, dateStr)) return;
    if (countVal === '' || !Number.isInteger(count) || count < 0) {
      App.toast('保育開始頭数を入力してください');
      return;
    }
    if (!sizeClass) {
      App.toast('サイズ区分（大・中・小）を選んでください');
      return;
    }


    if (!await OfflineSync.enqueueDurably('recordNursingGroup', [sowNo, farrowDate, dateStr, count, sizeClass, memo], { applyLocal: function() {
    var it = Nursing.findItem(sowNo);
    if (it && it.farrowDate === farrowDate) {
      it.groupCount = count;
      it.sizeClass = sizeClass;
      it.groupDate = dateStr;
      it.groupMemo = memo;
      it.currentCount = Math.max(0, count + it.fosterIn - it.fosterOut - it.deaths);
      if (!it.events) it.events = [];
      it.events.unshift({ date: dateStr, kind: '群編成', count: count, sizeClass: sizeClass, cause: '', weightKg: '', memo: memo });
      Nursing.render();
    }
    } })) return;
    App.hideModal('nursing-group-modal');
    App.toast('群編成を記録しました（' + count + '頭・' + sizeClass + '）');
  },

  // === 里子移動（どちらの母豚から始めても、出・入を1件の操作で記録） ===
  // 入力中に移動や別の記録が入っても、表示した母豚・分娩周期・頭数をすり替えない。
  collectFosterPens: function() {
    var locations = typeof SowLocation !== 'undefined' && SowLocation.list || [];
    var pens = {};
    Nursing.activeList().forEach(function(item) {
      var sowNo = String(item.sowNo);
      var loc = Nursing.currentLocation(item);
      var pen = String(loc.penNo);
      if (!/^10(0[1-9]|1[01])$/.test(pen)) return;
      var occupants = locations.filter(function(row) { return String(row.penNo) === pen; });
      var unique = occupants.length === 1 && String(occupants[0].sowNo) === sowNo &&
        locations.filter(function(row) { return String(row.sowNo) === sowNo; }).length === 1;
      if (!unique || pen in pens || loc.status === '廃用' || !item.farrowDate ||
          !Number.isInteger(Number(item.currentCount)) || Number(item.currentCount) < 0) {
        pens[pen] = null;
        return;
      }
      pens[pen] = { sowNo: sowNo, farrowDate: item.farrowDate, pen: pen,
        moveDate: loc.latestMoveDate || '', count: Number(item.currentCount) };
    });
    return pens;
  },

  openFosterModal: function(sowNo) {
    if (Nursing.fosterSaving) return;
    var it = Nursing.findItem(sowNo);
    if (!it) return;
    Nursing.selectedSow = String(sowNo);
    Nursing.selectedFarrowDate = it.farrowDate;
    Nursing.fosterPens = Nursing.collectFosterPens();
    Nursing.fosterOwnPen = String(Nursing.currentLocation(it).penNo || '');
    document.getElementById('nf-sow-label').textContent = 'No.' + sowNo + '（' + Nursing.fosterOwnPen + '）';
    App.setDateDefault('nf-date');
    if (App.today) document.getElementById('nf-date').max = App.today();
    document.getElementById('nf-memo').value = '';
    Nursing.selectedFosterType = '';
    Nursing.selectFosterType('里子出');
    App.showModal('nursing-foster-modal');
  },

  selectFosterType: function(type) {
    if (type === Nursing.selectedFosterType) return;
    Nursing.selectedFosterType = type;
    var incoming = type === '里子入';
    document.getElementById('nf-pen-label').textContent = (incoming ? '移動元' : '移動先') + 'ペン（必須）';
    var btns = document.querySelectorAll('#nf-type-chips button');
    for (var i = 0; i < btns.length; i++) {
      var selected = btns[i].dataset.val === type;
      btns[i].classList.toggle('selected', selected);
      btns[i].setAttribute('aria-pressed', String(selected));
    }
    var own = Nursing.fosterPens[Nursing.fosterOwnPen];
    var pens = '';
    for (var pen = 1001; pen <= 1011; pen++) {
      var peer = Nursing.fosterPens[pen];
      var enabled = own && peer && own.sowNo !== peer.sowNo && (incoming ? peer : own).count > 0;
      pens += '<button type="button" data-pen="' + pen + '" aria-pressed="false"' +
        (enabled ? '' : ' disabled') + ' onclick="Nursing.selectFosterPen(this.dataset.pen)">' + pen + '</button>';
    }
    document.getElementById('nf-pen-chips').innerHTML = pens;
    Nursing.selectFosterPen('');
  },

  selectFosterPen: function(pen) {
    pen = String(pen);
    Nursing.selectedFosterPen = Nursing.selectedFosterPen === pen ? '' : pen;
    var buttons = document.querySelectorAll('#nf-pen-chips button');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', String(buttons[i].dataset.pen === Nursing.selectedFosterPen));
    }
    var pair = Nursing.fosterPair();
    var field = document.getElementById('nf-count');
    field.value = '';
    field.disabled = !pair;
    field.max = pair ? pair.from.count : '';
    var chips = '';
    // 異常な台帳値で画面が埋まらないよう、31頭以上は直接入力にも対応。
    for (var n = 1; pair && n <= Math.min(30, pair.from.count); n++) {
      chips += '<button type="button" data-count="' + n + '" aria-pressed="false" onclick="Nursing.previewFoster(this.dataset.count)">' + n + '</button>';
    }
    document.getElementById('nf-count-chips').innerHTML = chips;
    Nursing.previewFoster();
  },

  fosterPair: function() {
    var own = Nursing.fosterPens[Nursing.fosterOwnPen];
    var peer = Nursing.fosterPens[Nursing.selectedFosterPen];
    if (!own || !peer || own.sowNo !== Nursing.selectedSow || own.sowNo === peer.sowNo) return null;
    if (Nursing.selectedFosterType === '里子出') return { from: own, to: peer };
    if (Nursing.selectedFosterType === '里子入') return { from: peer, to: own };
    return null;
  },

  fosterInputError: function(pair, date, count) {
    if (!Nursing.fosterPens[Nursing.fosterOwnPen]) return 'この母豚のペンと哺乳状況を確認してください';
    if (!pair) {
      var incoming = Nursing.selectedFosterType === '里子入';
      var own = Nursing.fosterPens[Nursing.fosterOwnPen];
      if (!incoming && !own.count) return '出せる子豚がいません。受け入れる場合は「里子入」を選んでください';
      var available = Object.values(Nursing.fosterPens).some(function(p) {
        return p && p.sowNo !== own.sowNo && (!incoming || p.count > 0);
      });
      if (!available) return '選べる相手がいません。分娩舎のペンと哺乳状況を確認してください';
      return (incoming ? '移動元' : '移動先') + 'のペンを選んでください';
    }
    if (!date) return '移動日を入力してください';
    if (App.today && date > App.today()) return '移動日は今日以前を指定してください';
    var earliest = [pair.from.farrowDate, pair.to.farrowDate, pair.from.moveDate, pair.to.moveDate].sort().pop();
    if (date < earliest) return '両方の分娩日と入房日を確認し、' + earliest + '以降を指定してください';
    if (!Number.isInteger(count) || count <= 0) return '移動頭数を選んでください';
    if (count > pair.from.count) return '里子出が残り' + pair.from.count + '頭を超えています';
    return '';
  },

  previewFoster: function(value) {
    var field = document.getElementById('nf-count');
    if (value !== undefined) field.value = value;
    var count = Number(field.value);
    var btns = document.querySelectorAll('#nf-count-chips button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', String(Number(btns[i].dataset.count) === count));
    }
    var pair = Nursing.fosterPair();
    var error = Nursing.fosterInputError(pair, document.getElementById('nf-date').value, count);
    function row(label, sow, delta) {
      return '<div><span>' + label + '　' + sow.pen + '・No.' + Nursing.esc(sow.sowNo) +
        '</span><strong>' + sow.count + (error ? '' : ' → ' + (sow.count + delta)) + '頭</strong></div>';
    }
    var html = pair ? row('出す', pair.from, -count) + row('受ける', pair.to, count) : '';
    if (error) html += '<span' + (pair && field.value ? ' class="nf-warning"' : '') + '>' + Nursing.esc(error) + '</span>';
    document.getElementById('nf-preview').innerHTML = html;
    var submit = document.getElementById('nf-submit');
    submit.disabled = !!error || Nursing.fosterSaving;
    submit.textContent = error ? '両方に登録する' : count + '頭の移動を両方に登録';
  },

  submitFoster: async function() {
    if (Nursing.fosterSaving) return;
    var pair = Nursing.fosterPair();
    var date = document.getElementById('nf-date').value;
    var count = Number(document.getElementById('nf-count').value);
    var memo = document.getElementById('nf-memo').value.trim();
    var error = Nursing.fosterInputError(pair, date, count);
    if (error) { App.toast(error); return; }
    var from = pair.from, to = pair.to;
    function validatePair() {
      var current = Nursing.collectFosterPens();
      return [from, to].every(function(sow) {
        var now = current[sow.pen];
        if (!now || now.sowNo !== sow.sowNo || now.farrowDate !== sow.farrowDate ||
            now.count !== sow.count || now.moveDate !== sow.moveDate || Nursing.recordedWeaning(sow.sowNo)) {
          App.toast('ペン・母豚・頭数が変わりました。一覧を更新して選び直してください');
          return false;
        }
        return !!Nursing.validateEntryCycle(sow.sowNo, sow.farrowDate, date);
      });
    }
    if (!validatePair()) return;
    var dest = '移動先：' + to.pen + '（No.' + to.sowNo + '）';
    var origin = '移動元：' + from.pen + '（No.' + from.sowNo + '）';
    var repeated = (Nursing.findItem(from.sowNo).events || []).some(function(ev) {
      return ev.kind === '里子出' && ev.date === date && Number(ev.count) === count && String(ev.memo).startsWith(dest);
    });
    if (repeated && !confirm('同じ日に No.' + from.sowNo + ' → No.' + to.sowNo + ' の' + count +
        '頭を記録済みです。相手にも登録されています。さらに' + count + '頭を移動しますか？')) return;
    function apply(sow, kind, prefix) {
      var item = Nursing.findItem(sow.sowNo);
      var key = kind === '里子出' ? 'fosterOut' : 'fosterIn';
      item[key] = (Number(item[key]) || 0) + count;
      item.currentCount = sow.count + (kind === '里子出' ? -count : count);
      var event = { date: date, kind: kind, count: count, sizeClass: '', cause: '', weightKg: '', memo: prefix + (memo ? '　' + memo : '') };
      item.events = [event].concat(item.events || []).sort(function(a, b) { return (b.date || '').localeCompare(a.date || ''); }).slice(0, 12);
    }
    Nursing.fosterSaving = true;
    document.getElementById('nf-submit').disabled = true;
    try {
      var saved = await OfflineSync.enqueueDurably('recordFosterTransfer', [
        from.sowNo, from.farrowDate, from.pen, to.sowNo, to.farrowDate, to.pen, date, count, memo
      ], { validateLocal: validatePair, applyLocal: function() {
        apply(from, '里子出', dest);
        apply(to, '里子入', origin);
        Nursing.render();
      } });
      if (!saved) return;
      Nursing.selectedFosterPen = '';
      App.hideModal('nursing-foster-modal');
      App.toast('No.' + from.sowNo + ' → No.' + to.sowNo + '（' + count + '頭）両方に記録しました');
    } finally {
      Nursing.fosterSaving = false;
      Nursing.previewFoster();
    }
  },

  // === 哺乳死亡モーダル ===
  openDeathModal: function(sowNo) {
    var it = Nursing.findItem(sowNo);
    Nursing.selectedSow = String(sowNo);
    Nursing.selectedFarrowDate = it ? (it.farrowDate || '') : '';
    document.getElementById('nd-sow-label').textContent = 'No.' + sowNo;
    App.setDateDefault('nd-date');
    document.getElementById('nd-count').value = '1';
    document.getElementById('nd-cause').value = '圧死';
    document.getElementById('nd-memo').value = '';
    App.showModal('nursing-death-modal');
  },

  submitDeath: async function() {
    var sowNo = Nursing.selectedSow;
    var farrowDate = Nursing.selectedFarrowDate;
    var dateStr = document.getElementById('nd-date').value;
    var count = Number(document.getElementById('nd-count').value);
    var cause = document.getElementById('nd-cause').value || 'その他';
    var weight = ''; // 重量測定は行わない。既存APIの引数位置だけ保持する。
    var memo = document.getElementById('nd-memo').value.trim();

    if (!sowNo) return;
    if (!dateStr) { App.toast('記録日を入力してください'); return; }
    if (!Number.isInteger(count) || count <= 0) { App.toast('頭数を入力してください'); return; }
    var item = Nursing.validateEntryCycle(sowNo, farrowDate, dateStr);
    if (!item || !Nursing.validateLossCount(item, count, '死亡')) return;
    if (!await OfflineSync.enqueueDurably('recordNursingEvent', [sowNo, farrowDate, dateStr, '死亡', count, cause, weight, memo], { applyLocal: function() {
    Nursing.applyDeathLocal(sowNo, dateStr, count, cause, memo, farrowDate);
    if (typeof Farrowing !== 'undefined' && Farrowing.accidentList) {
      Farrowing.accidentList.unshift({ sowNo: sowNo, date: dateStr, count: count, cause: cause, weightKg: weight, memo: memo });
    }
    } })) return;
    App.hideModal('nursing-death-modal');
    App.toast('哺乳死亡（' + count + '頭・' + cause + '）を記録しました');
  },

  // === 21日齢離乳記録モーダル（母豚ステータス非連動） ===
  recordedWeaning: function(sowNo) {
    var item = Nursing.findItem(sowNo);
    if (!item) return null;
    if (item.weaning) return item.weaning;
    // 別画面で先に保存された同じ分娩周期の離乳も、開いたままの入力画面から再登録しない。
    var snapshot = typeof App.readSnapshot === 'function' ? App.readSnapshot() : null;
    var saved = snapshot && snapshot.nursingList || [];
    for (var i = 0; i < saved.length; i++) {
      if (String(saved[i].sowNo) === String(sowNo) && saved[i].farrowDate === item.farrowDate && saved[i].weaning) return saved[i].weaning;
    }
    return null;
  },

  openWeaningModal: function(sowNo) {
    if (Nursing.recordedWeaning(sowNo)) {
      App.toast('この分娩の離乳は登録済みです。修正は母豚の履歴から行ってください');
      return;
    }
    var it = Nursing.findItem(sowNo);
    Nursing.selectedSow = String(sowNo);
    Nursing.selectedFarrowDate = it ? (it.farrowDate || '') : '';
    document.getElementById('wean-sow-label').textContent = 'No.' + sowNo;
    App.setDateDefault('wean-date');
    document.getElementById('wean-count').value = it ? it.currentCount : '';
    document.getElementById('wean-deaths').value = it ? it.deaths : '0';
    document.getElementById('wean-memo').value = '';
    var hint = document.getElementById('wean-hint');
    if (hint) {
      if (it) {
        hint.textContent = '分娩 ' + it.farrowDate.slice(5) + '（' + it.ageDays + '日齢） / 現在推定 ' + it.currentCount + '頭 / 累計死亡 ' + it.deaths + '頭';
      } else {
        hint.textContent = '離乳シートに独立して記録します（母豚ステータス・ペンには影響しません）';
      }
    }
    App.showModal('nursing-weaning-modal');
  },

  submitWeaning: async function() {
    var sowNo = Nursing.selectedSow;
    var farrowDate = Nursing.selectedFarrowDate;
    var dateStr = document.getElementById('wean-date').value;
    var countVal = document.getElementById('wean-count').value;
    var weaned = Number(countVal);
    var deaths = Number(document.getElementById('wean-deaths').value || 0);
    var memo = document.getElementById('wean-memo').value.trim();

    if (!sowNo) return;
    if (Nursing.recordedWeaning(sowNo)) {
      App.toast('この分娩の離乳は登録済みです。修正は母豚の履歴から行ってください');
      return;
    }
    if (!dateStr) { App.toast('離乳日を入力してください'); return; }
    if (!Nursing.validateEntryCycle(sowNo, farrowDate, dateStr)) return;
    if (countVal === '' || !Number.isInteger(weaned) || weaned < 0) {
      App.toast('離乳頭数を入力してください');
      return;
    }
    if (!Number.isInteger(deaths) || deaths < 0) { App.toast('死亡数を確認してください'); return; }


    if (!await OfflineSync.enqueueDurably('recordNursingWeaning', [sowNo, dateStr, weaned, deaths, memo, farrowDate], {
      applyLocal: function() {
        Nursing.applyWeaningLocal(sowNo, dateStr, weaned, deaths, memo, farrowDate);
      },
      onSuccess: function() {
        if (typeof SowCard !== 'undefined') SowCard.refreshIfVisible(sowNo);
      }
    })) return;
    App.hideModal('nursing-weaning-modal');
    App.toast('離乳を記録しました（' + weaned + '頭・ステータス変更なし）');
  },

  // === 母豚マスター（生年月日登録・編集）モーダル ===
  sowMasterReadOnlyMessage: '母豚情報は連携元のスプレッドシートで編集してください',

  updateSowMasterAvailability: function() {
    var readOnly = App.sowMasterReadOnly === true;
    document.querySelectorAll('.btn-register-sm').forEach(function(button) {
      button.textContent = readOnly ? '母豚情報の編集先' : '＋母豚登録';
      button.title = readOnly ? Nursing.sowMasterReadOnlyMessage : '';
    });
    document.querySelectorAll('#sow-master-modal input, #sow-master-modal .submit-btn').forEach(function(input) { input.disabled = readOnly; });
    var note = document.querySelector && document.querySelector('#sow-master-modal .modal-note');
    if (note) note.textContent = readOnly ? Nursing.sowMasterReadOnlyMessage : '母豚番号をキーに「母豚記録」シートへ登録・更新します。';
  },

  canEditSowMaster: function() {
    var saved = App.readSnapshot ? App.readSnapshot() : null;
    if (saved && saved.sowMasterReadOnly === true) App.sowMasterReadOnly = true;
    if (App.sowMasterReadOnly !== true) return true;
    Nursing.updateSowMasterAvailability();
    App.toast(Nursing.sowMasterReadOnlyMessage);
    return false;
  },

  openSowMasterModal: function(preset) {
    if (!Nursing.canEditSowMaster()) return;
    preset = preset || {};
    var sowEl = document.getElementById('sm-sow-no');
    sowEl.value = preset.sowNo || '';
    sowEl.readOnly = !!preset.lockSowNo;
    var birth = String(preset.birthDate || '').replace(/\(推定\)$/, '').trim();
    document.getElementById('sm-birth-date').value = /^\d{4}-\d{2}-\d{2}$/.test(birth) ? birth : '';
    document.getElementById('sm-ear-tag').value = preset.earTag || '';
    document.getElementById('sm-parity').value = preset.introductionParity || '';
    document.getElementById('sm-title').textContent = preset.sowNo ? ('母豚マスター編集 No.' + preset.sowNo) : '母豚登録・生年月日マスター';
    App.showModal('sow-master-modal');
  },

  submitSowMaster: async function() {
    if (!Nursing.canEditSowMaster()) return;
    var sowNo = (document.getElementById('sm-sow-no').value || '').trim();
    var birthDate = document.getElementById('sm-birth-date').value;
    var earTag = (document.getElementById('sm-ear-tag').value || '').trim();
    var parity = (document.getElementById('sm-parity').value || '').trim();

    if (!sowNo) { App.toast('母豚番号を入力してください'); return; }
    if (!birthDate && !earTag && !parity) { App.toast('生年月日または耳刻Noを入力してください'); return; }


    if (!await OfflineSync.enqueueDurably('upsertSowMaster', [sowNo, birthDate, earTag, parity], {
      applyLocal: function() {
    var card = SowCard.loadCached(sowNo);
    if (card) {
      var baseline = JSON.parse(JSON.stringify(card));
      if (birthDate) card.info.birthDate = birthDate;
      if (earTag) card.info.earTag = earTag;
      if (parity) card.info.introductionParity = parity;
      SowCard.saveCached(sowNo, card, baseline);
      if (App.currentPage === 'sowcard') SowCard.render(SowCard.loadCached(sowNo));
    }
      },
      onSuccess: function() {
        if (typeof SowCard !== 'undefined') SowCard.refreshIfVisible(sowNo);
      }
    })) return;
    App.hideModal('sow-master-modal');
    App.toast('No.' + sowNo + ' の母豚マスターを保存しました');
  }
};
