/**
 * 哺乳・群編成・里子・死亡・離乳（母豚ステータス非連動）・母豚生年月日マスターAPI
 */

var NURSING_SHEET_NAME = '哺乳群編成';
var NURSING_HEADERS = [
  '母豚No', '分娩日', '記録日', '種別', '頭数', 'サイズ区分', '原因', '体重kg', 'メモ', '里子移動ID'
];
var NURSING_WINDOW_DAYS = 45;

function accidentDeathEvent_(row, columns, date, count) {
  var weight = namedValue_(row, columns, 'weight');
  return {
    date: date, kind: '死亡', deathSource: 'accident', count: count, sizeClass: '',
    cause: String(namedValue_(row, columns, 'cause') || '').trim(),
    weightKg: weight === '' || weight == null ? '' : Number(weight),
    memo: String(namedValue_(row, columns, 'memo') || '').trim()
  };
}

// 旧ほ育事故には日付・頭数しかない。列がある場合は空白も照合し、他の端末での変更を検出する。
function sameDeathDetails_(left, right, columns) {
  return ((columns && !columns.cause) || left.cause === right.cause) &&
    ((columns && !columns.weight) || left.weightKg === right.weightKg) &&
    ((columns && !columns.memo) || left.memo === right.memo);
}

/** 母豚・分娩・死亡日・頭数ごとに、明細の一致する行を先に対応付ける。訂正時は曖昧な場合に拒否。 */
function pairDeathEvents_(group, columns, strict) {
  var unpaired = group.accidents.slice();
  var pairs = group.nursing.map(function(event) {
    function matches(acc) { return sameDeathDetails_(event, acc, columns); }
    var index = unpaired.findIndex(matches);
    if (strict && group.accidents.filter(matches).length > (index < 0 ? 0 : 1)) {
      throw new Error('同じ死亡記録が複数あります。哺乳群編成・ほ育事故を確認してください');
    }
    return { nursing: event, accident: index < 0 ? null : unpaired.splice(index, 1)[0] };
  });
  // 一覧では詳細が食い違っても二重加算せず、訂正時に照合して止める。
  pairs.forEach(function(pair) {
    if (pair.accident || !unpaired.length) return;
    if (strict) throw new Error('死亡記録の内容が一致しません。哺乳群編成・ほ育事故を確認してください');
    pair.accident = unpaired.shift();
  });
  unpaired.forEach(function(acc) { pairs.push({ nursing: null, accident: acc }); });
  return pairs;
}

function ensureNursingSheet_(ss) {
  var sheet = ss.getSheetByName(NURSING_SHEET_NAME);
  if (!sheet) {
    markQueuedMutation_();
    sheet = ss.insertSheet(NURSING_SHEET_NAME);
    markQueuedMutation_();
    sheet.getRange(1, 1, 1, NURSING_HEADERS.length).setValues([NURSING_HEADERS]);
    sheet.getRange(1, 1, 1, NURSING_HEADERS.length)
      .setFontWeight('bold').setBackground('#0d904f').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
    sheet.getRange('B2:C').setNumberFormat('yyyy/mm/dd');
  }
  return sheet;
}

function ensureSowMasterSheet_(ss) {
  var sheet = ss.getSheetByName('母豚記録');
  if (!sheet) {
    markQueuedMutation_();
    sheet = ss.insertSheet('母豚記録');
    markQueuedMutation_();
    sheet.getRange(1, 1, 1, 4).setValues([['母豚番号', '耳刻No', '生年月日', '導入産次']]);
    sheet.getRange(1, 1, 1, 4)
      .setFontWeight('bold').setBackground('#1a73e8').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
    sheet.getRange('C2:C').setNumberFormat('yyyy/mm/dd');
  }
  return sheet;
}

/**
 * 直近45日以内に分娩した母豚の哺乳・群編成・離乳サマリー一覧を構築
 */
function buildNursingList_(ss, currentRows) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);

  // 母豚No → 現在ペン・エリア・廃用フラグ
  var penMap = {};
  var retiredMap = {};
  for (var i = 0; i < currentRows.length; i++) {
    var r = currentRows[i];
    if (!r || !r.sowNo) continue;
    penMap[r.sowNo] = { penNo: r.penNo || '', area: r.area || '' };
    if (isRetiredStatus_(r.matingStatus)) retiredMap[r.sowNo] = true;
  }
  // Retired sows are removed from the current-status index, so consult source statuses too.
  var breedingData = getSheetData(ss, '繁殖管理'), latestStatuses = Object.create(null);
  for (var b = 1; b < breedingData.length; b++) {
    var sourceRow = breedingData[b], sourceSow = normalizeSowNo(sourceRow[1]), sourceStatus = String(sourceRow[4] || '');
    if (!sourceSow || !sourceStatus || !(sourceRow[0] instanceof Date)) continue;
    if (!latestStatuses[sourceSow] || shouldReplaceStatus_(latestStatuses[sourceSow], sourceStatus, sourceRow[0])) {
      latestStatuses[sourceSow] = { date: sourceRow[0], status: sourceStatus };
    }
  }
  Object.keys(latestStatuses).forEach(function(sowNo) {
    if (isRetiredStatus_(latestStatuses[sowNo].status)) retiredMap[sowNo] = true;
  });

  // 分娩シート末尾から直近45日以内の最新分娩を抽出
  var farrowData = getSheetDataTail(ss, '分娩', 400);
  var latestBySow = {};
  for (var f = 1; f < farrowData.length; f++) {
    var row = farrowData[f];
    var sn = normalizeSowNo(row[0]);
    if (!sn || retiredMap[sn]) continue;
    var fd = row[1];
    if (!(fd instanceof Date)) continue;
    var fds = toDateString(fd);
    var ageDays = daysSince_(fds, today);
    if (ageDays < 0 || ageDays > NURSING_WINDOW_DAYS) continue;
    if (!latestBySow[sn] || fds >= latestBySow[sn].farrowDate) {
      var totalBorn = Number(row[2]) || 0;
      var stillBorn = Number(row[3]) || 0;
      var liveBorn = Math.max(0, totalBorn - stillBorn);
      latestBySow[sn] = {
        sowNo: sn,
        penNo: (penMap[sn] && penMap[sn].penNo) || '未登録',
        area: (penMap[sn] && penMap[sn].area) || '',
        farrowDate: fds,
        ageDays: ageDays,
        totalBorn: totalBorn,
        stillBorn: stillBorn,
        liveBorn: liveBorn,
        groupCount: null,
        sizeClass: '',
        groupDate: '',
        groupMemo: '',
        fosterIn: 0,
        fosterOut: 0,
        deaths: 0,
        currentCount: liveBorn,
        events: [],
        weaning: null
      };
    }
  }

  var sowKeys = Object.keys(latestBySow);
  if (sowKeys.length === 0) return [];

  // 哺乳群編成シートを読み込み
  var nursingSheet = ss.getSheetByName(NURSING_SHEET_NAME);
  var recordedDeathKeys = Object.create(null);
  if (nursingSheet && nursingSheet.getLastRow() > 1) {
    var nData = getSheetDataTail(ss, NURSING_SHEET_NAME, 1000);
    for (var n = 1; n < nData.length; n++) {
      var nr = nData[n];
      var nSow = normalizeSowNo(nr[0]);
      var item = latestBySow[nSow];
      if (!item) continue;
      var nFarrow = nr[1] instanceof Date ? toDateString(nr[1]) : String(nr[1] || '').trim();
      var nDate = nr[2] instanceof Date ? toDateString(nr[2]) : String(nr[2] || '').trim();
      // 分娩日が指定されていて今回の分娩と違う場合はスキップ
      if (nFarrow && nFarrow !== item.farrowDate) continue;
      // 分娩日空欄でも記録日が今回分娩日より前ならスキップ
      if (!nFarrow && nDate && nDate < item.farrowDate) continue;

      var kind = String(nr[3] || '').trim();
      var cnt = Number(nr[4]) || 0;
      var sizeCls = String(nr[5] || '').trim();
      var cause = String(nr[6] || '').trim();
      var weight = nr[7] !== '' && nr[7] !== undefined ? Number(nr[7]) : '';
      var memo = String(nr[8] || '').trim();

      if (kind === '群編成') {
        item.groupCount = cnt;
        item.sizeClass = sizeCls;
        item.groupDate = nDate;
        item.groupMemo = memo;
      } else if (kind === '里子入') {
        item.fosterIn += cnt;
      } else if (kind === '里子出') {
        item.fosterOut += cnt;
      } else if (kind === '死亡') {
        item.deaths += cnt;
      }

      var event = {
        date: nDate,
        kind: kind,
        count: cnt,
        sizeClass: sizeCls,
        cause: cause,
        weightKg: weight,
        memo: memo
      };
      if (kind === '死亡') {
        event.deathSource = 'nursing';
        var key = nSow + '|' + nDate + '|' + cnt;
        if (!recordedDeathKeys[key]) recordedDeathKeys[key] = { item: item, nursing: [], accidents: [] };
        recordedDeathKeys[key].nursing.push(event);
      }
      if ((kind === '里子出' || kind === '里子入') && nData[0][9] === NURSING_HEADERS[9] && nr[9]) {
        event.transferId = String(nr[9]);
      }
      item.events.push(event);
    }
  }

  // 既存の「ほ育事故」シートにのみ登録された死亡も合算（重複分は除く）
  var accSheet = ss.getSheetByName('ほ育事故');
  if (accSheet && accSheet.getLastRow() > 1) {
    var accData = getSheetDataTail(ss, 'ほ育事故', 400);
    var accidentColumns = namedColumns_(accData[0] || [], ACCIDENT_FIELDS);
    for (var a = 1; a < accData.length; a++) {
      var ar = accData[a];
      var aSow = normalizeSowNo(ar[0]);
      var item = latestBySow[aSow];
      if (!item) continue;
      var aDate = ar[1] instanceof Date ? toDateString(ar[1]) : String(ar[1] || '').trim();
      if (!aDate || aDate < item.farrowDate) continue;
      var aCnt = Number(ar[2]) || 0;
      if (aCnt <= 0) continue;
      var dk = aSow + '|' + aDate + '|' + aCnt;
      var accident = accidentDeathEvent_(ar, accidentColumns, aDate, aCnt);
      if (recordedDeathKeys[dk]) recordedDeathKeys[dk].accidents.push(accident);
      else {
        item.deaths += aCnt;
        item.events.push(accident);
      }
    }
    // 同日・同頭数の別件が先に並んでいても、原因・体重・メモが一致する方から対応付ける。
    Object.keys(recordedDeathKeys).forEach(function(key) {
      var group = recordedDeathKeys[key];
      pairDeathEvents_(group, accidentColumns, false).forEach(function(pair) {
        if (!pair.accident) return;
        if (pair.nursing) pair.nursing.deathSource = 'both';
        else {
          group.item.deaths += pair.accident.count;
          group.item.events.push(pair.accident);
        }
      });
    });
  }

  // 離乳シートから今回分娩以降の離乳記録を取得
  var weanSheet = ss.getSheetByName('離乳');
  if (weanSheet && weanSheet.getLastRow() > 1) {
    var wData = getSheetDataTail(ss, '離乳', 300);
    var weaningColumns = namedColumns_(wData[0] || [], { memo: ['メモ', '備考'] });
    for (var w = 1; w < wData.length; w++) {
      var wr = wData[w];
      var wSow = normalizeSowNo(wr[0]);
      var item = latestBySow[wSow];
      if (!item) continue;
      var wDate = wr[1] instanceof Date ? toDateString(wr[1]) : String(wr[1] || '').trim();
      if (!wDate || wDate < item.farrowDate) continue;
      item.weaning = {
        date: wDate,
        weaned: Number(wr[2]) || 0,
        deaths: Number(wr[3]) || 0,
        memo: String(namedValue_(wr, weaningColumns, 'memo') || '').trim()
      };
      if (wr[3] === '' || wr[3] == null) item.weaning.deathsBlank = true;
    }
  }

  var list = [];
  for (var k = 0; k < sowKeys.length; k++) {
    var it = latestBySow[sowKeys[k]];
    var base = it.groupCount !== null ? it.groupCount : it.liveBorn;
    it.currentCount = Math.max(0, base + it.fosterIn - it.fosterOut - it.deaths);
    // 直近12件に加え、訂正対象の死亡と哺乳中の里子移動は履歴に残す。
    it.events.sort(function(a, b) { return (b.date || '').localeCompare(a.date || ''); });
    if (it.events.length > 12) {
      it.events = it.events.filter(function(ev, index) {
        return index < 12 || ev.kind === '死亡' || (!it.weaning && it.area === '分娩舎' &&
          (ev.transferId || (/^里子[出入]$/.test(ev.kind) && /^移動[元先]：\d+（No\./.test(ev.memo))));
      });
    }
    list.push(it);
  }

  // 日齢降順（21日齢に近い・離乳時期の母豚が上）、同日ならペン順
  list.sort(function(a, b) {
    if (b.ageDays !== a.ageDays) return b.ageDays - a.ageDays;
    return sortByPen_(a, b);
  });
  return list;
}

/**
 * 群編成（初期保育頭数・サイズ区分）を記録
 * 初期3〜4日の調整中は何度でも登録でき、最新行が現在の群編成として反映される
 */
function recordNursingGroup(sowNo, farrowDateStr, dateStr, count, sizeClass, memo, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var input = parseNursingInput_(sowNo, farrowDateStr, dateStr, count, 0);
    var sn = input.sowNo, fd = input.farrowDate, rd = input.date, cnt = input.count;
    var ss = getSpreadsheet();
    validateNursingCycle_(ss, input);
    var sheet = ensureNursingSheet_(ss);
    var sizeNorm = (sizeClass === '大' || sizeClass === '中' || sizeClass === '小') ? sizeClass : '';
    markQueuedMutation_();
    sheet.appendRow([sn, fd, rd, '群編成', cnt, sizeNorm, '', '', String(memo || '').trim()]);
    invalidateInitialCache_();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 哺乳中のイベント（里子入 / 里子出 / 死亡）を記録
 * 死亡の場合は既存の「ほ育事故」シートにも同時追記して集計と連動させる
 */
function recordNursingEvent(sowNo, farrowDateStr, dateStr, eventType, count, cause, weightKg, memo, authToken) {
  requireAuth_(authToken);
  var allowed = { '里子入': true, '里子出': true, '死亡': true };
  if (!allowed[eventType]) return { success: false, error: '種別が不正です' };

  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var input = parseNursingInput_(sowNo, farrowDateStr, dateStr, count, 1);
    var sn = input.sowNo, fd = input.farrowDate, rd = input.date, cnt = input.count;
    var ss = getSpreadsheet();
    validateNursingCycle_(ss, input);

    if (eventType === '死亡' || eventType === '里子出') validateNursingCountAvailable_(ss, input, eventType);

    var causeNorm = eventType === '死亡' ? (normalizeDeathCause_(cause) || 'その他') : '';
    var weight = (eventType === '死亡' && weightKg !== '' && weightKg !== undefined && weightKg !== null)
      ? Number(weightKg) : '';
    if (isNaN(weight)) weight = '';
    var memoStr = String(memo || '').trim();
    var sheet = ensureNursingSheet_(ss);

    markQueuedMutation_();

    sheet.appendRow([sn, fd, rd, eventType, cnt, '', causeNorm, weight, memoStr]);

    if (eventType === '死亡') {
      var accSheet = ss.getSheetByName('ほ育事故');
      if (!accSheet) { markQueuedMutation_(); accSheet = ss.insertSheet('ほ育事故'); }
      var accidentColumns = ensureAccidentAnalysisHeaders_(accSheet);
      appendNamedRecord_(accSheet, [sn, rd, cnt], accidentColumns, { cause: causeNorm, weight: weight, memo: memoStr });
    }

    invalidateInitialCache_();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  } finally {
    lock.releaseLock();
  }
}

/** シートから得た値を使って新規・訂正・削除を同じルールで検証する。同期受付のロック内で実行。 */
function saveFosterTransfer_(ss, operation) {
  var change = operation.type === 'changeFosterTransfer';
  var args = operation.args;
  var previous = change ? parseFosterTransfer_(args[1], args[0]) : null;
  var replacement = change ? args[2] : args;
  var next = replacement && parseFosterTransfer_(replacement, operation.id);
  var sheet = ss.getSheetByName(NURSING_SHEET_NAME);
  var data = sheet ? sheet.getDataRange().getValues() : [];
  var addHeader = sheet && validateFosterColumns_(sheet, data);
  if (data.some(function(row) { return row[9] === operation.id; })) {
    throw new Error('同じ里子移動IDが使われています。記録を確認してください');
  }
  var row = previous ? findFosterPair_(data, previous) : 0;
  var existingWidth = addHeader ? 9 : NURSING_HEADERS.length;
  if (previous && rangeHasFormula_(sheet.getRange(row, 1, 2, existingWidth))) {
    throw new Error('里子の記録に数式があります。台帳を確認してください');
  }

  // 圏外保存中の移動・離乳等に備え、関係する2～3頭を同じ原簿の読み取りで確認する。
  var today = new Date();
  var pens = getSheetData(ss, 'ペンマスタ'), areas = Object.create(null);
  for (var p = 1; p < pens.length; p++) areas[normalizePenNo(pens[p][0])] = pens[p][1];
  var source = parseBreedingData_(getSheetData(ss, '繁殖管理'), areas);
  var current = [], targetPens = [(previous || next).fromPen];
  if (previous) targetPens.push(previous.toPen);
  if (next) targetPens.push(next.toPen);
  Object.keys(source.latestPen).forEach(function(sn) {
    var pen = source.latestPen[sn];
    if (targetPens.indexOf(pen.penNo) >= 0 && !isRetiredSow_(source.latestStatus, sn)) {
      current.push({ sowNo: sn, penNo: pen.penNo, area: pen.area, latestMoveDate: toDateString(pen.date) });
    }
  });
  var index = ss.getSheetByName(CURRENT_STATUS_SHEET);
  var indexed = index && index.getLastRow() > 1 ? getCurrentStatusRows_(ss) : null;
  var matings = getSheetData(ss, '種付'), births = getSheetData(ss, '分娩');
  var weaningSheet = ss.getSheetByName('離乳'), weanings = weaningSheet.getDataRange().getValues();
  var cycles = Object.create(null);
  function checkMother(input, penNo) {
    validateFosterLocation_(current, input, penNo);
    if (indexed) validateFosterLocation_(indexed, input, penNo);
    // 移動日の照合は訂正前後の両方で、同じ分娩周期の原簿確認は1回だけ。
    if (cycles[input.sowNo] && cycles[input.sowNo].date === toDateString(input.farrowDate)) return;
    var cycle = nursingCycleForDate_(ss, input, births);
    var latestMating = toDateString(latestDateForSow_(matings, 0, 1, input.sowNo));
    if (cycle.duplicate || cycle.nextDate || latestMating >= cycle.date || daysSince_(cycle.date, today) > NURSING_WINDOW_DAYS) {
      throw new Error('No.' + input.sowNo + ' の最新の分娩記録を確認してください');
    }
    if (findNursingWeaningInCycle_(weaningSheet, input.sowNo, cycle, weanings)) {
      throw new Error('No.' + input.sowNo + ' は離乳済みです。哺乳中の母豚を確認してください');
    }
    cycles[input.sowNo] = cycle;
  }
  [previous, next].forEach(function(pair) {
    if (!pair) return;
    checkMother(pair.from, pair.fromPen);
    checkMother(pair.to, pair.toPen);
  });

  var accidents = getSheetData(ss, 'ほ育事故');
  if (previous) {
    // 取り消しだけを先に検証すると、元の里子入の後に死亡等があった場合に有効な訂正も止まる。
    // 配列上で2行を置き換え、訂正後の頭数が各日末に負にならないか検証する。
    data[row - 1] = next ? next.rows[0] : [];
    data[row] = next ? next.rows[1] : [];
    var since = next && next.date < previous.date ? next.date : previous.date;
    Object.keys(cycles).forEach(function(sn) {
      nursingBalance_(sn, cycles[sn], data, accidents, since);
    });
  } else {
    var available = nursingBalance_(next.from.sowNo, cycles[next.from.sowNo], data, accidents);
    checkNursingLoss_(next.from.count, available, '里子出');
  }

  if (!sheet) sheet = ensureNursingSheet_(ss);
  if (!previous) row = sheet.getLastRow() + 1;
  markQueuedMutation_();
  try {
    if (next && addHeader) {
      if (typeof sheet.getMaxColumns === 'function' && sheet.getMaxColumns() < 10) sheet.insertColumnAfter(9);
      sheet.getRange(1, 10).setValue(NURSING_HEADERS[9]);
    }
    if (!previous && typeof sheet.getMaxRows === 'function') {
      var capacity = sheet.getMaxRows();
      if (capacity < row + 1) sheet.insertRowsAfter(capacity, row + 1 - capacity);
    }
    // 行ごと消すと他の列の数式を巻き込む。操作IDの先頭ゼロも保持する。
    var range = sheet.getRange(row, 1, 2, next ? NURSING_HEADERS.length : existingWidth);
    if (next) {
      if (/^\d+$/.test(operation.id)) sheet.getRange(row, 10, 2, 1).setNumberFormat('@');
      range.setValues(next.rows);
    } else {
      range.clearContent();
    }
  } finally {
    invalidateInitialCache_();
  }
  return { success: true };
}

function parseFosterTransfer_(args, id) {
  var from = parseNursingInput_(args[0], args[1], args[6], args[7], 1);
  var to = parseNursingInput_(args[3], args[4], args[6], args[7], 1);
  if (args[6] > toDateString(new Date())) throw new Error('里子の記録日は今日以前の日付を指定してください');
  var memo = args[8].trim(), suffix = memo ? '　' + memo : '';
  return {
    from: from, to: to, fromPen: args[2], toPen: args[5], date: args[6], id: id,
    rows: [
      [from.sowNo, from.farrowDate, from.date, '里子出', from.count, '', '', '', '移動先：' + args[5] + '（No.' + to.sowNo + '）' + suffix, id],
      [to.sowNo, to.farrowDate, to.date, '里子入', to.count, '', '', '', '移動元：' + args[2] + '（No.' + from.sowNo + '）' + suffix, id]
    ]
  };
}

function rangeHasFormula_(range) {
  return range.getFormulas().some(function(row) { return row.some(function(formula) { return !!formula; }); });
}

/** 既存行の訂正専用。数式や他用途の列を含めず、同期ロック内で全範囲を検証してから書く。 */
function nursingChanges_(changes, postWrite) {
  var ranges = changes.map(function(change) {
    var range = change.sheet.getRange(change.row, change.column, 1, change.before.length);
    if (rangeHasFormula_(range)) throw new Error('訂正先に数式があります。台帳を確認してください');
    var actual = range.getValues()[0];
    if (change.before.some(function(value, i) {
      return value instanceof Date ? !(actual[i] instanceof Date) || actual[i].getTime() !== value.getTime() : actual[i] !== value;
    })) throw new Error('記録が変更されました。最新の履歴を確認してください');
    return range;
  });
  if (!ranges.length) return;
  function write(range, values) {
    if (values === null) range.clearContent();
    else range.setValues([values.map(function(value) {
      // スプレッドシートがメモを数式として解釈しないようにする（復元時も同じ）。
      return typeof value === 'string' && value.charAt(0) === '=' ? "'" + value : value;
    })]);
  }
  markQueuedMutation_();
  var attempted = 0;
  try {
    for (var i = 0; i < ranges.length; i++) {
      attempted = i + 1;
      write(ranges[i], changes[i].after);
    }
    if (postWrite) postWrite();
    SpreadsheetApp.flush();
  } catch (error) {
    // 書込み後に例外が出る場合もあるため、失敗した範囲も含めて逆順に戻す。
    var failed = false;
    while (attempted > 0) {
      var index = --attempted;
      try { write(ranges[index], changes[index].before); } catch (rollbackError) { failed = true; }
    }
    try { SpreadsheetApp.flush(); } catch (flushError) { failed = true; }
    if (failed) throw new Error('訂正が中断され、復元を確認できません。再入力前に台帳を確認してください');
    throw error;
  }
}

// 同じ日・頭数の別件は、両台帳で原因・体重・メモまで一意に識別できる場合だけ訂正できる。
function findDeathPair_(rows, accidents, columns, sn, birth, record, source) {
  var group = { nursing: [], accidents: [] };
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (normalizeSowNo(row[0]) !== sn || String(row[3] || '').trim() !== '死亡' ||
        Number(row[4]) !== record.count || toDateString(row[2]) !== record.date) continue;
    if (row[1] && toDateString(row[1]) !== birth) continue;
    group.nursing.push({
      index: i, cause: String(row[6] || '').trim(),
      weightKg: row[7] === '' || row[7] == null ? '' : Number(row[7]), memo: String(row[8] || '').trim()
    });
  }
  for (var a = 1; a < accidents.length; a++) {
    var ar = accidents[a];
    if (normalizeSowNo(ar[0]) !== sn || Number(ar[2]) !== record.count || toDateString(ar[1]) !== record.date) continue;
    var accident = accidentDeathEvent_(ar, columns, record.date, record.count);
    accident.index = a;
    group.accidents.push(accident);
  }
  var found = pairDeathEvents_(group, columns, true).filter(function(pair) {
    pair.source = pair.nursing ? (pair.accident ? 'both' : 'nursing') : 'accident';
    return (!source || source === pair.source) && sameDeathDetails_(pair.nursing || pair.accident, record);
  });
  if (found.length !== 1) {
    throw new Error('死亡記録が変更されたか、同じ記録が複数あります。最新の履歴を確認してください');
  }
  return found[0];
}

// 台帳の対象列だけを連続範囲にまとめる。削除時も行を詰めず、無関係な列と数式を保持する。
function planDeathRow_(changes, sheet, rows, index, fields, remove) {
  var original = rows[index], updated = original.slice(), range;
  Object.keys(fields).map(Number).sort(function(a, b) { return a - b; }).forEach(function(column) {
    var value = original[column - 1] === undefined ? '' : original[column - 1];
    if (!remove && (value === fields[column] ||
        (fields[column] instanceof Date && toDateString(value) === toDateString(fields[column])))) return;
    if (!range || column !== range.column + range.before.length) {
      range = { sheet: sheet, row: index + 1, column: column, before: [], after: remove ? null : [] };
      changes.push(range);
    }
    range.before.push(value);
    if (!remove) range.after.push(fields[column]);
    updated[column - 1] = remove ? '' : fields[column];
  });
  rows[index] = updated;
}

function planDeathAccident_(changes, sheet, rows, index, columns, next, date) {
  var header = rows[0], fields = next ? { 2: date, 3: next.count } : { 1: '', 2: '', 3: '' };
  if (!/^母豚(No|番号)$/.test(header[0]) || header[1] !== '日付' || header[2] !== '頭数') {
    throw new Error('ほ育事故の列の並びを確認してください');
  }
  var values = next && { cause: next.cause, weight: next.weightKg, memo: next.memo };
  var keys = Object.keys(ACCIDENT_FIELDS);
  var expand = next && keys.some(function(key) { return !columns[key] && values[key] !== ''; });
  var newHeaders = {}, last = header.length;
  keys.forEach(function(key) {
    var names = ACCIDENT_FIELDS[key];
    if ((columns[key] && columns[key] <= 3) ||
        header.filter(function(name) { return names.indexOf(String(name).trim()) >= 0; }).length > 1) {
      throw new Error('ほ育事故の詳細列を確認してください');
    }
    // 既存の体重は読み取り専用。別項目の訂正で単位や書式、数式を上書きしない。
    if (next && key === 'weight' && columns[key]) return;
    if (expand && !columns[key]) {
      columns[key] = ++last;
      newHeaders[last] = names[0];
    }
    if (columns[key]) fields[columns[key]] = next ? values[key] : '';
  });
  if (expand) planDeathRow_(changes, sheet, rows, 0, newHeaders, false);
  planDeathRow_(changes, sheet, rows, index, fields, !next);
}

/** 同期処理のロック内で、死亡の両台帳と離乳時に集計した死亡頭数をまとめて訂正・削除する。 */
function changeNursingDeath_(ss, operation) {
  var args = operation.args, previous = args[2], next = args[3];
  var input = parseNursingInput_(args[0], args[1], previous.date, previous.count, 1);
  var sn = input.sowNo, today = toDateString(new Date());
  var replacement = next && parseNursingInput_(sn, args[1], next.date, next.count, 1);
  // 誤って未来日や離乳後に登録した記録自体は取り消せる。訂正後の日付には認めない。
  if (!input.farrowDate || (next && next.date > today)) {
    throw new Error('分娩日と死亡日を確認してください');
  }
  if (next && (next.weightKg !== previous.weightKg ||
      (next.cause !== previous.cause && next.cause && DEATH_CAUSE_OPTIONS.indexOf(next.cause) < 0))) {
    throw new Error('死亡原因・体重を確認してください');
  }
  var cycle = nursingCycleForDate_(ss, input);
  if (cycle.duplicate || cycle.nextDate) throw new Error('最新の分娩記録を確認してください');
  var weaning = findUniqueNursingWeaning_(ss, sn, cycle);
  if (weaning && next && next.date > weaning.date) {
    throw new Error('死亡日が離乳日より後です。日付を確認してください');
  }
  var sheet = ss.getSheetByName(NURSING_SHEET_NAME), accidentSheet = ss.getSheetByName('ほ育事故');
  var rows = sheet ? sheet.getDataRange().getValues() : [];
  var accidents = accidentSheet ? accidentSheet.getDataRange().getValues() : [];
  var columns = namedColumns_(accidents[0] || [], ACCIDENT_FIELDS);
  var pair = findDeathPair_(rows, accidents, columns, sn, cycle.date, previous, previous.deathSource);
  var before = {}, after = {}, changes = [];
  nursingBalance_(sn, cycle, rows, accidents, '', before);
  if (pair.nursing) {
    var index = pair.nursing.index;
    if (NURSING_HEADERS.slice(0, 9).some(function(name, i) {
      return rows[0][i] !== name && !(i === 0 && rows[0][i] === '母豚番号');
    }) || (rows[0][9] === NURSING_HEADERS[9] && rows[index][9])) {
      throw new Error('哺乳群編成の列と死亡記録を確認してください');
    }
    var fields = next ? { 3: replacement.date, 5: next.count, 7: next.cause, 9: next.memo } :
      { 1: '', 2: '', 3: '', 4: '', 5: '', 6: '', 7: '', 8: '', 9: '' };
    planDeathRow_(changes, sheet, rows, index, fields, !next);
  }
  if (pair.accident) {
    planDeathAccident_(changes, accidentSheet, accidents, pair.accident.index, columns, next, replacement && replacement.date);
  }
  // 更新後の内容で別件に紛れないこと、全ての関連日で頭数が成立することを実データへの書込み前に確認。
  if (next) findDeathPair_(rows, accidents, columns, sn, cycle.date, next, pair.source);
  var since = next && next.date < previous.date ? next.date : previous.date;
  var remaining = nursingBalance_(sn, cycle, rows, accidents, since, after);
  var delta = (next ? next.count : 0) - previous.count;
  if (before.deaths + delta !== after.deaths) throw new Error('死亡記録の重複を確認してください');
  if (weaning) {
    if (!Number.isSafeInteger(weaning.weaned) || weaning.weaned < 0 || remaining < weaning.weaned ||
        (!weaning.deathsBlank && weaning.deaths !== before.deaths)) {
      throw new Error('死亡記録と離乳時の頭数が合いません。離乳台帳を確認してください');
    }
    // D列が未集計の古い記録には補完しない。実際の離乳頭数や予測列も変更しない。
    if (delta && !weaning.deathsBlank) {
      changes.push({ sheet: weaning.sheet, row: weaning.row, column: 4, before: [weaning.values[3]], after: [after.deaths] });
    }
  }
  try {
    nursingChanges_(changes);
  } finally {
    invalidateInitialCache_();
    if (weaning && delta && !weaning.deathsBlank) invalidateSowHistory_();
  }
  return { success: true };
}

// 旧台帳のJ列が空の場合だけ、初回登録・訂正時にID列を追加する。
function validateFosterColumns_(sheet, data) {
  var header = data[0] || [];
  [0, 1, 2, 3, 4, 8].forEach(function(column) {
    var name = String(header[column] || '').trim(), expected = NURSING_HEADERS.indexOf(name);
    if (!name || (expected >= 0 && expected !== column)) throw new Error('哺乳群編成の列の並びを確認してください');
  });
  if (header[9] === NURSING_HEADERS[9]) return false;
  var hasColumn = typeof sheet.getMaxColumns !== 'function' || sheet.getMaxColumns() >= 10;
  if (data.some(function(row) { return row[9] !== undefined && row[9] !== ''; }) ||
      (hasColumn && rangeHasFormula_(sheet.getRange(1, 10, data.length, 1)))) {
    throw new Error('哺乳群編成のJ列が使用中です。列の並びを確認してください');
  }
  return true;
}

// 版IDが変わったものは上書きしない。旧版は両行がそれぞれ一意かつ隣接する場合だけ訂正可能。
function findFosterPair_(data, previous) {
  function same(row, expected) {
    return normalizeSowNo(row[0]) === expected[0] && row[3] === expected[3] &&
      row[4] === expected[4] && row[5] === '' && row[6] === '' && row[7] === '' &&
      row[8] === expected[8] && toDateString(row[1]) === toDateString(expected[1]) &&
      toDateString(row[2]) === previous.date;
  }
  var outgoing = [], incoming = [], matches = 0;
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    if ((row[9] === undefined ? '' : row[9]) !== previous.id) continue;
    matches++;
    if (same(row, previous.rows[0])) outgoing.push(i + 1);
    if (same(row, previous.rows[1])) incoming.push(i + 1);
  }
  if ((previous.id && matches !== 2) || outgoing.length !== 1 || incoming.length !== 1 || incoming[0] !== outgoing[0] + 1) {
    throw new Error('里子出と里子入の組み合わせを特定できません。一覧を更新して記録を確認してください');
  }
  return outgoing[0];
}

function validateFosterLocation_(rows, input, penNo) {
  // 同じ母豚の重複行、同じペンの別の母豚も誤登録の原因となる。
  var matches = rows.filter(function(row) { return row.sowNo === input.sowNo || row.penNo === penNo; });
  var row = matches[0];
  if (matches.length !== 1 || row.sowNo !== input.sowNo || row.penNo !== penNo ||
      row.area !== '分娩舎' || isRetiredStatus_(row.matingStatus)) {
    throw new Error('ペン' + penNo + ' と母豚No.' + input.sowNo + ' の現在の組み合わせを確認してください');
  }
  var farrowDate = toDateString(input.farrowDate);
  if ((row.latestFarrowingDate && row.latestFarrowingDate !== farrowDate) || row.latestMatingDate >= farrowDate) {
    throw new Error('No.' + input.sowNo + ' の分娩周期が変わっています。最新の分娩日を確認してください');
  }
  if (row.latestMoveDate > toDateString(input.date)) {
    throw new Error('No.' + input.sowNo + ' のペン移動日以降の里子記録日を指定してください');
  }
}

/**
 * 21日齢時の離乳記録（離乳シートへ独立記録・母豚ステータス非連動）
 * 繁殖管理シート・母豚現在状況シートには一切触れない
 */
function recordNursingWeaning(sowNo, dateStr, weanedCount, deathCount, memo, authToken, farrowDateStr) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var input = parseNursingInput_(sowNo, farrowDateStr || '', dateStr, weanedCount, 0);
    var deaths = parseEditableRecordCount_(deathCount, '死亡頭数', 0);
    var ss = getSpreadsheet(), sheet = ss.getSheetByName('離乳');
    var cycle = nursingCycleForDate_(ss, input);
    var memoStr = String(memo || '').trim();
    var previous = findNursingWeaningInCycle_(sheet, input.sowNo, cycle);
    if (previous) {
      if (previous.date === toDateString(input.date) && previous.weaned === input.count && previous.deaths === deaths && previous.memo === memoStr) {
        return { success: true, alreadyRecorded: true };
      }
      throw new Error('この分娩の離乳は登録済みです。母豚の履歴で内容を確認してください');
    }
    if (!sheet) {
      markQueuedMutation_(); sheet = ss.insertSheet('離乳');
      sheet.getRange(1, 1, 1, 4).setValues([['母豚番号', '離乳日', '離乳頭数', 'ほ育中の死亡頭数']]);
    }
    var columns = memoStr ? ensureNamedColumns_(sheet, { memo: ['メモ', '備考'] }) : {};
    appendNamedRecord_(sheet, [input.sowNo, input.date, input.count, deaths], columns, memoStr ? { memo: memoStr } : {});
    markSowHistoryDirty_(); invalidateInitialCache_();
    return { success: true };
  } catch (e) { return { success: false, error: e.message }; }
  finally { lock.releaseLock(); }
}

function parseNursingInput_(sowNo, farrowDateStr, dateStr, count, minimum) {
  var sn = normalizeSowNo(sowNo);
  if (!sn) throw new Error('母豚Noを確認してください');
  var date = parseEditableRecordDate_(dateStr, '記録日');
  var farrowDate = farrowDateStr ? parseEditableRecordDate_(farrowDateStr, '分娩日') : '';
  if (farrowDate && date < farrowDate) throw new Error('記録日は分娩日以降を指定してください');
  return { sowNo: sn, date: date, farrowDate: farrowDate, count: parseEditableRecordCount_(count, '頭数', minimum) };
}

/** A delayed offline write must still refer to the recorded birth cycle for its event date. */
function validateNursingCycle_(ss, input) {
  if (!input.farrowDate) throw new Error('対象の分娩日を確認してください');
  nursingCycleForDate_(ss, input);
}

/** Old queued weanings have no cycle argument; resolve their actual event date without changing them. */
function nursingCycleForDate_(ss, input, birthRows) {
  var requested = input.farrowDate ? toDateString(input.farrowDate) : '', eventDate = toDateString(input.date);
  var rows = birthRows || getSheetData(ss, '分娩');
  var latest = '', next = '', birth = null, duplicate = false;
  for (var i = 1; i < rows.length; i++) {
    if (normalizeSowNo(rows[i][0]) !== input.sowNo) continue;
    var date = toDateString(rows[i][1]);
    if (!date) continue;
    if (date <= eventDate && date >= latest) { duplicate = date === latest; latest = date; birth = rows[i]; }
    if (date > eventDate && (!next || date < next)) next = date;
  }
  if (!latest) throw new Error('記録日以前の分娩記録が見つかりません。分娩日と記録日を確認してください');
  if (requested && latest !== requested) throw new Error('対象の分娩記録が変更されたか、別の分娩周期です。分娩日と記録日を確認してください');
  return { date: latest, nextDate: next, duplicate: duplicate, liveBorn: Math.max(0, (Number(birth[2]) || 0) - (Number(birth[3]) || 0)) };
}

function findNursingWeaningInCycle_(sheet, sowNo, cycle, weaningRows) {
  if (!sheet) return null;
  var rows = weaningRows || sheet.getDataRange().getValues();
  var columns = namedColumns_(rows[0] || [], { memo: ['メモ', '備考'] });
  for (var i = rows.length - 1; i >= 1; i--) {
    if (normalizeSowNo(rows[i][0]) !== sowNo) continue;
    var date = toDateString(rows[i][1]);
    if (date < cycle.date || (cycle.nextDate && date >= cycle.nextDate)) continue;
    return { date: date, weaned: Number(rows[i][2]) || 0, deaths: Number(rows[i][3]) || 0, memo: String(namedValue_(rows[i], columns, 'memo') || '').trim() };
  }
  return null;
}

/** Validate losses from the complete birth cycle, including legacy accidents, before either sheet is written. */
function validateNursingCountAvailable_(ss, input, eventType) {
  var cycle = nursingCycleForDate_(ss, input);
  var available = nursingBalance_(input.sowNo, cycle, getSheetData(ss, NURSING_SHEET_NAME), getSheetData(ss, 'ほ育事故'));
  checkNursingLoss_(input.count, available, eventType);
  return available;
}

function checkNursingLoss_(count, available, eventType) {
  if (count > available) throw new Error(eventType + '頭数が記録上の残り' + available + '頭を超えています。群編成・里子・死亡の記録を確認してください');
}

function nursingBalance_(sowNo, cycle, rows, accidents, since, summary) {
  var base = cycle.liveBorn, groupDate = '', pairedDeaths = {}, change = 0, deaths = 0;
  var daily = since ? Object.create(null) : null;
  function adjust(date, amount) {
    change += amount;
    if (daily) daily[date] = (daily[date] || 0) + amount;
  }
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (normalizeSowNo(row[0]) !== sowNo) continue;
    var farrow = toDateString(row[1]), date = toDateString(row[2]);
    if (farrow ? farrow !== cycle.date : (!date || date < cycle.date || (cycle.nextDate && date >= cycle.nextDate))) continue;
    var count = Number(row[4]) || 0, kind = String(row[3] || '');
    if (kind === '群編成') {
      base = count;
      // 一覧の現在頭数は最新の群編成を起点とし、同じ分娩周期すべての入出・死亡を加減する。
      groupDate = date;
    } else if (kind === '里子入') adjust(date, count);
    else if (kind === '里子出') adjust(date, -count);
    else if (kind === '死亡') {
      adjust(date, -count);
      deaths += count;
      var key = date + '|' + count;
      pairedDeaths[key] = (pairedDeaths[key] || 0) + 1;
    }
  }
  for (var a = 1; a < accidents.length; a++) {
    var accident = accidents[a];
    if (normalizeSowNo(accident[0]) !== sowNo) continue;
    var accidentDate = toDateString(accident[1]);
    if (accidentDate < cycle.date || (cycle.nextDate && accidentDate >= cycle.nextDate)) continue;
    var accidentCount = Number(accident[2]) || 0, accidentKey = accidentDate + '|' + accidentCount;
    if (pairedDeaths[accidentKey] > 0) pairedDeaths[accidentKey]--;
    else {
      adjust(accidentDate, -accidentCount);
      deaths += accidentCount;
    }
  }
  if (daily) {
    var remaining = base;
    if (groupDate > since) since = groupDate;
    // 取り消しによって元の移動日の行が消えた場合も、その日末の頭数を確認。
    daily[since] = daily[since] || 0;
    Object.keys(daily).sort().forEach(function(date) {
      remaining += daily[date];
      if (date >= since && remaining < 0) throw new Error('No.' + sowNo + ' の' + date + 'の頭数がマイナスになります。里子・死亡の記録を確認してください');
    });
  }
  if (summary) summary.deaths = deaths;
  return Math.max(0, base + change);
}

/**
 * 母豚の生年月日マスター（母豚記録シート）を登録・更新
 * 母豚番号をキーにして、既存行があれば更新、無ければ追記
 */
function upsertSowMaster(sowNo, birthDateStr, earTag, introductionParity, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var result = saveSowMasterRecords_([{ sowNo: sowNo, birthDate: birthDateStr, earTag: earTag, introductionParity: introductionParity }]);
    return { success: true, updated: result.updated > 0 };
  } catch (e) { return { success: false, error: e.message }; }
  finally { lock.releaseLock(); }
}

/**
 * 母豚マスター一括登録（種豚会社の書類写真読み取り後のバッチ登録用）
 * records: [{ sowNo, birthDate, earTag, introductionParity }, ...]
 */
function batchUpsertSowMaster(records, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(15000);
    return saveSowMasterRecords_(records);
  } catch (e) { return { success: false, error: e.message }; }
  finally { lock.releaseLock(); }
}

function saveSowMasterRecords_(records) {
  if (!Array.isArray(records) || !records.length) throw new Error('登録データを確認してください');
  var normalized = Object.create(null);
  records.forEach(function(record) {
    var sn = normalizeSowNo(record && record.sowNo);
    if (!sn) throw new Error('母豚番号を入力してください');
    var values = normalized[sn] || (normalized[sn] = [sn, '', '', '']);
    if (record.earTag !== undefined && String(record.earTag).trim()) values[1] = String(record.earTag).trim();
    if (record.birthDate) values[2] = parseEditableRecordDate_(record.birthDate, '生年月日');
    if (record.introductionParity !== undefined && record.introductionParity !== null && record.introductionParity !== '') values[3] = parseEditableRecordCount_(record.introductionParity, '導入産次', 0);
  });
  var ss = getSpreadsheet();
  if (isSowMasterReadOnly_(ss)) throw new Error('母豚記録は数式で参照・計算されています。生産データ_吉備養豚の原本で編集し、内容を確認してください');
  var sheet = ensureSowMasterSheet_(ss), data = sheet.getDataRange().getValues();
  var columns = sowMasterColumns_(data[0] || []), rowBySow = Object.create(null);
  for (var i = 1; i < data.length; i++) {
    var id = normalizeSowNo(data[i][columns[0]]);
    if (id && !rowBySow[id]) rowBySow[id] = i + 1;
  }
  var added = 0, updated = 0;
  Object.keys(normalized).forEach(function(id) {
    var existing = rowBySow[id], row = existing || sheet.getLastRow() + 1, values = normalized[id];
    if (existing) updated++; else added++;
    markQueuedMutation_();
    for (var c = 0; c < columns.length; c++) {
      if (c === 0 || values[c] !== '') sheet.getRange(row, columns[c] + 1).setValue(values[c]);
    }
    rowBySow[id] = row;
  });
  invalidateSowHistory_(); invalidateInitialCache_();
  return { success: true, added: added, updated: updated };
}

/** Formula-backed masters are edited at their source; never overwrite an imported array result. */
function isSowMasterReadOnly_(ss) {
  var sheet = ss.getSheetByName('母豚記録');
  if (!sheet) return false;
  var formulas = sheet.getDataRange().getFormulas();
  return formulas.some(function(row) { return row.some(function(formula) { return !!formula; }); });
}
