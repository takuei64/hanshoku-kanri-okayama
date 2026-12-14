/**
 * 哺乳・群編成・里子・死亡・離乳（母豚ステータス非連動）・母豚生年月日マスターAPI
 */

var NURSING_SHEET_NAME = '哺乳群編成';
var NURSING_HEADERS = [
  '母豚No', '分娩日', '記録日', '種別', '頭数', 'サイズ区分', '原因', '体重kg', 'メモ'
];
var NURSING_WINDOW_DAYS = 45;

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
  var recordedDeathKeys = {};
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
        recordedDeathKeys[nSow + '|' + nDate + '|' + cnt] = (recordedDeathKeys[nSow + '|' + nDate + '|' + cnt] || 0) + 1;
      }

      item.events.push({
        date: nDate,
        kind: kind,
        count: cnt,
        sizeClass: sizeCls,
        cause: cause,
        weightKg: weight,
        memo: memo
      });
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
      if (recordedDeathKeys[dk] > 0) {
        recordedDeathKeys[dk]--;
        continue;
      }
      item.deaths += aCnt;
      item.events.push({
        date: aDate,
        kind: '死亡',
        count: aCnt,
        sizeClass: '',
        cause: normalizeDeathCause_(namedValue_(ar, accidentColumns, 'cause')) || '',
        weightKg: namedValue_(ar, accidentColumns, 'weight') !== '' && namedValue_(ar, accidentColumns, 'weight') !== undefined ? Number(namedValue_(ar, accidentColumns, 'weight')) : '',
        memo: String(namedValue_(ar, accidentColumns, 'memo') || '').trim()
      });
    }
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
    }
  }

  var list = [];
  for (var k = 0; k < sowKeys.length; k++) {
    var it = latestBySow[sowKeys[k]];
    var base = it.groupCount !== null ? it.groupCount : it.liveBorn;
    it.currentCount = Math.max(0, base + it.fosterIn - it.fosterOut - it.deaths);
    // イベントは新しい順（最大12件に絞ってキャッシュサイズを抑える）
    it.events.sort(function(a, b) { return (b.date || '').localeCompare(a.date || ''); });
    if (it.events.length > 12) it.events = it.events.slice(0, 12);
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

/** 同期受付の認証・ロック・操作IDの下で、出す側と受ける側を一括で追記する。 */
function recordFosterTransfer_(ss, args) {
  var from = parseNursingInput_(args[0], args[1], args[6], args[7], 1);
  var to = parseNursingInput_(args[3], args[4], args[6], args[7], 1);
  var today = new Date();
  if (args[6] > toDateString(today)) throw new Error('里子の記録日は今日以前の日付を指定してください');

  // 端末の一覧はオフライン中に古くなり得る。原簿と、表示用の現在状況があればその両方を照合する。
  var pens = getSheetData(ss, 'ペンマスタ'), areas = Object.create(null);
  for (var p = 1; p < pens.length; p++) areas[normalizePenNo(pens[p][0])] = pens[p][1];
  var source = parseBreedingData_(getSheetData(ss, '繁殖管理'), areas);
  var current = [];
  Object.keys(source.latestPen).forEach(function(sn) {
    var pen = source.latestPen[sn];
    if ((pen.penNo === args[2] || pen.penNo === args[5]) && !isRetiredSow_(source.latestStatus, sn)) {
      current.push({ sowNo: sn, penNo: pen.penNo, area: pen.area, latestMoveDate: toDateString(pen.date) });
    }
  });
  var index = ss.getSheetByName(CURRENT_STATUS_SHEET);
  var indexed = index && index.getLastRow() > 1 ? getCurrentStatusRows_(ss) : null;
  var matings = getSheetData(ss, '種付');
  var births = getSheetData(ss, '分娩');
  var weaningSheet = ss.getSheetByName('離乳'), weanings = weaningSheet.getDataRange().getValues();
  function checkMother(input, penNo) {
    validateFosterLocation_(current, input, penNo);
    if (indexed) validateFosterLocation_(indexed, input, penNo);
    var cycle = nursingCycleForDate_(ss, input, births);
    var latestMating = toDateString(latestDateForSow_(matings, 0, 1, input.sowNo));
    if (cycle.duplicate || cycle.nextDate || latestMating >= cycle.date || daysSince_(cycle.date, today) > NURSING_WINDOW_DAYS) {
      throw new Error('No.' + input.sowNo + ' の最新の分娩記録を確認してください');
    }
    if (findNursingWeaningInCycle_(weaningSheet, input.sowNo, cycle, weanings)) {
      throw new Error('No.' + input.sowNo + ' は離乳済みです。哺乳中の母豚を確認してください');
    }
    return cycle;
  }
  var sourceCycle = checkMother(from, args[2]);
  checkMother(to, args[5]);
  validateNursingCountAvailable_(ss, from, '里子出', sourceCycle);

  var memo = args[8].trim();
  var suffix = memo ? '　' + memo : '';
  var rows = [
    [from.sowNo, from.farrowDate, from.date, '里子出', from.count, '', '', '', '移動先：' + args[5] + '（No.' + to.sowNo + '）' + suffix],
    [to.sowNo, to.farrowDate, to.date, '里子入', to.count, '', '', '', '移動元：' + args[2] + '（No.' + from.sowNo + '）' + suffix]
  ];
  var sheet = ensureNursingSheet_(ss);
  var lastRow = sheet.getLastRow();
  var capacity = typeof sheet.getMaxRows === 'function' ? sheet.getMaxRows() : lastRow + rows.length;
  markQueuedMutation_();
  if (capacity < lastRow + rows.length) sheet.insertRowsAfter(capacity, lastRow + rows.length - capacity);
  try {
    sheet.getRange(lastRow + 1, 1, rows.length, NURSING_HEADERS.length).setValues(rows);
  } finally {
    invalidateInitialCache_();
  }
  return { success: true };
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
function validateNursingCountAvailable_(ss, input, eventType, selectedCycle) {
  var cycle = selectedCycle || nursingCycleForDate_(ss, input);
  var base = cycle.liveBorn, fosterIn = 0, fosterOut = 0, deaths = 0, pairedDeaths = {};
  var nursingSheet = ss.getSheetByName(NURSING_SHEET_NAME);
  var rows = nursingSheet ? nursingSheet.getDataRange().getValues() : [];
  // 一括登録時は旧見出しも許容しつつ、必須列の欠落や既知の列の入れ替わりを拒否する。
  if (selectedCycle && nursingSheet) {
    var header = rows[0] || [];
    [0, 1, 2, 3, 4, 8].forEach(function(column) {
      var name = String(header[column] || '').trim(), expected = NURSING_HEADERS.indexOf(name);
      if (!name || (expected >= 0 && expected !== column)) throw new Error('哺乳群編成の列の並びを確認してください');
    });
  }
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (normalizeSowNo(row[0]) !== input.sowNo) continue;
    var farrow = toDateString(row[1]), date = toDateString(row[2]);
    if (farrow ? farrow !== cycle.date : (!date || date < cycle.date || (cycle.nextDate && date >= cycle.nextDate))) continue;
    var count = Number(row[4]) || 0, kind = String(row[3] || '');
    if (kind === '群編成') base = count;
    else if (kind === '里子入') fosterIn += count;
    else if (kind === '里子出') fosterOut += count;
    else if (kind === '死亡') {
      deaths += count;
      var key = date + '|' + count;
      pairedDeaths[key] = (pairedDeaths[key] || 0) + 1;
    }
  }
  var accidentSheet = ss.getSheetByName('ほ育事故');
  var accidents = accidentSheet ? accidentSheet.getDataRange().getValues() : [];
  for (var a = 1; a < accidents.length; a++) {
    var accident = accidents[a], accidentDate = toDateString(accident[1]);
    if (normalizeSowNo(accident[0]) !== input.sowNo || accidentDate < cycle.date || (cycle.nextDate && accidentDate >= cycle.nextDate)) continue;
    var accidentCount = Number(accident[2]) || 0, accidentKey = accidentDate + '|' + accidentCount;
    if (pairedDeaths[accidentKey] > 0) pairedDeaths[accidentKey]--;
    else deaths += accidentCount;
  }
  var available = Math.max(0, base + fosterIn - fosterOut - deaths);
  if (input.count > available) throw new Error(eventType + '頭数が記録上の残り' + available + '頭を超えています。群編成・里子・死亡の記録を確認してください');
  return available;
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
