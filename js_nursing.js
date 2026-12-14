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
  fosterEdit: null,
  historyEdit: null,
  historySaving: false,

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
    item.events.unshift({ date: dateStr, kind: '死亡', deathSource: farrowDate ? 'both' : 'accident',
      count: count, sizeClass: '', cause: cause || '', weightKg: '', memo: memo || '' });
    item.events.sort(function(a, b) { return (b.date || '').localeCompare(a.date || ''); });
    item.events = Nursing.recentEvents(item.events);
    Nursing.render();
  },

  applyWeaningLocal: function(sowNo, dateStr, weaned, deaths, memo, farrowDate) {
    var item = Nursing.findItem(sowNo);
    if (!item || !dateStr || dateStr < item.farrowDate || (farrowDate && farrowDate !== item.farrowDate)) return;
    item.weaning = { date: dateStr, weaned: weaned, deaths: deaths, memo: memo || '' };
    if (!farrowDate && !deaths) item.weaning.deathsBlank = true;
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

  // 里子の相手側の記録が直近12件から押し出されても、照合できるようにする。
  recentEvents: function(events) {
    return events.filter(function(ev, index) {
      return index < 12 || ev.kind === '死亡' || ev.transferId || (/^里子[出入]$/.test(ev.kind) && /^移動[元先]：\d+（No\./.test(ev.memo));
    });
  },

  eventLine: function(item, index) {
    var ev = item.events[index];
    var label = (ev.date || '').slice(5) + ' ' + ev.kind + ' ' + ev.count + '頭';
    if (ev.kind === '群編成' && ev.sizeClass) label += '(' + ev.sizeClass + ')';
    else if (ev.cause) label += ' ' + ev.cause;
    if (ev.memo) label += '・' + ev.memo;
    if (ev.kind === '死亡') return Nursing.historyButton(item, index, label);
    if ((ev.kind === '里子出' || ev.kind === '里子入') &&
        (ev.transferId || /^移動[元先]：\d+（No\./.test(ev.memo))) {
      return '<button type="button" class="nursing-event-edit" data-sow="' + Nursing.esc(item.sowNo) +
        '" onclick="Nursing.openFosterEdit(this.dataset.sow,' + index + ')"><span>' +
        Nursing.esc(label) + '</span><b>修正・削除</b></button>';
    }
    return '<div class="nursing-event-line">' + Nursing.esc(label) + '</div>';
  },

  showMoreEvents: function(details) {
    if (!details.open || details.lastElementChild.innerHTML) return;
    var item = Nursing.findItem(details.dataset.sow);
    if (!item || !item.events) return;
    var html = '';
    for (var j = 4; j < item.events.length; j++) html += Nursing.eventLine(item, j);
    details.lastElementChild.innerHTML = html;
  },

  historyButton: function(item, index, label) {
    var death = index >= 0;
    return '<button type="button" class="nursing-history-button nursing-' + (death ? 'death' : 'weaning') +
      '-edit" data-sow="' + Nursing.esc(item.sowNo) + '" onclick="Nursing.openRecordEdit(this.dataset.sow,\'' +
      (death ? '死亡' : '離乳') + '\',' + index + ')"><span>' + Nursing.esc(label) + '</span><b>修正・削除</b></button>';
  },

  // 表示を開いたときだけ履歴を組み立てる。哺乳中の一覧・件数に離乳済みを含めない。
  renderWeaned: function() {
    var panel = document.getElementById('nursing-weaned');
    if (!panel) return;
    panel.hidden = !Nursing.list.some(function(it) { return it.weaning; });
    if (!panel.open || panel.hidden) return;
    var search = document.getElementById('nursing-search');
    var query = (search && search.value || '').trim();
    var html = '';
    Nursing.list.filter(function(it) {
      return it.weaning && (!query || String(it.sowNo).includes(query) || String(Nursing.currentLocation(it).penNo).includes(query));
    }).sort(function(a, b) { return b.weaning.date.localeCompare(a.weaning.date); }).forEach(function(it) {
      var w = it.weaning;
      html += '<div class="card"><div class="nursing-history-title"><b>No.' + Nursing.esc(it.sowNo) +
        '</b><small>分娩 ' + Nursing.esc(it.farrowDate) + '</small></div>';
      html += Nursing.historyButton(it, -1, w.date.slice(5) + ' 離乳 ' + w.weaned + '頭' +
        (w.deathsBlank ? '' : '・死亡 ' + w.deaths + '頭') + (w.memo ? '・' + w.memo : ''));
      (it.events || []).forEach(function(ev, i) {
        if (ev.kind === '死亡') html += Nursing.eventLine(it, i);
      });
      html += '</div>';
    });
    document.getElementById('nursing-weaned-list').innerHTML = html || '<p>該当する離乳記録がありません</p>';
  },

  render: function() {
    Nursing.updateSubTabBadge();
    Nursing.renderWeaned();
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
        for (var j = 0; j < limit; j++) html += Nursing.eventLine(it, j);
        if (it.events.length > limit) {
          html += '<details data-sow="' + Nursing.esc(it.sowNo) + '" ontoggle="Nursing.showMoreEvents(this)">' +
            '<summary>以前の履歴（' + (it.events.length - limit) + '件）</summary><div></div></details>';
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

  // 履歴の位置は並べ替えで変わるため、保存前に元の値をもう一度照合する。
  deathValues: function(ev) {
    var record = { date: ev.date, count: Number(ev.count), cause: ev.cause || '',
      weightKg: ev.weightKg == null ? '' : ev.weightKg, memo: ev.memo || '' };
    if (ev.deathSource) record.deathSource = ev.deathSource;
    return record;
  },

  weaningValues: function(w) {
    return w && { date: w.date, weaned: Number(w.weaned), deaths: Number(w.deaths || 0),
      memo: w.memo || '', deathsBlank: !!w.deathsBlank };
  },

  sameDeath: function(a, b) {
    return a.date === b.date && Number(a.count) === b.count && (a.cause || '') === b.cause &&
      (a.weightKg == null ? '' : a.weightKg) === b.weightKg && (a.memo || '') === b.memo;
  },

  deathIndex: function(item, record) {
    var match = -1;
    for (var i = 0; i < (item.events || []).length; i++) {
      var ev = item.events[i];
      if (ev.kind !== '死亡' || !Nursing.sameDeath(ev, record)) continue;
      if (match !== -1) return -2;
      match = i;
    }
    return match;
  },

  historyText: function(death, rec) {
    return rec.date + '　' + (death ? '死亡 ' + rec.count + '頭 ' + rec.cause :
      '離乳 ' + rec.weaned + '頭・死亡 ' + (rec.deathsBlank ? '未記録' : rec.deaths + '頭')) +
      (rec.memo ? '　' + rec.memo : '');
  },

  openRecordEdit: function(sowNo, kind, index, deleting) {
    if (Nursing.historySaving) return;
    var item = Nursing.findItem(sowNo), death = kind === '死亡';
    var row = item && (death ? (item.events || [])[index] : item.weaning);
    if (!row || (death && row.kind !== kind)) return App.toast('履歴を更新してもう一度お試しください');
    var previous = death ? Nursing.deathValues(row) : Nursing.weaningValues(row);
    Nursing.historyEdit = {
      sowNo: String(sowNo), birth: item.farrowDate, death: death, previous: previous,
      weaning: Nursing.weaningValues(item.weaning), deaths: item.deaths, remaining: item.currentCount,
      area: Nursing.currentLocation(item).area
    };
    document.getElementById('nh-title').textContent = 'No.' + sowNo + '　' + kind + '記録';
    document.getElementById('nh-original').textContent = '分娩 ' + item.farrowDate + '\n' + Nursing.historyText(death, previous);
    document.getElementById('nh-date-label').textContent = kind + '日';
    document.getElementById('nh-count-label').textContent = kind + '頭数';
    var date = document.getElementById('nh-date');
    date.min = item.farrowDate;
    date.max = death && item.weaning && item.weaning.date < App.today() ? item.weaning.date : App.today();
    date.value = previous.date;
    var count = document.getElementById('nh-count');
    count.min = death ? 1 : 0;
    count.value = death ? previous.count : previous.weaned;
    document.getElementById('nh-cause-group').hidden = !death;
    document.getElementById('nh-deaths-group').hidden = death;
    if (death) {
      var cause = document.getElementById('nh-cause');
      cause.innerHTML = '<option value="">未記録</option>' + document.getElementById('nd-cause').innerHTML;
      cause.value = previous.cause;
      if (cause.selectedIndex < 0) cause.add(new Option(previous.cause, previous.cause, true, true));
    } else document.getElementById('nh-deaths').value = previous.deathsBlank ? '' : previous.deaths;
    document.getElementById('nh-memo').value = previous.memo;
    Nursing.setHistoryDelete(!!deleting);
    App.showModal('nursing-history-modal');
  },

  closeHistory: function() {
    if (Nursing.historySaving) return;
    Nursing.historyEdit = null;
    App.hideModal('nursing-history-modal');
  },

  setHistoryDelete: function(deleting) {
    var edit = Nursing.historyEdit;
    if (!edit || Nursing.historySaving) return;
    edit.deleting = deleting;
    document.getElementById('nh-modify').setAttribute('aria-pressed', String(!deleting));
    document.getElementById('nh-delete').setAttribute('aria-pressed', String(deleting));
    document.getElementById('nh-fields').hidden = deleting;
    var button = document.getElementById('nh-submit');
    button.textContent = (edit.death ? '死亡' : '離乳') + '記録を' + (deleting ? '削除' : '修正') + 'する';
    button.classList.toggle('delete', deleting);
    Nursing.previewHistory();
  },

  readReplacement: function(edit) {
    if (edit.deleting) return null;
    var date = document.getElementById('nh-date').value;
    var count = document.getElementById('nh-count').value;
    var n = count === '' ? NaN : Number(count);
    var memo = document.getElementById('nh-memo').value.trim();
    if (edit.death) return Object.assign({}, edit.previous, {
      date: date, count: n, memo: memo, cause: document.getElementById('nh-cause').value
    });
    var deaths = document.getElementById('nh-deaths');
    return { date: date, weaned: n, deaths: deaths.validity.badInput ? NaN : Number(deaths.value),
      memo: memo, deathsBlank: deaths.value === '' };
  },

  historyError: function(edit, next) {
    var item = Nursing.findItem(edit.sowNo), prev = edit.previous, w = edit.weaning;
    var stale = '元の記録が変わっています。履歴を開き直してください';
    if (!item || item.farrowDate !== edit.birth || item.deaths !== edit.deaths || item.currentCount !== edit.remaining ||
        Nursing.currentLocation(item).area !== edit.area ||
        JSON.stringify(Nursing.weaningValues(item.weaning)) !== JSON.stringify(w)) return stale;
    if (next) {
      if (!next.date || next.date < edit.birth || next.date > App.today()) return '分娩日から今日までの日付を指定してください';
      if (/^\s*=/.test(next.memo)) return 'メモの先頭に「=」は使えません';
    }
    if (edit.death) {
      var index = Nursing.deathIndex(item, prev);
      if (index === -2) return '同じ死亡記録が複数あります。台帳で対象をご確認ください';
      if (index < 0 || item.events[index].deathSource !== prev.deathSource) return stale;
      if (next) {
        if (!Number.isSafeInteger(next.count) || next.count < 1) return '死亡頭数は1頭以上の整数を入力してください';
        if (w && next.date > w.date) return '死亡日は離乳日以前を指定してください';
        if (item.events.some(function(ev, i) { return i !== index && ev.kind === '死亡' && Nursing.sameDeath(ev, next); }))
          return '同じ死亡記録がすでにあります';
      }
      var remaining = edit.remaining + prev.count - (next ? next.count : 0);
      if (remaining < 0 || item.deaths < prev.count) return '哺乳頭数を超えています。元の頭数を確認してください';
      if (w && remaining < w.weaned) return '訂正後の頭数が離乳頭数を下回ります。離乳記録を確認してください';
      if (w && !w.deathsBlank && w.deaths !== item.deaths) return '離乳時の死亡累計と履歴が一致しません。離乳記録を確認してください';
    } else if (next) {
      if (!Number.isSafeInteger(next.weaned) || next.weaned < 0 || !Number.isSafeInteger(next.deaths) || next.deaths < 0)
        return '離乳・死亡頭数は0以上の整数を入力してください';
      if (prev.date !== next.date && (item.events || []).some(function(ev) {
        return /^(死亡|里子入|里子出)$/.test(ev.kind) && ev.date > next.date;
      })) return '離乳日より後に里子・死亡の記録があります';
    }
    return '';
  },

  previewHistory: function() {
    var edit = Nursing.historyEdit;
    if (!edit) return;
    var next = Nursing.readReplacement(edit), prev = edit.previous;
    var error = Nursing.historyError(edit, next);
    var changed = JSON.stringify(prev) !== JSON.stringify(next);
    var summary = '';
    if (edit.death) {
      var delta = (next ? next.count : 0) - prev.count;
      summary = '死亡累計 ' + edit.deaths + ' → ' + (edit.deaths + delta) + '頭';
      if (!edit.weaning) summary += '　哺乳中 ' + edit.remaining + ' → ' + (edit.remaining - delta) + '頭';
      else if (delta) summary += edit.weaning.deathsBlank ? '\n離乳時の死亡欄は空欄のままです' : '\n離乳記録の死亡累計も更新します';
    } else if (!next) {
      summary = '母豚のペンと移動記録は残ります。\n' + (edit.area === '分娩舎' ?
        '哺乳中の一覧に戻ります。' : '分娩舎にいないため、哺乳中の一覧には戻りません。');
    } else {
      summary = '離乳 ' + prev.weaned + ' → ' + next.weaned + '頭';
      if (prev.date !== next.date) summary += '\n同時に登録した離乳移動がある場合、移動日も修正します。';
      if (next.weaned > edit.remaining) summary += '\n推定哺乳頭数（' + edit.remaining + '頭）を超えています。実際の頭数をご確認ください。';
    }
    var preview = document.getElementById('nh-preview');
    preview.textContent = error || (changed ? summary : '修正したい項目を変更してください');
    preview.classList.toggle('error', !!error);
    document.getElementById('nh-submit').disabled = !!error || !changed || Nursing.historySaving;
    return !error && changed ? { next: next, summary: summary } : null;
  },

  updateWeaningCard: function(sowNo, before, after) {
    if (!before || typeof SowCard === 'undefined' || !SowCard.loadCached) return;
    var card = SowCard.loadCached(sowNo);
    if (!card || !card.timeline) return;
    var rows = card.timeline.filter(function(ev) { return ev.event === '離乳' && ev.date === before.date; });
    if (rows.length !== 1 || Number(rows[0]._weaned) !== before.weaned || Number(rows[0]._deaths || 0) !== before.deaths) return;
    var baseline = JSON.parse(JSON.stringify(card));
    if (after) {
      Object.assign(rows[0], { date: after.date, _weaned: after.weaned, _deaths: after.deaths,
        detail: '離乳頭数:' + after.weaned + ' 死亡:' + (after.deathsBlank ? '未記録' : after.deaths) });
    } else card.timeline.splice(card.timeline.indexOf(rows[0]), 1);
    var moves = card.timeline.filter(function(ev) {
      return ev.event === '繁殖管理' && ev.date === before.date && ev._status === '離乳' && ev._penNo && !ev._bt;
    });
    if (moves.length === 1) {
      if (after) {
        moves[0].date = after.date;
        if (card.latestMoveDate === before.date) card.latestMoveDate = after.date;
      } else {
        moves[0]._status = '';
        moves[0].detail = 'Pen ' + moves[0]._penNo;
      }
    }
    SowCard.saveCached(sowNo, card, baseline);
    if (App.currentPage === 'sowcard' && SowCard.currentData && String(SowCard.currentData.info.sowNo) === sowNo)
      SowCard.render(SowCard.loadCached(sowNo));
  },

  applyHistory: function(edit, next) {
    var item = Nursing.findItem(edit.sowNo), prev = edit.previous;
    if (edit.death) {
      var index = Nursing.deathIndex(item, prev);
      if (next) Object.assign(item.events[index], next);
      else item.events.splice(index, 1);
      item.events.sort(function(a, b) { return b.date.localeCompare(a.date); });
      var delta = (next ? next.count : 0) - prev.count;
      item.deaths += delta;
      item.currentCount -= delta;
      if (delta && item.weaning && !item.weaning.deathsBlank) item.weaning.deaths += delta;
      if (typeof Farrowing !== 'undefined' && Farrowing.accidentList && prev.deathSource !== 'nursing') {
        var accidents = Farrowing.accidentList;
        var hits = accidents.filter(function(a) { return String(a.sowNo) === edit.sowNo && Nursing.sameDeath(a, prev); });
        if (hits.length === 1) {
          if (next) Object.assign(hits[0], { date: next.date, cause: next.cause, count: next.count, memo: next.memo });
          else accidents.splice(accidents.indexOf(hits[0]), 1);
          accidents.sort(function(a, b) { return b.date.localeCompare(a.date); });
        }
      }
    } else item.weaning = next;
    Nursing.render();
    if (App.currentPage === 'farrowing' && typeof Farrowing !== 'undefined' && Farrowing.renderAccidents) Farrowing.renderAccidents();
    if (!edit.death || (edit.weaning && edit.weaning.deaths !== item.weaning.deaths))
      Nursing.updateWeaningCard(edit.sowNo, edit.weaning, item.weaning);
  },

  submitHistory: async function() {
    var edit = Nursing.historyEdit;
    if (!edit || Nursing.historySaving) return;
    var plan = Nursing.previewHistory();
    if (!plan) return;
    var action = (edit.death ? '死亡' : '離乳') + '記録を' + (plan.next ? '修正' : '削除');
    var message = 'No.' + edit.sowNo + ' の' + action + 'しますか？\n' + Nursing.historyText(edit.death, edit.previous) +
      (plan.next ? '\n→ ' + Nursing.historyText(edit.death, plan.next) : '') + '\n' + plan.summary;
    if (!App.confirmAction(message)) return;
    Nursing.historySaving = true;
    document.getElementById('nh-submit').disabled = true;
    try {
      var saved = await OfflineSync.enqueueDurably(edit.death ? 'changeNursingDeath' : 'changeNursingWeaning',
        [edit.sowNo, edit.birth, edit.previous, plan.next], {
          validateLocal: function() {
            var error = Nursing.historyError(edit, plan.next);
            if (error) App.toast(error);
            return !error;
          },
          applyLocal: function() { Nursing.applyHistory(edit, plan.next); },
          onSuccess: function() { if (typeof SowCard !== 'undefined') SowCard.refreshIfVisible(edit.sowNo); }
        });
      if (!saved) return;
      Nursing.historyEdit = null;
      App.hideModal('nursing-history-modal');
      App.toast('No.' + edit.sowNo + ' の' + action + 'しました');
    } finally {
      Nursing.historySaving = false;
      if (Nursing.historyEdit) Nursing.previewHistory();
    }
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

  // 旧版はIDがない。移動の向き・日付・頭数・相手のペンと母豚・メモまで両方で一致した1組だけを扱う。
  fosterEventMatches: function(edit) {
    var p = edit.previous;
    var suffix = p[8] ? '　' + p[8] : '';
    function find(offset, kind, prefix) {
      var item = Nursing.findItem(p[offset]);
      if (!item || item.weaning || item.farrowDate !== p[offset + 1]) return null;
      var matches = (item.events || []).filter(function(ev) {
        if (edit.id) return ev.transferId === edit.id;
        return !ev.transferId && ev.kind === kind && ev.date === p[6] && ev.count === p[7] && ev.memo === prefix + suffix;
      });
      var ev = matches[0];
      return matches.length === 1 && ev.kind === kind && ev.date === p[6] && ev.count === p[7] &&
        ev.memo === prefix + suffix ? ev : null;
    }
    var out = find(0, '里子出', '移動先：' + p[5] + '（No.' + p[3] + '）');
    var into = find(3, '里子入', '移動元：' + p[2] + '（No.' + p[0] + '）');
    return out && into ? [out, into] : null;
  },

  openFosterEdit: function(sowNo, index) {
    if (Nursing.fosterSaving) return;
    Nursing.fosterEdit = null;
    var item = Nursing.findItem(sowNo);
    var ev = item && item.events && item.events[index];
    var pens = Nursing.collectFosterPens();
    var own = item && pens[Nursing.currentLocation(item).penNo];
    var match = ev && /^移動(先|元)：(\d+)（No\.([^）]+)）(?:　([\s\S]*))?$/.exec(ev.memo);
    var peer = match && pens[match[2]];
    var outgoing = ev && ev.kind === '里子出';
    if (!own || own.sowNo !== String(sowNo) || !peer || own === peer || peer.sowNo !== match[3] ||
        (outgoing ? match[1] !== '先' : ev.kind !== '里子入' || match[1] !== '元') ||
        !Number.isInteger(ev.count) || ev.count <= 0) {
      App.toast('両方の母豚とペンを確認できません。最新の哺乳状況を確認してください');
      return;
    }
    var from = outgoing ? own : peer, to = outgoing ? peer : own;
    var edit = { id: ev.transferId || '', deleting: false, previous: [
      from.sowNo, from.farrowDate, from.pen, to.sowNo, to.farrowDate, to.pen, ev.date, ev.count, match[4] || ''
    ] };
    // 旧版から持ち越した送信待ちは、同期後に初めて台帳側のIDが分かる。
    if (!edit.id && (OfflineSync.needsRefresh || (OfflineSync.queue || []).some(function(op) {
      return op.type === 'recordFosterTransfer' && JSON.stringify(op.args) === JSON.stringify(edit.previous);
    }))) {
      App.toast('以前の里子記録を同期し、一覧を更新してから開いてください');
      return;
    }
    if (!Nursing.fosterEventMatches(edit) || ev.date < from.moveDate || ev.date < to.moveDate) {
      App.toast('対応する里子出・里子入を1組に特定できません。台帳を確認してください');
      return;
    }
    Nursing.openFosterModal(from.sowNo, edit, pens);
  },

  closeFoster: function() {
    if (Nursing.fosterSaving) return;
    Nursing.fosterEdit = null;
    Nursing.selectedFosterPen = '';
    App.hideModal('nursing-foster-modal');
  },

  openFosterModal: function(sowNo, edit, pens) {
    if (Nursing.fosterSaving) return;
    var it = Nursing.findItem(sowNo);
    if (!it) return;
    Nursing.fosterEdit = edit || null;
    Nursing.selectedSow = String(sowNo);
    Nursing.selectedFarrowDate = it.farrowDate;
    Nursing.fosterPens = pens || Nursing.collectFosterPens();
    Nursing.fosterOwnPen = String(Nursing.currentLocation(it).penNo || '');
    document.getElementById('nf-create').hidden = !!edit;
    document.getElementById('nf-edit').hidden = !edit;
    document.getElementById('nf-title').textContent = edit ? '里子の修正・削除' : '里子記録';
    document.getElementById('nf-sow-label').textContent = edit ? '' : 'No.' + sowNo + '（' + Nursing.fosterOwnPen + '）';
    var p = edit && edit.previous;
    if (edit) {
      document.getElementById('nf-original').innerHTML = Nursing.esc(p[6] + '　' + p[7] + '頭') + '<br>' +
        Nursing.esc(p[2] + '・No.' + p[0] + ' → ' + p[5] + '・No.' + p[3]) +
        (p[8] ? '<small>' + Nursing.esc(p[8]) + '</small>' : '');
      document.getElementById('nf-date').value = p[6];
    } else App.setDateDefault('nf-date');
    if (App.today) document.getElementById('nf-date').max = App.today();
    document.getElementById('nf-memo').value = edit ? p[8] : '';
    document.getElementById('nf-count').value = '';
    Nursing.selectedFosterType = '';
    Nursing.selectFosterType('里子出');
    if (edit) {
      Nursing.selectFosterPen(p[5]);
      document.getElementById('nf-count').value = p[7];
    }
    Nursing.toggleFosterDelete(false);
    var toast = document.getElementById('toast');
    if (toast && toast.classList && toast.classList.remove) toast.classList.remove('show');
    App.showModal('nursing-foster-modal');
    document.getElementById('nf-content').scrollTop = 0;
  },

  toggleFosterDelete: function(deleting) {
    var edit = Nursing.fosterEdit;
    deleting = !!edit && deleting !== false;
    if (edit) {
      edit.deleting = deleting;
      document.getElementById('nf-delete').setAttribute('aria-pressed', String(deleting));
      document.getElementById('nf-modify').setAttribute('aria-pressed', String(!deleting));
      document.getElementById('nf-action-note').textContent = deleting ?
        'この移動を両方の履歴から削除し、頭数を戻します。' : '出す母豚は固定です。両方の履歴をまとめて直します。';
    }
    ['nf-pen-group', 'nf-count-group', 'nf-details'].forEach(function(id) {
      document.getElementById(id).hidden = deleting;
    });
    document.getElementById('nf-submit').className = 'submit-btn' + (deleting ? ' nf-delete-submit' : '');
    Nursing.previewFoster();
  },

  availableFosterCount: function(from) {
    return from.count + (Nursing.fosterEdit ? Nursing.fosterEdit.previous[7] : 0);
  },

  selectFosterType: function(type) {
    if (Nursing.fosterEdit && type !== '里子出') return;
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
      var enabled = own && peer && own.sowNo !== peer.sowNo && Nursing.availableFosterCount(incoming ? peer : own) > 0;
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
    if (!Nursing.fosterEdit) field.value = '';
    field.disabled = !pair;
    var available = pair ? Nursing.availableFosterCount(pair.from) : 0;
    field.max = available || '';
    var chips = '';
    // 異常な台帳値で画面が埋まらないよう、31頭以上は直接入力にも対応。
    for (var n = 1; n <= Math.min(30, available); n++) {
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
      if (!incoming && !Nursing.availableFosterCount(own)) return '出せる子豚がいません。受け入れる場合は「里子入」を選んでください';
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
    if (count > Nursing.availableFosterCount(pair.from)) return '里子出が残り' + Nursing.availableFosterCount(pair.from) + '頭を超えています';
    return '';
  },

  // 頭数は「元の移動を取り消す → 新しい移動を加える」の差分だけを適用する。
  fosterPlan: function() {
    var edit = Nursing.fosterEdit;
    var old = edit && edit.previous;
    var deleting = edit && edit.deleting;
    var pair = Nursing.fosterPair();
    var date = document.getElementById('nf-date').value;
    var count = Number(document.getElementById('nf-count').value);
    var memo = document.getElementById('nf-memo').value.trim();
    var error = deleting ? '' : Nursing.fosterInputError(pair, date, count);
    var from = old ? Nursing.fosterPens[old[2]] : pair && pair.from;
    var prior = old && Nursing.fosterPens[old[5]];
    var to = !deleting && pair && pair.to;
    var next = to ? [from.sowNo, from.farrowDate, from.pen, to.sowNo, to.farrowDate, to.pen, date, count, memo] : null;
    var rows = [];
    function add(label, sow, delta) {
      if (!sow) return;
      rows.push({ label: label, sow: sow, after: sow.count + delta });
      if (!error && sow.count + delta < 0) error = 'No.' + sow.sowNo + ' の頭数がマイナスになります。以降の里子・死亡の記録を確認してください';
    }
    var originalCount = old ? old[7] : 0;
    add('出す', from, originalCount - (to ? count : 0));
    if (prior && prior !== to) add(deleting ? '受ける' : '変更前', prior, -originalCount);
    add(prior && prior !== to ? '変更後' : '受ける', to, count - (prior === to ? originalCount : 0));
    return { edit: edit, from: from, to: to, rows: rows, next: next, error: error,
      unchanged: !!old && JSON.stringify(old) === JSON.stringify(next) };
  },

  previewFoster: function(value) {
    var field = document.getElementById('nf-count');
    if (value !== undefined) field.value = value;
    var btns = document.querySelectorAll('#nf-count-chips button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', String(Number(btns[i].dataset.count) === Number(field.value)));
    }
    var plan = Nursing.fosterPlan();
    var html = plan.rows.map(function(row) {
      var sow = row.sow;
      return '<div><span>' + row.label + '　' + sow.pen + '・No.' + Nursing.esc(sow.sowNo) +
        '</span><strong>' + sow.count + (plan.error ? '' : ' → ' + row.after) + '頭</strong></div>';
    }).join('');
    if (plan.error) html += '<span' + (plan.rows.length && field.value ? ' class="nf-warning"' : '') + '>' + Nursing.esc(plan.error) + '</span>';
    document.getElementById('nf-preview').innerHTML = html;
    var submit = document.getElementById('nf-submit');
    submit.disabled = !!plan.error || plan.unchanged || Nursing.fosterSaving;
    submit.textContent = plan.edit ? (plan.edit.deleting ? '両方の記録を削除' : '里子の移動を修正') :
      (plan.error ? '両方に登録する' : field.value + '頭の移動を両方に登録');
  },

  validateFosterPlan: function(plan) {
    var current = Nursing.collectFosterPens();
    var old = plan.edit && plan.edit.previous;
    if (old && !Nursing.fosterEventMatches(plan.edit)) {
      App.toast('元の里子記録が変わりました。一覧を更新して確認してください');
      return false;
    }
    var snapshot = typeof App.readSnapshot === 'function' ? App.readSnapshot() : null;
    var saved = snapshot && snapshot.nursingList || [];
    return plan.rows.every(function(row) {
      var sow = row.sow, now = current[sow.pen];
      var stale = saved.some(function(item) {
        return String(item.sowNo) === sow.sowNo && (item.farrowDate > sow.farrowDate ||
          (item.farrowDate === sow.farrowDate && item.weaning));
      });
      if (stale || !now || now.sowNo !== sow.sowNo || now.farrowDate !== sow.farrowDate ||
          now.count !== sow.count || now.moveDate !== sow.moveDate) {
        App.toast('ペン・母豚・頭数が変わりました。一覧を更新して選び直してください');
        return false;
      }
      return true;
    });
  },

  confirmFosterChange: function(plan) {
    var old = plan.edit.previous, next = plan.next;
    function describe(p) { return p[6] + '　No.' + p[0] + ' → No.' + p[3] + '　' + p[7] + '頭'; }
    var lines = [next ? '里子出と里子入を一緒に修正しますか？' : 'この移動を両方の履歴から削除しますか？',
      '元の記録　' + describe(old)];
    if (next) lines.push('修正後　' + describe(next));
    if (next && old[8] !== next[8]) lines.push('メモ　' + (next[8] || 'なし'));
    lines.push('');
    plan.rows.forEach(function(row) {
      lines.push(row.sow.pen + '・No.' + row.sow.sowNo + '　' + row.sow.count + ' → ' + row.after + '頭');
    });
    return App.confirmAction ? App.confirmAction(lines.join('\n')) : confirm(lines.join('\n'));
  },

  applyFosterPlan: function(plan, id) {
    var old = plan.edit && plan.edit.previous;
    var next = plan.next;
    if (old) {
      var originals = Nursing.fosterEventMatches(plan.edit);
      [0, 3].forEach(function(offset, i) {
        var item = Nursing.findItem(old[offset]);
        item.events.splice(item.events.indexOf(originals[i]), 1);
        item[i ? 'fosterIn' : 'fosterOut'] -= old[7];
      });
    }
    if (next) {
      [0, 3].forEach(function(offset, i) {
        var item = Nursing.findItem(next[offset]);
        var key = i ? 'fosterIn' : 'fosterOut';
        item[key] = (Number(item[key]) || 0) + next[7];
        var peer = i ? plan.from : plan.to;
        var memo = (i ? '移動元：' : '移動先：') + peer.pen + '（No.' + peer.sowNo + '）' + (next[8] ? '　' + next[8] : '');
        var event = { date: next[6], kind: i ? '里子入' : '里子出', count: next[7],
          sizeClass: '', cause: '', weightKg: '', memo: memo, transferId: id };
        var events = [event].concat(item.events || []).sort(function(a, b) { return (b.date || '').localeCompare(a.date || ''); });
        item.events = Nursing.recentEvents(events);
      });
    }
    plan.rows.forEach(function(row) { Nursing.findItem(row.sow.sowNo).currentCount = row.after; });
    Nursing.render();
  },

  submitFoster: async function() {
    if (Nursing.fosterSaving) return;
    var plan = Nursing.fosterPlan();
    if (plan.error) { App.toast(plan.error); return; }
    if (plan.unchanged || !Nursing.validateFosterPlan(plan)) return;
    var edit = plan.edit, next = plan.next;
    if (edit) {
      if (!Nursing.confirmFosterChange(plan)) return;
    } else {
      var dest = '移動先：' + next[5] + '（No.' + next[3] + '）';
      var repeated = (Nursing.findItem(next[0]).events || []).some(function(ev) {
        return ev.kind === '里子出' && ev.date === next[6] && Number(ev.count) === next[7] && String(ev.memo).startsWith(dest);
      });
      if (repeated && !confirm('同じ日に No.' + next[0] + ' → No.' + next[3] + ' の' + next[7] +
          '頭を記録済みです。相手にも登録されています。さらに' + next[7] + '頭を移動しますか？')) return;
    }
    Nursing.fosterSaving = true;
    document.getElementById('nf-submit').disabled = true;
    try {
      var saved = await OfflineSync.enqueueDurably(edit ? 'changeFosterTransfer' : 'recordFosterTransfer',
        edit ? [edit.id, edit.previous, next] : next, {
          validateLocal: function() { return Nursing.validateFosterPlan(plan); },
          applyLocal: function(id) { Nursing.applyFosterPlan(plan, id); }
        });
      if (!saved) return;
      Nursing.selectedFosterPen = '';
      Nursing.fosterEdit = null;
      App.hideModal('nursing-foster-modal');
      App.toast(edit ? (next ? '里子出・里子入を修正しました' : '両方の里子記録を削除しました') :
        'No.' + next[0] + ' → No.' + next[3] + '（' + next[7] + '頭）両方に記録しました');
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
