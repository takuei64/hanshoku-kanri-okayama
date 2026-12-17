/**
 * 繁殖管理API（移動記録統合）
 *
 * 繁殖管理シート: [日付, 母豚No, ペンNo, BT値, ステータス]
 *
 * 高速化戦略:
 *   - 種付シート（2500行）: 「母豚No→最新種付日」Mapを6時間キャッシュ
 *     種付記録時にMapだけ差分更新（シート全読みしない）
 *   - 計算結果全体: 3分キャッシュ
 *   - 初回データ: doGet()でHTMLに埋め込み
 */

var CACHE_KEY_INITIAL = 'okayama_init_v165_pregcheck20';
var CACHE_KEY_MATING = 'matingMap_v5';
var CACHE_TTL_INITIAL = 900;     // 15分
var CACHE_TTL_MATING  = 21600;   // 6時間
var CACHE_MAX_CHARS   = 95000;
var EVENT_LOOKBACK_ROWS = 1000;
var CURRENT_STATUS_SHEET = '母豚現在状況';
var CURRENT_STATUS_HEADERS = [
  '母豚No', '現在ペン', 'エリア', '最新移動日', '最新種付日', '最新分娩日',
  '種付状態', '繁殖測定終了日', '種付後測定終了日', '再発情確認終了日', '妊娠鑑定日', '空胎日',
  'BT履歴', '更新日時'
];

// ============================================================
//  キャッシュ管理
// ============================================================

function getCache_() { return CacheService.getScriptCache(); }

/**
 * 種付シートの末尾から「母豚No→最新種付日」Mapを構築してキャッシュ
 * 前提: 種付シートは種付日で昇順ソート済み（sortMatingSheet()で事前ソート）
 */
function getLatestMatingMap_() {
  var cache = getCache_();
  var cached = cache.get(CACHE_KEY_MATING);
  if (cached) {
    try { return JSON.parse(cached); } catch(e) {}
  }
  var ss = getSpreadsheet();
  var data = getSheetDataTail(ss, '種付', EVENT_LOOKBACK_ROWS);
  var map = {};
  for (var i = 1; i < data.length; i++) {
    var sowNo = normalizeSowNo(data[i][0]);
    var date = data[i][1];
    if (!sowNo || !(date instanceof Date)) continue;
    var ds = toDateString(date);
    if (!map[sowNo] || ds > map[sowNo]) map[sowNo] = ds;
  }
  try { cache.put(CACHE_KEY_MATING, JSON.stringify(map), CACHE_TTL_MATING); } catch(e) {}
  return map;
}

/** 分娩シートから「母豚No→最新分娩日」Mapを構築 */
function getLatestFarrowingMap_(ss) {
  var data = getSheetDataTail(ss, '分娩', EVENT_LOOKBACK_ROWS);
  var map = {};
  for (var i = 1; i < data.length; i++) {
    var sowNo = normalizeSowNo(data[i][0]);
    var date = data[i][1];
    if (!sowNo || !(date instanceof Date)) continue;
    var ds = toDateString(date);
    if (!map[sowNo] || ds > map[sowNo]) map[sowNo] = ds;
  }
  return map;
}

/** 離乳シートの末尾200行から「母豚No→最新離乳日」Mapを構築 */
function getLatestWeaningMap_(ss) {
  var data = getSheetDataTail(ss, '離乳', EVENT_LOOKBACK_ROWS);
  var map = {};
  for (var i = 1; i < data.length; i++) {
    var sowNo = normalizeSowNo(data[i][0]);
    var date = data[i][1];
    if (!sowNo || !(date instanceof Date)) continue;
    var ds = toDateString(date);
    if (!map[sowNo] || ds > map[sowNo]) map[sowNo] = ds;
  }
  return map;
}

/** 種付Mapに1件追加してキャッシュ更新（シート読み直し不要） */
function updateMatingMapCache_(sowNo, dateStr) {
  var cache = getCache_();
  var cached = cache.get(CACHE_KEY_MATING);
  // 既存の全頭分がない間は、今回の1件だけを最新として保存しない。
  if (!cached) return;
  var map;
  try { map = JSON.parse(cached); } catch(e) { return; }
  if (!map[sowNo] || dateStr > map[sowNo]) map[sowNo] = dateStr;
  try { cache.put(CACHE_KEY_MATING, JSON.stringify(map), CACHE_TTL_MATING); } catch(e) {}
}

function invalidateInitialCache_() {
  try { getCache_().remove(CACHE_KEY_INITIAL); } catch(e) {}
}

/** 全キャッシュをクリアして最新データを返す（更新ボタン用） */
function refreshAllData(authToken) {
  requireAuth_(authToken);
  try {
    var c = getCache_();
    c.remove(CACHE_KEY_INITIAL);
    c.remove(CACHE_KEY_MATING);
  } catch(e) {}
  if (typeof invalidateSowHistory_ === 'function') invalidateSowHistory_();
  if (typeof invalidateMatingPlanCache_ === 'function') invalidateMatingPlanCache_();
  return attachMatingPlan_(getInitialData_());
}

// ============================================================
//  初回データ取得（doGet / refresh用）
// ============================================================

function getInitialDataCached(authToken) {
  requireAuth_(authToken);
  return getInitialDataCached_();
}

function getInitialDataCached_() {
  var cache = getCache_();
  var cached = cache.get(CACHE_KEY_INITIAL);
  if (cached) {
    try { return attachMatingPlan_(attachFreshPenTaskMaster_(JSON.parse(cached))); } catch(e) {}
  }
  var data = getInitialData_();
  try {
    var json = JSON.stringify(data);
    if (json.length < CACHE_MAX_CHARS) cache.put(CACHE_KEY_INITIAL, json, CACHE_TTL_INITIAL);
  } catch(e) {}
  return attachMatingPlan_(data);
}

function getInitialData(authToken) {
  requireAuth_(authToken);
  return attachMatingPlan_(getInitialData_());
}

function getInitialData_() {
  var ss = getSpreadsheet();
  var currentRows = getCurrentStatusRows_(ss);
  var parsed = buildParsedFromCurrentRows_(currentRows);
  var latestMatingMap = mapCurrentDates_(currentRows, 'latestMatingDate');
  var latestFarrowingMap = mapCurrentDates_(currentRows, 'latestFarrowingDate');

  var morningList = buildMorningListFromCurrent_(currentRows);
  var locationList = buildLocationListFromCurrent_(currentRows);
  var farrowingList = buildFarrowingListFromCurrent_(currentRows);

  var postMatingList = buildPostMatingListFromCurrent_(currentRows);
  var reheatCheckList = buildReheatCheckListFromCurrent_(currentRows);
  var pregnancyCheckList = buildPregnancyCheckListFromCurrent_(currentRows);
  var accidentList = getRecentAccidents_(ss);
  var nursingList = buildNursingList_(ss, currentRows);
  var semenMakers = readSemenMakers_(ss, false);
  attachSemenMakers_(ss, farrowingList, semenMakers);
  var penTaskList = buildPenTaskList_(ss, parsed, latestFarrowingMap, latestMatingMap);
  var penMaster = getSheetData(ss, 'ペンマスタ');
  var penList = [];
  for (var p = 1; p < penMaster.length; p++) {
    var pen = normalizePenNo(penMaster[p][0]);
    if (pen) penList.push({ penNo: pen, area: String(penMaster[p][1] || '') });
  }
  var config = getPenTaskConfig_(ss);
  var penTaskConfig = { farrowingTypes: config.farrowingTypes, breedingTypes: config.breedingTypes, days: config.days };
  var sowCards = buildOfflineSowCards_(ss, currentRows);
  attachReproductiveHistory_(ss, [morningList, postMatingList, reheatCheckList, pregnancyCheckList]);
  return { morningList: morningList, locationList: locationList, farrowingList: farrowingList, postMatingList: postMatingList, reheatCheckList: reheatCheckList, pregnancyCheckList: pregnancyCheckList, accidentList: accidentList, nursingList: nursingList, semenMakers: semenMakers, penTaskList: penTaskList, penList: penList, penTaskConfig: penTaskConfig, sowCards: sowCards, sowMasterReadOnly: isSowMasterReadOnly_(ss) };
}

// ============================================================
//  現在状況シート（高速表示用）
// ============================================================

function ensureCurrentStatusSheet_(ss) {
  var sheet = ss.getSheetByName(CURRENT_STATUS_SHEET);
  var initialize = !sheet || sheet.getLastRow() <= 1;
  if (!sheet) {
    markQueuedMutation_();
    sheet = ss.insertSheet(CURRENT_STATUS_SHEET);
  }
  var existing = sheet.getRange(1, 1, 1, CURRENT_STATUS_HEADERS.length).getValues()[0];
  if (existing.join('\t') !== CURRENT_STATUS_HEADERS.join('\t')) {
    if (sheet.getLastRow() > 1) throw new Error('現在状況シートの見出しを確認してください');
    markQueuedMutation_();
    sheet.getRange(1, 1, 1, CURRENT_STATUS_HEADERS.length).setValues([CURRENT_STATUS_HEADERS]);
    sheet.setFrozenRows(1);
  }
  if (initialize) {
    var rows = deriveCurrentStatusRows_(ss);
    if (rows.length) {
      markQueuedMutation_();
      sheet.getRange(2, 1, rows.length, CURRENT_STATUS_HEADERS.length).setValues(rows.map(function(row) { return currentRowToValues_(row)[0]; }));
    }
  }
  return sheet;
}

function parseDateString_(dateStr) {
  if (!dateStr) return null;
  if (dateStr instanceof Date) return dateStr;
  var s = String(dateStr).trim();
  var m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function currentDateStr_(value) {
  if (!value) return '';
  if (value instanceof Date) return toDateString(value);
  var d = parseDateString_(value);
  return d ? toDateString(d) : String(value);
}

function parseBtHistory_(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    var parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

/** BTの数値は数値のまま保持し、目視した発情兆候だけを別項目で記録する。 */
function btHeatSignColumn_(header) {
  for (var i = 0; i < (header || []).length; i++) {
    if (String(header[i] || '').trim() === '発情兆候') return i + 1;
  }
  return 0;
}

function isBtHeatSign_(value) {
  return value === true || String(value || '').trim() === '♥';
}

function btHistoryEntry_(dateStr, bt, heatSign) {
  var entry = { date: dateStr, bt: bt };
  if (isBtHeatSign_(heatSign)) entry.heatSign = true;
  return entry;
}

function ensureBtHeatSignColumn_(sheet) {
  var width = Math.max(sheet.getLastColumn(), 5);
  var column = btHeatSignColumn_(sheet.getRange(1, 1, 1, width).getValues()[0]);
  if (column) return column;
  column = width + 1;
  markQueuedMutation_();
  if (typeof sheet.getMaxColumns === 'function' && column > sheet.getMaxColumns()) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), column - sheet.getMaxColumns());
  }
  sheet.getRange(1, column).setValue('発情兆候');
  return column;
}

function getCurrentStatusRows_(ss) {
  var sheet = ss.getSheetByName(CURRENT_STATUS_SHEET);
  // Existing source histories remain authoritative even before an index exists.
  // Reading the app must not create a blank index and hide all existing sows.
  if (!sheet || sheet.getLastRow() <= 1) return deriveCurrentStatusRows_(ss);
  var data = sheet.getRange(1, 1, sheet.getLastRow(), CURRENT_STATUS_HEADERS.length).getValues();
  var header = data[0];
  function col(name, fallback) {
    for (var c = 0; c < header.length; c++) {
      if (String(header[c]) === name) return c;
    }
    return fallback;
  }
  var cSow = col('母豚No', 0);
  var cPen = col('現在ペン', 1);
  var cArea = col('エリア', 2);
  var cMove = col('最新移動日', 3);
  var cMating = col('最新種付日', 4);
  var cFarrow = col('最新分娩日', 5);
  var cStatus = col('種付状態', 6);
  var cBreedingDone = col('繁殖測定終了日', 7);
  var cPostMatingDone = col('種付後測定終了日', -1);
  var cReheatDone = col('再発情確認終了日', cPostMatingDone >= 0 ? 9 : 8);
  var cPregDone = col('妊娠鑑定日', cPostMatingDone >= 0 ? 10 : 9);
  var cEmpty = col('空胎日', cPostMatingDone >= 0 ? 11 : 10);
  var cBt = col('BT履歴', cPostMatingDone >= 0 ? 12 : 11);
  var result = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var sowNo = normalizeSowNo(row[cSow]);
    if (!sowNo) continue;
    result.push({
      sowNo: sowNo,
      penNo: normalizePenNo(row[cPen]),
      area: row[cArea] || '',
      latestMoveDate: currentDateStr_(row[cMove]),
      latestMatingDate: currentDateStr_(row[cMating]),
      latestFarrowingDate: currentDateStr_(row[cFarrow]),
      matingStatus: row[cStatus] || '',
      breedingDoneDate: currentDateStr_(row[cBreedingDone]),
      postMatingDoneDate: cPostMatingDone >= 0 ? currentDateStr_(row[cPostMatingDone]) : '',
      reheatDoneDate: currentDateStr_(row[cReheatDone]),
      pregnancyDoneDate: currentDateStr_(row[cPregDone]),
      emptyDate: currentDateStr_(row[cEmpty]),
      btHistory: parseBtHistory_(row[cBt])
    });
  }
  return result;
}

function mapCurrentDates_(rows, field) {
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][field]) map[rows[i].sowNo] = rows[i][field];
  }
  return map;
}

function buildParsedFromCurrentRows_(rows) {
  var latestPen = {};
  var latestStatus = {};
  var btMap = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (r.penNo && r.latestMoveDate) {
      latestPen[r.sowNo] = { date: parseDateString_(r.latestMoveDate), penNo: r.penNo, area: r.area || '' };
    }
    if (r.matingStatus) {
      latestStatus[r.sowNo] = { status: r.matingStatus, date: parseDateString_(r.latestMatingDate || r.latestMoveDate) || new Date(0) };
    }
    btMap[r.sowNo] = r.btHistory || [];
  }
  return { latestPen: latestPen, latestStatus: latestStatus, btMap: btMap, currentRows: rows };
}

function sortByPen_(a, b) {
  var penA = parseInt(a.penNo, 10) || 99999;
  var penB = parseInt(b.penNo, 10) || 99999;
  return penA - penB;
}

function isStallRow_(row) {
  var area = String(row.area || '').trim();
  return area === 'ストール' || area === '交配舎' || area === '種付舎' || area === '繁殖舎';
}

function hasFarrowAfterMating_(row) {
  return row.latestFarrowingDate && (!row.latestMatingDate || row.latestFarrowingDate > row.latestMatingDate);
}

function doneAfter_(doneDate, anchorDate) {
  return doneDate && anchorDate && doneDate >= anchorDate;
}

function buildMorningListFromCurrent_(rows) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var result = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var movedAfterFarrow = hasFarrowAfterMating_(r) && r.latestMoveDate >= r.latestFarrowingDate;
    var movementOnly = !r.latestMatingDate && !r.latestFarrowingDate;
    var emptyAfterMating = (r.matingStatus === '空胎' || r.matingStatus === '流産') && doneAfter_(r.emptyDate, r.latestMatingDate);
    // 空胎・流産は再種付けの対象なので、ストール以外（例: 分娩舎へ移動後の流産）にいても表示する。
    // 離乳移動・育成は従来どおりストールの母豚だけ。
    if (!isStallRow_(r) && !emptyAfterMating) continue;
    if (!emptyAfterMating && !r.latestMoveDate) continue;
    var anchorDate = emptyAfterMating ? r.emptyDate : r.latestMoveDate;
    if (!movedAfterFarrow && !movementOnly && !emptyAfterMating) continue;
    // 廃用は通常は母豚現在状況から消えているが、念のため朝リストにも出さない。
    if (isRetiredStatus_(r.matingStatus)) continue;
    // 測定終了は「一時的に外す」扱い。育成（movementOnly）・経産（離乳移動後 movedAfterFarrow）・
    // 空胎/流産（emptyAfterMating）のいずれも、測定終了から15日未満は非表示、15日以上で再表示する。
    // 新しい種付が入れば latestMatingDate が更新され、上の判定で種付後リスト等の通常フローへ戻る。
    if (doneAfter_(r.breedingDoneDate, anchorDate) && daysSince_(r.breedingDoneDate, today) < 15) continue;

    var days = daysSince_(anchorDate, today);
    result.push({
      sowNo: String(r.sowNo),
      penNo: r.penNo,
      reason: emptyAfterMating ? r.matingStatus + ' ' + days + '日目' : movedAfterFarrow ? '離乳移動 ' + days + '日目' : '育成/移動 ' + days + '日目',
      group: emptyAfterMating ? 0 : movedAfterFarrow ? 1 : 2,
      days: days,
      status: r.matingStatus || '',
      btHistory: (r.btHistory || []).slice(0, 7)
    });
  }
  result.sort(sortByPen_);
  return result;
}

function buildLocationListFromCurrent_(rows) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var result = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var info = '';
    if (hasFarrowAfterMating_(r)) {
      info = '分娩' + daysSince_(r.latestFarrowingDate, today) + '日目';
    } else if (r.latestMatingDate) {
      info = '種付' + daysSince_(r.latestMatingDate, today) + '日目';
    } else if (r.latestMoveDate) {
      info = '移動' + daysSince_(r.latestMoveDate, today) + '日目';
    }
    result.push({
      sowNo: String(r.sowNo),
      penNo: r.penNo || '未登録',
      area: r.area || '',
      latestMoveDate: r.latestMoveDate || '',
      latestMatingDate: r.latestMatingDate || '',
      latestFarrowingDate: r.latestFarrowingDate || '',
      pregnancyDoneDate: r.pregnancyDoneDate || '',
      emptyDate: r.emptyDate || '',
      status: r.matingStatus || '',
      info: info,
      mateDays: r.latestMatingDate ? daysSince_(r.latestMatingDate, today) : 999
    });
  }
  result.sort(sortByPen_);
  return result;
}

function buildFarrowingListFromCurrent_(rows) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var result = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (r.matingStatus === '流産' || r.matingStatus === '空胎' || isRetiredStatus_(r.matingStatus)) continue;
    if (r.emptyDate && r.latestMatingDate && r.emptyDate >= r.latestMatingDate) continue;
    if (!r.latestMatingDate || hasFarrowAfterMating_(r)) continue;
    var days = daysSince_(r.latestMatingDate, today);
    if (days >= 120) continue;
    var mateDate = parseDateString_(r.latestMatingDate);
    var dueDate = new Date(mateDate);
    dueDate.setDate(dueDate.getDate() + 114);
    result.push({
      sowNo: String(r.sowNo),
      penNo: r.penNo || '未登録',
      matingDate: r.latestMatingDate,
      daysSinceMate: days,
      dueDate: toDateString(dueDate),
      status: r.matingStatus || ''
    });
  }
  result.sort(function(a, b) { return a.matingDate.localeCompare(b.matingDate); });
  return result;
}

function buildPostMatingListFromCurrent_(rows) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var result = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (r.matingStatus === '流産') continue;
    if (!r.latestMatingDate || hasFarrowAfterMating_(r)) continue;
    if (doneAfter_(r.postMatingDoneDate, r.latestMatingDate)) continue;
    var days = daysSince_(r.latestMatingDate, today);
    if (days < 0 || days >= 15) continue;
    result.push({
      sowNo: String(r.sowNo),
      penNo: r.penNo || '不明',
      days: days,
      mateDate: r.latestMatingDate,
      status: r.matingStatus || '通常',
      btHistory: r.btHistory || []
    });
  }
  result.sort(sortByPen_);
  return result;
}

function buildReheatCheckListFromCurrent_(rows) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var result = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!r.latestMatingDate || hasFarrowAfterMating_(r)) continue;
    if (doneAfter_(r.reheatDoneDate, r.latestMatingDate)) continue;
    if (doneAfter_(r.pregnancyDoneDate, r.latestMatingDate)) continue;
    if (doneAfter_(r.emptyDate, r.latestMatingDate)) continue;
    var days = daysSince_(r.latestMatingDate, today);
    if (days < 15 || days > 150) continue;
    result.push({
      sowNo: String(r.sowNo),
      penNo: r.penNo || '不明',
      days: days,
      mateDate: r.latestMatingDate,
      eventDate: r.latestMatingDate,
      detailPrefix: '種付後',
      status: r.matingStatus || '通常',
      btHistory: r.btHistory || []
    });
  }
  result.sort(sortByPen_);
  return result;
}

// 追い種付を含む最終種付日を0日目として数える。
var PREG_CHECK_START_DAYS = 20;

function buildPregnancyCheckListFromCurrent_(rows) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var result = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!r.latestMatingDate || hasFarrowAfterMating_(r)) continue;
    if (doneAfter_(r.pregnancyDoneDate, r.latestMatingDate)) continue;
    if (doneAfter_(r.emptyDate, r.latestMatingDate)) continue;
    var days = daysSince_(r.latestMatingDate, today);
    if (days < PREG_CHECK_START_DAYS || days > 150) continue;
    result.push({
      sowNo: String(r.sowNo),
      penNo: r.penNo || '不明',
      days: days,
      mateDate: r.latestMatingDate
    });
  }
  result.sort(sortByPen_);
  return result;
}

// ============================================================
//  データ解析
// ============================================================

function parseBreedingData_(data, penAreaMap) {
  var latestPen = {};
  var latestStatus = {};
  var btMap = {};
  var heatColumn = btHeatSignColumn_(data[0]);
  var btCutoff = new Date();
  btCutoff.setDate(btCutoff.getDate() - 60);

  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var date = row[0], sowNo = normalizeSowNo(row[1]), penNo = normalizePenNo(row[2]), bt = row[3], status = row[4];
    if (!sowNo || !(date instanceof Date)) continue;

    if (penNo && (!latestPen[sowNo] || date >= latestPen[sowNo].date)) {
      latestPen[sowNo] = { date: date, penNo: penNo, area: penAreaMap[penNo] || '' };
    }
    if (status && shouldReplaceStatus_(latestStatus[sowNo], status, date)) {
      latestStatus[sowNo] = { status: status, date: date };
    }
    if (bt && date >= btCutoff) {
      if (!btMap[sowNo]) btMap[sowNo] = [];
      btMap[sowNo].push(btHistoryEntry_(toDateString(date), bt, heatColumn ? row[heatColumn - 1] : false));
    }
  }
  return { latestPen: latestPen, latestStatus: latestStatus, btMap: btMap };
}

function shouldReplaceStatus_(current, nextStatus, nextDate) {
  if (!current) return true;
  if (nextDate > current.date) return true;
  if (nextDate < current.date) return false;
  return getStatusPriority_(nextStatus) >= getStatusPriority_(current.status);
}

function getStatusPriority_(status) {
  if (isRetiredStatus_(status)) return 100;
  if (status === '空胎' || status === '流産') return 40;
  if (status === '妊娠鑑定済') return 30;
  if (isReheatCheckDoneStatus_(status)) return 20;
  if (status === '測定終了') return 20;
  if (status === '通常') return 10;
  return 0;
}

function isRetiredStatus_(status) {
  return String(status || '').indexOf('廃用') >= 0;
}

function isReheatCheckDoneStatus_(status) {
  var s = String(status || '').trim();
  return s === '再発情確認終了' || (s.indexOf('再発') >= 0 && s.indexOf('確認') >= 0 && s.indexOf('終了') >= 0);
}

function isPostMatingDoneStatus_(status) {
  var s = String(status || '').trim();
  return s === '種付後測定終了' || (s.indexOf('種付後') >= 0 && s.indexOf('測定') >= 0 && s.indexOf('終了') >= 0);
}

function isMorningExcludedStatus_(status) {
  return status === '測定終了' || status === '妊娠鑑定済' || isReheatCheckDoneStatus_(status) || isRetiredStatus_(status);
}

function isRetiredSow_(latestStatus, sowNo) {
  var st = latestStatus[sowNo];
  return st && isRetiredStatus_(st.status);
}

function getBtHistForReheat_(btMap, sowNo) {
  return (btMap[sowNo] || []).sort(function(a, b) {
    return b.date.localeCompare(a.date);
  });
}

/** 朝チェック一覧（latestMatingMap/latestFarrowingMapは文字列日付のMap） */
function buildMorningList_(parsed, latestMatingMap, latestFarrowingMap) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var todayStr = toDateString(today);
  var latestPen = parsed.latestPen;
  var latestStatus = parsed.latestStatus;
  var btMap = parsed.btMap;

  function isExcluded(sowNo) {
    var s = latestStatus[sowNo];
    return s && isMorningExcludedStatus_(s.status);
  }
  function getBtHist(sowNo) {
    return (btMap[sowNo] || []).sort(function(a, b) {
      return b.date.localeCompare(a.date);
    }).slice(0, 7);
  }

  var result = [];
  var addedSows = {};

  // A) ストールに移動した母豚
  // 移動だけを根拠に表示するのは、過去の種付/分娩データがない母豚だけ。
  // 種付が移動日以降なら新しい種付サイクルとして表示する。
  for (var sowNo in latestPen) {
    if (isExcluded(sowNo)) continue;
    var mv = latestPen[sowNo];
    var area = String(mv.area || '').trim();
    var isStall = area === 'ストール' || area === '交配舎' || area === '種付舎' || area === '繁殖舎';
    if (!isStall) continue;
    var st = latestStatus[sowNo];
    if (st && isMorningExcludedStatus_(st.status) && st.date > mv.date) continue;
    var hasBreedingEvent = !!(latestMatingMap[sowNo] || latestFarrowingMap[sowNo]);
    var daysSinceMove = daysBetween(mv.date, today);
    var reason = 'ストール移動 ' + daysSinceMove + '日目';
    var displayDays = daysSinceMove;
    var showByMating = false;

    if (latestMatingMap[sowNo]) {
      var mateParts = latestMatingMap[sowNo].split('-');
      var mateDate = new Date(Number(mateParts[0]), Number(mateParts[1]) - 1, Number(mateParts[2]));
      if (mateDate >= mv.date) {
        var daysSinceMate = daysBetween(mateDate, today);
        reason = '種付' + daysSinceMate + '日目';
        displayDays = daysSinceMate;
        showByMating = true;
      }
    }

    if (hasBreedingEvent && !showByMating) continue;

    result.push({
      sowNo: String(sowNo), penNo: mv.penNo,
      reason: reason,
      group: 0, days: displayDays,
      status: latestStatus[sowNo] ? latestStatus[sowNo].status : '',
      btHistory: getBtHist(sowNo)
    });
    addedSows[sowNo] = true;
  }

  // B) 種付後15日以降の母豚（再発チェック）
  for (var sowNo in latestMatingMap) {
    if (addedSows[sowNo] || isExcluded(sowNo)) continue;
    var mateDateStr = latestMatingMap[sowNo];
    var farrowDateStr = latestFarrowingMap[sowNo] || '';
    if (farrowDateStr && farrowDateStr > mateDateStr) continue;
    var parts = mateDateStr.split('-');
    var mateDate = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var daysSinceMate = daysBetween(mateDate, today);
    if (daysSinceMate < 15 || daysSinceMate > 150) continue;

    var currentPen = latestPen[sowNo];
    if (currentPen) {
      var currentArea = String(currentPen.area || '').trim();
      var currentIsStall = currentArea === 'ストール' || currentArea === '交配舎' || currentArea === '種付舎' || currentArea === '繁殖舎';
      if (!currentIsStall) continue;
    }

    var pen = currentPen ? currentPen.penNo : '不明';
    result.push({
      sowNo: String(sowNo), penNo: pen,
      reason: '種付後 ' + daysSinceMate + '日目（再発チェック）',
      group: 1, days: daysSinceMate,
      status: latestStatus[sowNo] ? latestStatus[sowNo].status : '',
      btHistory: getBtHist(sowNo)
    });
    addedSows[sowNo] = true;
  }

  // C) 移動記録があるが種付記録がない母豚（育成豚など）
  for (var sowNo in latestPen) {
    if (addedSows[sowNo] || isExcluded(sowNo)) continue;
    if (latestMatingMap[sowNo]) continue; // 種付記録ありはスキップ（A/Bで処理済み）
    if (latestFarrowingMap[sowNo]) continue; // 分娩履歴ありは移動だけでは繁殖リストに出さない
    var mv = latestPen[sowNo];
    var daysSinceMove = daysBetween(mv.date, today);
    result.push({
      sowNo: String(sowNo), penNo: mv.penNo,
      reason: '育成/移動 ' + daysSinceMove + '日目',
      group: 2, days: daysSinceMove,
      status: latestStatus[sowNo] ? latestStatus[sowNo].status : '',
      btHistory: getBtHist(sowNo)
    });
    addedSows[sowNo] = true;
  }

  result.sort(sortByPen_);
  return result;
}

/**
 * アクティブ母豚の現在地一覧
 * アクティブ条件:
 *   - ペン記録あり & 150日以内 → 無条件表示（種付/分娩キャッシュ200件外でも消えない）
 *   - ペン記録なし → 種付<150日 or 分娩<50日 で表示
 * info はイベント基準（種付/分娩 > 移動）で構築
 */
function buildLocationList_(parsed, latestMatingMap, latestFarrowingMap) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var latestPen = parsed.latestPen;
  var latestStatus = parsed.latestStatus;

  var allSows = {};
  for (var s in latestMatingMap) allSows[s] = true;
  for (var s in latestFarrowingMap) allSows[s] = true;
  for (var s in latestPen) allSows[s] = true;

  var result = [];
  for (var sowNo in allSows) {
    if (isRetiredSow_(latestStatus, sowNo)) continue;
    var pen = latestPen[sowNo];
    var mateStr = latestMatingMap[sowNo] || '';
    var farrowStr = latestFarrowingMap[sowNo] || '';
    var active = false;
    var info = '';

    // 1) ペン記録があり 150日以内なら無条件で表示
    if (pen && pen.date) {
      var dMove = daysBetween(pen.date, today);
      if (dMove < 150) {
        active = true;
        if (farrowStr && (!mateStr || farrowStr > mateStr)) {
          info = '分娩' + daysSince_(farrowStr, today) + '日目';
        } else if (mateStr) {
          info = '種付' + daysSince_(mateStr, today) + '日目';
        } else if (farrowStr) {
          info = '分娩' + daysSince_(farrowStr, today) + '日目';
        } else {
          info = '移動' + dMove + '日目';
        }
      }
    }

    // 2) ペン記録なし → 旧ロジック（種付/分娩のみで判定）
    if (!active) {
      if (mateStr && farrowStr) {
        if (mateStr >= farrowStr) {
          var d = daysSince_(mateStr, today);
          if (d < 150) { active = true; info = '種付' + d + '日目'; }
        } else {
          var d = daysSince_(farrowStr, today);
          if (d < 50) { active = true; info = '分娩' + d + '日目'; }
        }
      } else if (mateStr) {
        var d = daysSince_(mateStr, today);
        if (d < 150) { active = true; info = '種付' + d + '日目'; }
      } else if (farrowStr) {
        var d = daysSince_(farrowStr, today);
        if (d < 50) { active = true; info = '分娩' + d + '日目'; }
      }
    }

    if (!active) continue;

    var st = latestStatus[sowNo];
    var mateDays = mateStr ? daysSince_(mateStr, today) : 999;
    result.push({
      sowNo: String(sowNo),
      penNo: pen ? pen.penNo : '未登録',
      area: pen ? pen.area : '',
      status: st ? st.status : '',
      info: info,
      mateDays: mateDays
    });
  }

  // ペン番号昇順（エリア無関係）
  result.sort(function(a, b) {
    var penA = parseInt(a.penNo) || 99999;
    var penB = parseInt(b.penNo) || 99999;
    return penA - penB;
  });
  return result;
}

function daysSince_(dateStr, today) {
  var parts = dateStr.split('-');
  var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return daysBetween(d, today);
}

/** 種付済み母豚の一覧（分娩舎移動用）
 *  対象: 種付記録あり、種付後120日未満、測定終了は除外
 */
function buildFarrowingList_(parsed, latestMatingMap) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var latestPen = parsed.latestPen;
  var latestStatus = parsed.latestStatus;
  var result = [];

  for (var sowNo in latestMatingMap) {
    if (isRetiredSow_(latestStatus, sowNo)) continue;
    var mateDateStr = latestMatingMap[sowNo];
    var parts = mateDateStr.split('-');
    var mateDate = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var daysSinceMate = daysBetween(mateDate, today);

    // 120日以上経過は除外
    if (daysSinceMate >= 120) continue;

    var st = latestStatus[sowNo];
    if (st && (st.status === '空胎' || st.status === '流産') && st.date >= mateDate) continue;

    var dueDate = new Date(mateDate);
    dueDate.setDate(dueDate.getDate() + 114);

    var pen = latestPen[sowNo];
    result.push({
      sowNo: String(sowNo),
      penNo: pen ? pen.penNo : '未登録',
      matingDate: mateDateStr,
      daysSinceMate: daysSinceMate,
      dueDate: toDateString(dueDate),
      status: st ? st.status : ''
    });
  }

  // 種付日昇順（古い=分娩が近い順が上）
  result.sort(function(a, b) { return a.matingDate.localeCompare(b.matingDate); });
  return result;
}

/**
 * 再発情確認対象リスト
 * 条件:
 *   - 最新種付後15日以上で、測定終了または空胎になっている
 *   - 最新種付より後に離乳/分娩があり、まだ次の種付がない
 *   - 再発情確認終了は除外（妊娠鑑定リストには残す）
 */
function buildReheatCheckList_(parsed, latestMatingMap, latestFarrowingMap, latestWeaningMap) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var latestPen = parsed.latestPen;
  var latestStatus = parsed.latestStatus;
  var btMap = parsed.btMap;

  function dateFromStr(dateStr) {
    var parts = dateStr.split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function addRow(result, sowNo, anchorDateStr, statusLabel, detailPrefix, mateDateStr) {
    if (latestPen[sowNo] && latestPen[sowNo].area === '分娩舎') return;
    var anchorDate = dateFromStr(anchorDateStr);
    var days = daysBetween(anchorDate, today);
    if (days > 150) return;
    var pen = latestPen[sowNo] ? latestPen[sowNo].penNo : '不明';
    result.push({
      sowNo: String(sowNo),
      penNo: pen,
      days: days,
      mateDate: mateDateStr || '',
      eventDate: anchorDateStr,
      detailPrefix: detailPrefix,
      status: statusLabel,
      btHistory: getBtHistForReheat_(btMap, sowNo)
    });
  }

  var allSows = {};
  for (var s in latestMatingMap) allSows[s] = true;
  for (var s in latestFarrowingMap) allSows[s] = true;
  for (var s in latestWeaningMap) allSows[s] = true;

  var result = [];
  for (var sowNo in allSows) {
    if (isRetiredSow_(latestStatus, sowNo)) continue;
    var st = latestStatus[sowNo];
    var mateDateStr = latestMatingMap[sowNo] || '';
    var farrowDateStr = latestFarrowingMap[sowNo] || '';
    var weanDateStr = latestWeaningMap[sowNo] || '';
    var isReheatDone = st && isReheatCheckDoneStatus_(st.status);
    var hasFarrowAfterMating = farrowDateStr && (!mateDateStr || farrowDateStr > mateDateStr);

    // 離乳後、まだ次の種付がない母豚は実質空胎として表示
    if (!isReheatDone && weanDateStr && (!mateDateStr || weanDateStr > mateDateStr)) {
      var label = '離乳後空胎';
      if (latestPen[sowNo] && toDateString(latestPen[sowNo].date) >= weanDateStr) label = '種付待ち';
      addRow(result, sowNo, weanDateStr, label, '離乳後', mateDateStr);
      continue;
    }

    // 最新種付後の測定終了/妊鑑空胎
    if (!isReheatDone && !hasFarrowAfterMating && mateDateStr && st && (st.status === '測定終了' || st.status === '空胎')) {
      var mateDate = dateFromStr(mateDateStr);
      var days = daysBetween(mateDate, today);
      if (days >= 15) {
        addRow(result, sowNo, mateDateStr, st.status, '種付後', mateDateStr);
      }
    }
  }

  result.sort(function(a, b) {
    var penA = parseInt(a.penNo) || 99999;
    var penB = parseInt(b.penNo) || 99999;
    return penA - penB;
  });
  return result;
}

/**
 * ペン未登録のアクティブ母豚一覧
 * アクティブ条件: 種付<150日 or 分娩<50日
 */
function buildNoPenList_(parsed, latestMatingMap, latestFarrowingMap) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var latestPen = parsed.latestPen;
  var latestStatus = parsed.latestStatus;

  var allSows = {};
  for (var s in latestMatingMap) allSows[s] = true;
  for (var s in latestFarrowingMap) allSows[s] = true;

  var result = [];
  for (var sowNo in allSows) {
    if (isRetiredSow_(latestStatus, sowNo)) continue;
    // ペン登録済みはスキップ
    if (latestPen[sowNo]) continue;

    var mateStr = latestMatingMap[sowNo] || '';
    var farrowStr = latestFarrowingMap[sowNo] || '';
    var active = false;
    var info = '';

    if (mateStr && farrowStr) {
      if (mateStr >= farrowStr) {
        var d = daysSince_(mateStr, today);
        if (d < 150) { active = true; info = '種付' + d + '日目'; }
      } else {
        var d = daysSince_(farrowStr, today);
        if (d < 50) { active = true; info = '分娩' + d + '日目'; }
      }
    } else if (mateStr) {
      var d = daysSince_(mateStr, today);
      if (d < 150) { active = true; info = '種付' + d + '日目'; }
    } else if (farrowStr) {
      var d = daysSince_(farrowStr, today);
      if (d < 50) { active = true; info = '分娩' + d + '日目'; }
    }

    if (!active) continue;
    result.push({ sowNo: String(sowNo), info: info });
  }

  result.sort(function(a, b) { return a.sowNo.localeCompare(b.sowNo, undefined, {numeric: true}); });
  return result;
}

/**
 * 妊娠鑑定対象リスト
 * 条件: 最終種付から20日以上 かつ 妊娠鑑定済/空胎でない
 *   測定終了は除外しない（再発確認終了→妊娠鑑定→移動 のワークフロー）
 */
function buildPregnancyCheckList_(parsed, latestMatingMap) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var latestPen = parsed.latestPen;
  var latestStatus = parsed.latestStatus;

  var result = [];
  for (var sowNo in latestMatingMap) {
    var st = latestStatus[sowNo];
    if (st && isRetiredStatus_(st.status)) continue;
    if (st && (st.status === '妊娠鑑定済' || st.status === '空胎')) continue;

    var mateDateStr = latestMatingMap[sowNo];
    var parts = mateDateStr.split('-');
    var mateDate = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var days = daysBetween(mateDate, today);
    if (days < PREG_CHECK_START_DAYS) continue;

    var pen = latestPen[sowNo] ? latestPen[sowNo].penNo : '不明';
    result.push({
      sowNo: String(sowNo),
      penNo: pen,
      days: days,
      mateDate: mateDateStr
    });
  }

  // ペン番号順
  result.sort(function(a, b) {
    var penA = parseInt(a.penNo) || 99999;
    var penB = parseInt(b.penNo) || 99999;
    return penA - penB;
  });
  return result;
}

// ============================================================
//  書込みAPI
// ============================================================

function parseInputDate(dateStr) {
  if (dateStr) {
    var parts = dateStr.split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }
  return new Date();
}

function getPenAreaForCurrent_(ss, penNo) {
  penNo = normalizePenNo(penNo);
  var data = getSheetData(ss, 'ペンマスタ');
  for (var i = 1; i < data.length; i++) {
    if (normalizePenNo(data[i][0]) === penNo) return data[i][1] || '';
  }
  return '';
}

function emptyCurrentRow_(sowNo) {
  return {
    sowNo: String(sowNo),
    penNo: '',
    area: '',
    latestMoveDate: '',
    latestMatingDate: '',
    latestFarrowingDate: '',
    matingStatus: '',
    breedingDoneDate: '',
    reheatDoneDate: '',
    pregnancyDoneDate: '',
    emptyDate: '',
    btHistory: []
  };
}

function currentRowToValues_(row) {
  return [[
    row.sowNo || '',
    row.penNo || '',
    row.area || '',
    row.latestMoveDate || '',
    row.latestMatingDate || '',
    row.latestFarrowingDate || '',
    row.matingStatus || '',
    row.breedingDoneDate || '',
    row.postMatingDoneDate || '',
    row.reheatDoneDate || '',
    row.pregnancyDoneDate || '',
    row.emptyDate || '',
    JSON.stringify(row.btHistory || []),
    Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss')
  ]];
}

function findCurrentRow_(sheet, sowNo) {
  if (sheet.getLastRow() <= 1) return { rowIndex: 0, row: null };
  var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, CURRENT_STATUS_HEADERS.length).getValues();
  var sn = String(sowNo);
  for (var i = 0; i < data.length; i++) {
    if (normalizeSowNo(data[i][0]) === sn) {
      return {
        rowIndex: i + 2,
        row: {
          sowNo: sn,
          penNo: normalizePenNo(data[i][1]),
          area: data[i][2] || '',
          latestMoveDate: currentDateStr_(data[i][3]),
          latestMatingDate: currentDateStr_(data[i][4]),
          latestFarrowingDate: currentDateStr_(data[i][5]),
          matingStatus: data[i][6] || '',
          breedingDoneDate: currentDateStr_(data[i][7]),
          postMatingDoneDate: currentDateStr_(data[i][8]),
          reheatDoneDate: currentDateStr_(data[i][9]),
          pregnancyDoneDate: currentDateStr_(data[i][10]),
          emptyDate: currentDateStr_(data[i][11]),
          btHistory: parseBtHistory_(data[i][12])
        }
      };
    }
  }
  return { rowIndex: 0, row: null };
}

function upsertCurrentRow_(ss, sowNo, patch) {
  var sheet = ensureCurrentStatusSheet_(ss);
  var found = findCurrentRow_(sheet, sowNo);
  var row = found.row || emptyCurrentRow_(sowNo);
  if (typeof patch === 'function') patch = patch(row);
  if (!patch) return;
  for (var k in patch) row[k] = patch[k];
  var values = currentRowToValues_(row);
  if (found.rowIndex) {
    sheet.getRange(found.rowIndex, 1, 1, CURRENT_STATUS_HEADERS.length).setValues(values);
  } else {
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, CURRENT_STATUS_HEADERS.length).setValues(values);
  }
}

function removeCurrentRow_(ss, sowNo) {
  var sheet = ensureCurrentStatusSheet_(ss);
  var found = findCurrentRow_(sheet, sowNo);
  markQueuedMutation_();
  if (found.rowIndex) sheet.deleteRow(found.rowIndex);
}

function addBtToCurrent_(ss, sowNo, bt, dateStr, heatSign) {
  var sheet = ensureCurrentStatusSheet_(ss);
  var found = findCurrentRow_(sheet, sowNo);
  var row = found.row || emptyCurrentRow_(sowNo);
  row.btHistory = row.btHistory || [];
  row.btHistory.unshift(btHistoryEntry_(dateStr, bt, heatSign));
  row.btHistory.sort(function(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  row.btHistory = row.btHistory.slice(0, 10);
  upsertCurrentRow_(ss, sowNo, row);
}

function latestDateForSow_(data, sowCol, dateCol, sowNo) {
  var latest = null;
  for (var i = 1; i < data.length; i++) {
    if (normalizeSowNo(data[i][sowCol]) !== sowNo) continue;
    var d = data[i][dateCol];
    if (!(d instanceof Date)) continue;
    if (!latest || d > latest) latest = d;
  }
  return latest;
}

function syncCurrentStatusForSow_(ss, sowNo) {
  var row = deriveCurrentRowForSow_(ss, sowNo);
  if (!row) { removeCurrentRow_(ss, sowNo); return; }
  upsertCurrentRow_(ss, sowNo, row);
}

function recordMovement(sowNo, penNo, dateStr, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = String(sowNo);
    penNo = normalizePenNo(penNo);
    var area = getPenAreaForCurrent_(ss, penNo);
    if (!area) throw new Error('ペンマスタにないPENです。');
    var date = parseInputDate(dateStr);
    var ds = toDateString(date);
    markQueuedMutation_();
    ss.getSheetByName('繁殖管理').appendRow([date, sn, penNo, '', '']);
    markSowHistoryDirty_();
    upsertCurrentRow_(ss, sn, {
      penNo: penNo,
      area: area,
      latestMoveDate: ds,
      breedingDoneDate: ''
    });
    invalidateInitialCache_();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

function recordBTValue(sowNo, bt, dateStr, authToken, heatSign) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = String(sowNo);
    var date = parseInputDate(dateStr);
    var ds = toDateString(date);
    if (heatSign !== undefined && typeof heatSign !== 'boolean') throw new Error('発情兆候を確認してください');
    var sheet = ss.getSheetByName('繁殖管理');
    var values = [date, sn, '', bt, ''];
    if (heatSign === true) {
      var heatColumn = ensureBtHeatSignColumn_(sheet);
      while (values.length < heatColumn) values.push('');
      values[heatColumn - 1] = '♥';
    }
    markQueuedMutation_();
    sheet.appendRow(values);
    markSowHistoryDirty_();
    addBtToCurrent_(ss, sn, bt, ds, heatSign);
    invalidateInitialCache_();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

function recordStatusChange(sowNo, status, dateStr, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = String(sowNo);
    var date = parseEditableRecordDate_(dateStr, '記録日');
    var ds = toDateString(date);
    if (isRetiredStatus_(status) && ds > toDateString(new Date())) throw new Error('廃用日は今日以前の日付を確認してください');
    var retirementPlan = isRetiredStatus_(status) ? prepareSowRetirementWrite_(ss, sn, date) : null;
    if (!ss.getSheetByName('繁殖管理')) throw new Error('繁殖管理シートが見つかりません');
    var retirementSync = retirementPlan ? applySowRetirementWrite_(retirementPlan) : null;
    markQueuedMutation_();
    ss.getSheetByName('繁殖管理').appendRow([date, sn, '', '', status]);
    markSowHistoryDirty_();
    if (isRetiredStatus_(status)) {
      removeCurrentRow_(ss, sn);
    } else if (status === '測定終了') {
      upsertCurrentRow_(ss, sn, { breedingDoneDate: ds });
    } else if (isPostMatingDoneStatus_(status)) {
      upsertCurrentRow_(ss, sn, { postMatingDoneDate: ds });
    } else if (isReheatCheckDoneStatus_(status)) {
      upsertCurrentRow_(ss, sn, { reheatDoneDate: ds });
    } else if (status === '妊娠鑑定済') {
      upsertCurrentRow_(ss, sn, { pregnancyDoneDate: ds, matingStatus: '妊娠鑑定済' });
    } else if (status === '空胎' || status === '流産') {
      if (status === '流産') writeAbortionDate_(ss, sn, date);
      upsertCurrentRow_(ss, sn, { emptyDate: ds, matingStatus: status });
    } else if (status === '通常') {
      upsertCurrentRow_(ss, sn, { matingStatus: '通常' });
    }
    invalidateInitialCache_();
    return { success: true, status: status, retirementSync: retirementSync };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

function recordMating(sowNo, dateStr, authToken, options) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = normalizeSowNo(sowNo);
    var date = parseEditableRecordDate_(dateStr, '種付日');
    var ds = toDateString(date);
    var matingSheet = ss.getSheetByName('種付');
    var breedingSheet = ss.getSheetByName('繁殖管理');
    if (!matingSheet || !breedingSheet) throw new Error('種付または繁殖管理シートが見つかりません');
    var semen = parseMatingSemen_(options, ds);
    if (options && options.semenCollectionDate && !semen) throw new Error('精液採取日を確認してください');
    if (semen && (!isFinite(semen.semenAgeDays) || semen.semenAgeDays < 0 || Math.floor(semen.semenAgeDays) !== semen.semenAgeDays)) throw new Error('精液日齢を確認してください');
    var maker = normalizeSemenMakerName_(options && options.semenMaker, 40);
    var columns = {}, values = {};
    if (semen) {
      columns = ensureMatingSemenHeaders_(matingSheet);
      values.collected = semen.semenCollectionDate; values.age = semen.semenAgeDays;
    }
    if (maker) { columns.maker = ensureMatingMakerColumn_(matingSheet); values.maker = maker; }
    appendNamedRecord_(matingSheet, [sn, date, '', ''], columns, values);
    breedingSheet.appendRow([date, sn, '', '', '通常']);
    markSowHistoryDirty_();
    // 通信待ちなどで入力順が逆転しても、すでに記録された後日の判定や分娩を取り消さない。
    upsertCurrentRow_(ss, sn, function(row) {
      if (row.latestMatingDate >= ds) return null;
      if (row.latestFarrowingDate >= ds || row.pregnancyDoneDate >= ds || row.emptyDate >= ds) {
        return { latestMatingDate: ds };
      }
      return { latestMatingDate: ds, matingStatus: '通常', breedingDoneDate: '',
        postMatingDoneDate: row.postMatingDoneDate >= ds ? row.postMatingDoneDate : '',
        reheatDoneDate: row.reheatDoneDate >= ds ? row.reheatDoneDate : '',
        pregnancyDoneDate: '', emptyDate: '' };
    });
    updateMatingMapCache_(sn, ds); invalidateInitialCache_();
    var result = { success: true };
    if (semen) { result.semenCollectionDate = semen.semenCollectionDate; result.semenAgeDays = semen.semenAgeDays; }
    if (maker) result.semenMaker = maker;
    return result;
  } catch (e) { return { success: false, error: e.message }; }
  finally { lock.releaseLock(); }
}

function recordFarrowing(sowNo, dateStr, totalBorn, stillBorn, authToken, stillBlack, sizeLevel, litterVar, memo) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet(), sn = normalizeSowNo(sowNo);
    var date = parseEditableRecordDate_(dateStr, '分娩日'), ds = toDateString(date);
    var total = parseEditableRecordCount_(totalBorn, '総産子数', 1);
    var legacy = stillBlack === undefined && sizeLevel === undefined;
    parseEditableRecordCount_(stillBorn, legacy ? '死産数' : '白子数', 0);
    if (!legacy) parseEditableRecordCount_(stillBlack, '黒子数', 0);
    var extras = parseFarrowingExtras_(legacy ? [sn, dateStr, total, stillBorn] : [sn, dateStr, total, stillBorn, stillBlack, sizeLevel, litterVar, memo]);
    if (extras.stillTotal > total) throw new Error('死産数は総産子数以下で入力してください');
    var sheet = ss.getSheetByName('分娩');
    var columns = ensureFarrowingAnalysisHeaders_(sheet);
    appendNamedRecord_(sheet, [sn, date, total, extras.stillTotal], columns, { white: extras.stillWhite, black: extras.stillBlack, size: extras.sizeLevel, variation: extras.litterVar, memo: extras.memo });
    markSowHistoryDirty_();
    upsertCurrentRow_(ss, sn, { latestFarrowingDate: ds, matingStatus: '', breedingDoneDate: '', postMatingDoneDate: '', reheatDoneDate: '', pregnancyDoneDate: '', emptyDate: '' });
    invalidateInitialCache_(); return { success: true };
  } catch (e) { return { success: false, error: e.message }; }
  finally { lock.releaseLock(); }
}

/**
 * 離乳記録と分娩舎から繁殖舎への移動を1操作で保存する。
 * 途中で失敗した場合は追加行を戻し、現在状況も元データから再構築する。
 */
function recordWeaning(sowNo, dateStr, weanedCount, targetPen, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = normalizeSowNo(sowNo);
    if (!sn) throw new Error('母豚Noを確認してください');

    var countText = weanedCount === null || weanedCount === undefined ? '' : String(weanedCount).trim();
    var count = Number(countText);
    if (countText === '' || !isFinite(count) || count < 0 || Math.floor(count) !== count) {
      throw new Error('離乳頭数を0以上の整数で入力してください');
    }

    var penNo = normalizePenNo(targetPen);
    var area = getPenAreaForCurrent_(ss, penNo);
    if (area !== '繁殖舎') throw new Error('移動先は繁殖舎のPENを指定してください');

    var inputDate = String(dateStr || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inputDate)) throw new Error('離乳日を確認してください');
    var date = parseInputDate(inputDate);
    if (isNaN(date.getTime()) || toDateString(date) !== inputDate) throw new Error('離乳日を確認してください');
    var ds = toDateString(date);

    var current = getCurrentStatusRows_(ss).filter(function(row) { return String(row.sowNo) === sn; })[0];
    if (!current || current.area !== '分娩舎') {
      throw new Error('No.' + sn + ' は現在、分娩舎にいません');
    }

    var weaningSheet = ss.getSheetByName('離乳');
    var breedingSheet = ss.getSheetByName('繁殖管理');
    if (!weaningSheet) throw new Error('離乳シートが見つかりません');
    if (!breedingSheet) throw new Error('繁殖管理シートが見つかりません');

    var cycle = nursingCycleForDate_(ss, { sowNo: sn, date: date, farrowDate: '' });
    var previousWeaning = findNursingWeaningInCycle_(weaningSheet, sn, cycle);
    if (previousWeaning && (previousWeaning.date !== ds || previousWeaning.weaned !== count)) {
      throw new Error('この分娩の離乳は登録済みです。母豚の履歴で内容を確認してください。場所の変更は移動から登録できます');
    }

    var weaningRow = weaningSheet.getLastRow() + 1;
    var breedingRow = breedingSheet.getLastRow() + 1;
    var wroteWeaning = false;
    var wroteBreeding = false;
    try {
      // An independent nursing weaning may already exist; preserve its death count, notes and formulas.
      if (!previousWeaning) {
        markQueuedMutation_();
        weaningSheet.getRange(weaningRow, 1, 1, 4).setValues([[sn, date, count, '']]);
        wroteWeaning = true;
      }
      markQueuedMutation_();
      breedingSheet.getRange(breedingRow, 1, 1, 5).setValues([[date, sn, penNo, '', '離乳']]);
      wroteBreeding = true;
      upsertCurrentRow_(ss, sn, {
        penNo: penNo,
        area: area,
        latestMoveDate: ds,
        matingStatus: '',
        breedingDoneDate: '',
        postMatingDoneDate: '',
        reheatDoneDate: '',
        pregnancyDoneDate: '',
        emptyDate: ''
      });
    } catch (writeError) {
      markQueuedMutation_();
      if (wroteBreeding && breedingSheet.getLastRow() >= breedingRow) breedingSheet.deleteRow(breedingRow);
      markQueuedMutation_();
      if (wroteWeaning && weaningSheet.getLastRow() >= weaningRow) weaningSheet.deleteRow(weaningRow);
      try { syncCurrentStatusForSow_(ss, sn); } catch (syncError) {}
      throw writeError;
    }

    try { invalidateInitialCache_(); } catch (cacheError) {}
    return { success: true, sowNo: sn, penNo: penNo, weanedCount: count, status: '離乳' };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

/** A nursing cycle has at most one weaning. Never infer a row from its position in history. */
function findUniqueNursingWeaning_(ss, sowNo, cycle) {
  var sheet = ss.getSheetByName('離乳');
  if (!sheet) return null;
  var rows = sheet.getDataRange().getValues(), header = rows[0] || [], found = null;
  var columns = namedColumns_(header, { memo: ['メモ', '備考'] });
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (normalizeSowNo(row[0]) !== sowNo) continue;
    var date = toDateString(row[1]);
    if (date < cycle.date || (cycle.nextDate && date >= cycle.nextDate)) continue;
    if (found) throw new Error('この分娩に離乳記録が複数あります。離乳シートを確認してください');
    if (!/^母豚(番号|No\.?)$/i.test(String(header[0]).trim()) ||
        String(header[1]).trim() !== '離乳日' || String(header[2]).trim() !== '離乳頭数' ||
        !/^((ほ|哺)育中の)?死亡(頭)?数$/.test(String(header[3]).trim()) ||
        header.filter(function(name) { return /^(メモ|備考)$/.test(String(name).trim()); }).length > 1) {
      throw new Error('離乳シートの列の並びとメモ・備考の見出しを確認してください');
    }
    found = {
      sheet: sheet, row: i + 1, values: row, memoColumn: columns.memo, date: date,
      weaned: Number(row[2]), deaths: Number(row[3] || 0), deathsBlank: row[3] === '' || row[3] == null,
      memo: String(namedValue_(row, columns, 'memo') || '').trim()
    };
  }
  return found;
}

function checkNursingWeaningDate_(ss, sn, cycle, newDate) {
  var nursing = getSheetData(ss, NURSING_SHEET_NAME), accidents = getSheetData(ss, 'ほ育事故');
  for (var i = 1; i < nursing.length; i++) {
    var row = nursing[i];
    if (normalizeSowNo(row[0]) !== sn) continue;
    var birth = toDateString(row[1]);
    if (birth && birth !== cycle.date) continue;
    if (toDateString(row[2]) > newDate) throw new Error('離乳日より後に哺乳の記録があります。里子・死亡・群編成の日付を確認してください');
  }
  for (var a = 1; a < accidents.length; a++) {
    if (normalizeSowNo(accidents[a][0]) === sn && toDateString(accidents[a][1]) > newDate) {
      throw new Error('離乳日より後にほ育事故の記録があります。死亡日を確認してください');
    }
  }
}

/** recordWeaning writes a marked move. On deletion retain the actual move, removing only its marker. */
function prepareNursingWeaningMove_(ss, sn, birth, oldDate, newDate, changes) {
  var sheet = ss.getSheetByName('繁殖管理');
  if (!sheet || sheet.getLastRow() < 2) return;
  var rows = sheet.getRange(1, 1, sheet.getLastRow(), 5).getValues(), link = 0, pen = '';
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (normalizeSowNo(row[1]) !== sn || String(row[4]).trim() !== '離乳') continue;
    var linkedDate = toDateString(row[0]);
    if (linkedDate && linkedDate < birth) continue;
    pen = normalizePenNo(row[2]);
    if (link || linkedDate !== oldDate || !pen || (row[3] !== '' && row[3] != null) ||
        getPenAreaForCurrent_(ss, pen) !== '繁殖舎') {
      throw new Error('離乳時の移動を特定できません。繁殖管理シートを確認してください');
    }
    link = i;
  }
  if (!link) return;
  if (!newDate) {
    changes.push({ sheet: sheet, row: link + 1, column: 5, before: [rows[link][4]], after: null });
    return;
  }
  var date = toDateString(newDate), lower = date < oldDate ? date : oldDate, upper = date > oldDate ? date : oldDate;
  var hasLaterMove = false;
  for (var j = 1; j < rows.length; j++) {
    if (j === link || normalizeSowNo(rows[j][1]) !== sn) continue;
    var moved = toDateString(rows[j][0]);
    if (isRetiredStatus_(rows[j][4]) && moved >= lower && moved <= upper) {
      throw new Error('離乳日の変更で廃用の記録と重なります。廃用日を確認してください');
    }
    if (!normalizePenNo(rows[j][2])) continue;
    if (moved >= lower && moved <= upper) throw new Error('離乳日の変更で別の移動と重なります。移動日を確認してください');
    if (moved > upper) hasLaterMove = true;
  }
  changes.push({ sheet: sheet, row: link + 1, column: 1, before: [rows[link][0]], after: [newDate] });
  // Only the last move can affect the current index. Do not rebuild it or reset later statuses.
  var current = ss.getSheetByName(CURRENT_STATUS_SHEET);
  if (hasLaterMove || !current || current.getLastRow() < 2) return;
  var data = current.getRange(1, 1, current.getLastRow(), 4).getValues(), seen = false;
  if (data[0].join('\t') !== CURRENT_STATUS_HEADERS.slice(0, 4).join('\t')) {
    throw new Error('母豚現在状況の列の並びを確認してください');
  }
  for (var k = 1; k < data.length; k++) {
    if (normalizeSowNo(data[k][0]) !== sn) continue;
    if (seen || currentDateStr_(data[k][3]) !== oldDate || normalizePenNo(data[k][1]) !== pen) {
      throw new Error('離乳時の移動と母豚現在状況が一致しません。移動記録を確認してください');
    }
    seen = true;
    changes.push({ sheet: current, row: k + 1, column: 4, before: [data[k][3]], after: [date] });
  }
}

/** Run under the offline queue's lock. Keep the prediction formulas and unrelated columns intact. */
function changeNursingWeaning_(ss, operation) {
  var args = operation.args, birth = args[1], previous = args[2], next = args[3];
  var input = parseNursingInput_(args[0], birth, previous.date, previous.weaned, 0);
  var sn = input.sowNo, cycle = nursingCycleForDate_(ss, input);
  if (!birth || cycle.duplicate || cycle.nextDate) throw new Error('最新の分娩記録を特定できません。分娩日を確認してください');
  var found = findUniqueNursingWeaning_(ss, sn, cycle);
  if (!found || found.date !== previous.date || found.weaned !== input.count ||
      found.deaths !== parseEditableRecordCount_(previous.deaths, '死亡頭数', 0) ||
      (previous.deathsBlank !== undefined && found.deathsBlank !== previous.deathsBlank) ||
      found.memo !== String(previous.memo || '').trim()) {
    throw new Error('離乳記録が変更されたか、見つかりません。再読み込みして確認してください');
  }
  var changes = [], values = found.values, memo = '', column = found.memoColumn;
  function changeCell(col, value) {
    changes.push({ sheet: found.sheet, row: found.row, column: col,
      before: [values[col - 1] == null ? '' : values[col - 1]], after: value === '' ? null : [value] });
  }
  if (next === null) {
    changes.push({ sheet: found.sheet, row: found.row, column: 1, before: values.slice(0, 4), after: null });
    prepareNursingWeaningMove_(ss, sn, birth, found.date, null, changes);
  } else {
    var updated = parseNursingInput_(sn, birth, next.date, next.weaned, 0);
    var deaths = parseEditableRecordCount_(next.deaths, '死亡頭数', 0);
    if (next.deathsBlank && deaths) throw new Error('死亡頭数を確認してください');
    if (found.date !== next.date) {
      if (next.date > toDateString(new Date())) throw new Error('離乳日は本日以前を指定してください');
      checkNursingWeaningDate_(ss, sn, cycle, next.date);
      prepareNursingWeaningMove_(ss, sn, birth, found.date, updated.date, changes);
      changeCell(2, updated.date);
    }
    if (found.weaned !== updated.count) changeCell(3, updated.count);
    var blank = next.deathsBlank === true ||
      (found.deathsBlank && !deaths && previous.deathsBlank === undefined && next.deathsBlank === undefined);
    if (found.deaths !== deaths || found.deathsBlank !== blank) changeCell(4, blank ? '' : deaths);
    memo = String(next.memo || '').trim();
  }
  if (memo !== found.memo || (next === null && column && values[column - 1] !== '')) {
    if (!column) {
      column = Math.max(4, values.length) + 1;
      changes.push({ sheet: found.sheet, row: 1, column: column, before: [''], after: ['備考'] });
    }
    changeCell(column, memo);
  }
  if (changes.length) {
    try { nursingChanges_(changes); }
    finally {
      try { invalidateSowHistory_(); } catch (historyError) {}
      try { invalidateInitialCache_(); } catch (cacheError) {}
    }
  }
  return { success: true };
}

/** 個体カードから種付日を修正する。 */
function updateMatingRecord(sowNo, oldDateStr, newDateStr, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = normalizeSowNo(sowNo);
    if (!sn) throw new Error('母豚Noを確認してください');
    var newDate = parseEditableRecordDate_(newDateStr, '種付日');
    var sheet = ss.getSheetByName('種付');
    if (!sheet) throw new Error('種付シートが見つかりません');
    var data = sheet.getDataRange().getValues();
    var targetRow = 0;
    var matchingRows = 0;
    var alreadyUpdated = false;
    for (var i = data.length - 1; i >= 1; i--) {
      if (normalizeSowNo(data[i][0]) !== sn) continue;
      var recordDate = toDateString(data[i][1]);
      if (recordDate === String(newDateStr)) alreadyUpdated = true;
      if (recordDate === String(oldDateStr)) {
        targetRow = i + 1;
        matchingRows++;
      }
    }
    if (matchingRows > 1) throw new Error('同じ日の種付記録が複数あります。対象を確認してください');
    if (!targetRow && !alreadyUpdated) return { success: false, error: '修正対象の種付記録が見つかりません' };

    var semenUpdate = null;
    if (targetRow) {
      var semenColumns = matingSemenColumns_(data[0] || []);
      var collectedValue = semenColumns.collected ? data[targetRow - 1][semenColumns.collected - 1] : '';
      if (collectedValue !== '' && collectedValue !== null && collectedValue !== undefined) {
        var collectedDate = parseEditableRecordDate_(toDateString(collectedValue), '精液採取日');
        var newAge = Math.round((newDate.getTime() - collectedDate.getTime()) / 86400000);
        if (newAge < 0) throw new Error('種付日は精液採取日以降で入力してください');
        semenUpdate = { column: semenColumns.age, age: newAge };
      }
    }
    markQueuedMutation_();
    if (targetRow) {
      if (semenUpdate && !semenUpdate.column) semenUpdate.column = ensureMatingSemenHeaders_(sheet).age;
      sheet.getRange(targetRow, 2).setValue(newDate);
      if (semenUpdate) sheet.getRange(targetRow, semenUpdate.column).setValue(semenUpdate.age);
    }

    // 種付登録時に同時作成した「通常」記録の日付も、見つかる場合は揃える。
    var breedingSheet = ss.getSheetByName('繁殖管理');
    if (breedingSheet) {
      var breedingData = breedingSheet.getDataRange().getValues();
      for (var j = breedingData.length - 1; j >= 1; j--) {
        var row = breedingData[j];
        if (normalizeSowNo(row[1]) !== sn) continue;
        if (toDateString(row[0]) !== String(oldDateStr)) continue;
        if (String(row[2] || '') || String(row[3] || '') || String(row[4] || '') !== '通常') continue;
        breedingSheet.getRange(j + 1, 1).setValue(newDate);
        break;
      }
    }

    try { getCache_().remove(CACHE_KEY_MATING); } catch (cacheError) {}
    syncCurrentStatusForSow_(ss, sn);
    if (typeof invalidateSowHistory_ === 'function') invalidateSowHistory_();
    invalidateInitialCache_();
    return { success: true, alreadyUpdated: !targetRow };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

/** 個体カードから分娩記録を修正する。 */
function updateFarrowingRecord(sowNo, oldDateStr, oldTotal, oldStill, newDateStr, newTotal, newStill, authToken) {
  requireAuth_(authToken);
  return updateLifecycleRecord_(
    '分娩', sowNo, oldDateStr, oldTotal, oldStill,
    newDateStr, newTotal, newStill, false
  );
}

/** 個体カードから離乳記録を修正する。 */
function updateWeaningRecord(sowNo, oldDateStr, oldWeaned, oldDeaths, newDateStr, newWeaned, newDeaths, authToken) {
  requireAuth_(authToken);
  return updateLifecycleRecord_(
    '離乳', sowNo, oldDateStr, oldWeaned, oldDeaths,
    newDateStr, newWeaned, newDeaths, true
  );
}

function updateLifecycleRecord_(sheetName, sowNo, oldDateStr, oldValue1, oldValue2,
                                newDateStr, newValue1, newValue2, updateWeaningMove) {
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = normalizeSowNo(sowNo);
    if (!sn) throw new Error('母豚Noを確認してください');
    var newDate = parseEditableRecordDate_(newDateStr, sheetName + '日');
    var value1 = parseEditableRecordCount_(newValue1, sheetName === '分娩' ? '総産子数' : '離乳頭数', sheetName === '分娩' ? 1 : 0);
    var value2 = parseEditableRecordCount_(newValue2, sheetName === '分娩' ? '死産数' : '死亡数', 0);
    if (sheetName === '分娩' && value2 > value1) throw new Error('死産数は総産子数以下で入力してください');

    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) throw new Error(sheetName + 'シートが見つかりません');
    var data = sheet.getDataRange().getValues();
    var targetRow = 0;
    var alreadyUpdated = false;
    for (var i = data.length - 1; i >= 1; i--) {
      var row = data[i];
      if (normalizeSowNo(row[0]) !== sn) continue;
      var recordDate = toDateString(row[1]);
      var recordValue1 = Number(row[2] || 0);
      var recordValue2 = Number(row[3] || 0);
      if (recordDate === String(newDateStr) && recordValue1 === value1 && recordValue2 === value2) {
        alreadyUpdated = true;
      }
      if (recordDate === String(oldDateStr) &&
          recordValue1 === Number(oldValue1 || 0) && recordValue2 === Number(oldValue2 || 0)) {
        targetRow = i + 1;
        break;
      }
    }
    if (!targetRow && !alreadyUpdated) {
      return { success: false, error: '修正対象の' + sheetName + '記録が見つかりません' };
    }

    var split = null;
    if (targetRow && sheetName === '分娩' && typeof namedColumns_ === 'function') {
      var columns = namedColumns_(data[0] || [], FARROWING_FIELDS);
      var white = namedValue_(data[targetRow - 1], columns, 'white'), black = namedValue_(data[targetRow - 1], columns, 'black');
      if (columns.white && columns.black && white !== '' && black !== '' && Number(white) + Number(black) === Number(oldValue2)) {
        if (value2 < Number(black)) throw new Error('死産数が保存済み黒子数より少ないため、白子・黒子の内訳を確認してください');
        split = { column: columns.white, value: value2 - Number(black) };
      }
    }
    var nursingDateChanges = null;
    if (targetRow && String(oldDateStr) !== String(newDateStr)) {
      if (sheetName === '分娩') nursingDateChanges = prepareNursingFarrowingDateChange_(ss, sn, String(oldDateStr), String(newDateStr), data, targetRow);
      if (sheetName === '離乳') validateWeaningCycleDateChange_(ss, sn, String(oldDateStr), String(newDateStr));
    }
    markQueuedMutation_();
    if (targetRow) sheet.getRange(targetRow, 2, 1, 3).setValues([[newDate, value1, value2]]);
    if (split) sheet.getRange(targetRow, split.column).setValue(split.value);
    if (nursingDateChanges) {
      nursingDateChanges.rows.forEach(function(rowNumber) { nursingDateChanges.sheet.getRange(rowNumber, 2).setValue(newDate); });
    }

    // 離乳登録時に同時作成した繁殖舎移動の日付も揃える。
    if (updateWeaningMove) {
      var breedingSheet = ss.getSheetByName('繁殖管理');
      if (breedingSheet) {
        var breedingData = breedingSheet.getDataRange().getValues();
        for (var j = breedingData.length - 1; j >= 1; j--) {
          var breedingRow = breedingData[j];
          if (normalizeSowNo(breedingRow[1]) !== sn) continue;
          if (toDateString(breedingRow[0]) !== String(oldDateStr)) continue;
          if (String(breedingRow[4] || '') !== '離乳') continue;
          breedingSheet.getRange(j + 1, 1).setValue(newDate);
          break;
        }
      }
    }

    syncCurrentStatusForSow_(ss, sn);
    if (typeof invalidateSowHistory_ === 'function') invalidateSowHistory_();
    invalidateInitialCache_();
    return { success: true, alreadyUpdated: !targetRow };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

/** 個体カードからBT値と測定日を修正する。 */
function updateBTRecord(sowNo, oldDateStr, oldBt, newDateStr, newBt, authToken, selection) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sn = normalizeSowNo(sowNo);
    if (!sn) throw new Error('母豚Noを確認してください');
    var newDate = parseEditableRecordDate_(newDateStr, '測定日');
    var bt = Number(newBt);
    if (!isFinite(bt) || bt <= 0) throw new Error('BT値を確認してください');

    var sheet = ss.getSheetByName('繁殖管理');
    if (!sheet) throw new Error('繁殖管理シートが見つかりません');
    var data = sheet.getDataRange().getValues();
    var targetRow = 0;
    var alreadyUpdated = false;
    var matchingRows = 0;
    var updatedMatches = 0;
    validateBtRecordSelection_(selection);
    var heatColumn = btHeatSignColumn_(data[0]);
    for (var i = data.length - 1; i >= 1; i--) {
      var row = data[i];
      if (normalizeSowNo(row[1]) !== sn) continue;
      var recordDate = toDateString(row[0]);
      var recordBt = Number(row[3]);
      if (recordDate === String(newDateStr) && Math.abs(recordBt - bt) <= 0.001 && btRecordSelectionMatches_(row, heatColumn, selection, true)) updatedMatches++;
      if (recordDate === String(oldDateStr) && Math.abs(recordBt - Number(oldBt)) <= 0.001 && btRecordSelectionMatches_(row, heatColumn, selection, false)) {
        targetRow = i + 1;
        matchingRows++;
      }
    }
    if (matchingRows > 1 || (!targetRow && updatedMatches > 1)) throw new Error('同じ条件のBT記録が複数あります。対象を確認してください');
    // New requests carry the old sign/fields, so a missing original is a conflict.
    // Their retries are handled by the operation journal; never infer success from another row.
    alreadyUpdated = !selection && updatedMatches === 1;
    if (!targetRow && !alreadyUpdated) return { success: false, error: '修正対象のBT記録が見つかりません' };

    if (targetRow) {
      markQueuedMutation_();
      sheet.getRange(targetRow, 1).setValue(newDate);
      sheet.getRange(targetRow, 4).setValue(bt);
      if (selection && typeof selection.heatSign === 'boolean') {
        if (!heatColumn && selection.heatSign) heatColumn = ensureBtHeatSignColumn_(sheet);
        if (heatColumn) sheet.getRange(targetRow, heatColumn).setValue(selection.heatSign ? '♥' : '');
      }
    }
    syncCurrentStatusForSow_(ss, sn);
    if (typeof invalidateSowHistory_ === 'function') invalidateSowHistory_();
    invalidateInitialCache_();
    return { success: true, alreadyUpdated: !targetRow };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

/** New clients compare the original sign/fields; old queues remain valid only for an unambiguous row. */
function validateBtRecordSelection_(selection) {
  if (selection === undefined) return;
  if (!selection || typeof selection !== 'object' || Array.isArray(selection) || typeof selection.oldHeatSign !== 'boolean') throw new Error('修正対象の発情兆候を確認してください');
  if (selection.heatSign !== undefined && typeof selection.heatSign !== 'boolean') throw new Error('発情兆候を確認してください');
  if (selection.oldPenNo !== undefined && typeof selection.oldPenNo !== 'string') throw new Error('修正前のペンNoを確認してください');
  if (selection.oldStatus !== undefined && typeof selection.oldStatus !== 'string') throw new Error('修正前の状態を確認してください');
}

function btRecordSelectionMatches_(row, heatColumn, selection, updated) {
  if (!selection) return true;
  var expected = updated && typeof selection.heatSign === 'boolean' ? selection.heatSign : selection.oldHeatSign;
  if ((heatColumn ? isBtHeatSign_(row[heatColumn - 1]) : false) !== expected) return false;
  if (selection.oldPenNo !== undefined && String(row[2] || '') !== selection.oldPenNo) return false;
  if (selection.oldStatus !== undefined && String(row[4] || '') !== selection.oldStatus) return false;
  return true;
}

function parseEditableRecordDate_(dateStr, label) {
  var input = String(dateStr || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) throw new Error(label + 'を確認してください');
  var date = parseInputDate(input);
  if (isNaN(date.getTime()) || toDateString(date) !== input) throw new Error(label + 'を確認してください');
  return date;
}

function parseEditableRecordCount_(value, label, minimum) {
  var text = value === null || value === undefined ? '' : String(value).trim();
  var number = Number(text);
  if (text === '' || !isFinite(number) || Math.floor(number) !== number || number < minimum) {
    throw new Error(label + 'を確認してください');
  }
  return number;
}

/** Validate every related date before the first write; nursing records use sow/date as their cycle key. */
function prepareNursingFarrowingDateChange_(ss, sn, oldDate, newDate, farrowingData, targetRow) {
  var lower = oldDate < newDate ? oldDate : newDate;
  var upper = oldDate > newDate ? oldDate : newDate;
  for (var f = 1; f < farrowingData.length; f++) {
    if (f + 1 === targetRow || normalizeSowNo(farrowingData[f][0]) !== sn) continue;
    var otherDate = toDateString(farrowingData[f][1]);
    if (otherDate >= lower && otherDate <= upper) throw new Error('同じ日または訂正区間に別の分娩記録があります。分娩日と哺乳記録を確認してください');
  }
  var nursingSheet = ss.getSheetByName('哺乳群編成');
  var rows = [];
  if (nursingSheet) {
    var nursingData = nursingSheet.getDataRange().getValues();
    for (var n = 1; n < nursingData.length; n++) {
      var entry = nursingData[n];
      if (normalizeSowNo(entry[0]) !== sn) continue;
      var cycleDate = toDateString(entry[1]), eventDate = toDateString(entry[2]);
      if (cycleDate === newDate) throw new Error('訂正先の分娩日に哺乳記録があります。関連する分娩日を確認してください');
      if (cycleDate === oldDate) {
        if (!eventDate || eventDate < newDate) throw new Error('哺乳記録日より後の分娩日には訂正できません。関連する日付を確認してください');
        rows.push(n + 1);
      } else if (!cycleDate && eventDate >= lower && eventDate < upper) {
        throw new Error('訂正によって哺乳記録の対象周期が変わります。関連する日付を確認してください');
      }
    }
  }
  // Legacy deaths and weaning records have no explicit farrowing key; do not silently move them between cycles.
  ['ほ育事故', '離乳'].forEach(function(name) {
    var relatedSheet = ss.getSheetByName(name);
    if (!relatedSheet) return;
    var related = relatedSheet.getDataRange().getValues();
    for (var i = 1; i < related.length; i++) {
      if (normalizeSowNo(related[i][0]) !== sn) continue;
      var date = toDateString(related[i][1]);
      if (date >= lower && date < upper) throw new Error(name + '記録の対象周期が変わるため、関連する分娩日を確認してください');
    }
  });
  return { sheet: nursingSheet, rows: rows };
}

function validateWeaningCycleDateChange_(ss, sn, oldDate, newDate) {
  var farrowingSheet = ss.getSheetByName('分娩');
  if (!farrowingSheet) return;
  var rows = farrowingSheet.getDataRange().getValues();
  var oldCycle = '', newCycle = '';
  for (var i = 1; i < rows.length; i++) {
    if (normalizeSowNo(rows[i][0]) !== sn) continue;
    var date = toDateString(rows[i][1]);
    if (date <= oldDate && date > oldCycle) oldCycle = date;
    if (date <= newDate && date > newCycle) newCycle = date;
  }
  if (oldCycle !== newCycle) throw new Error('分娩周期を跨ぐ離乳日の訂正です。関連する分娩日を確認してください');
}

/**
 * 種付シートの1行を削除（タイプミス修正用）
 * 末尾から検索して母豚No+日付一致の最初の行を削除
 * 同日に複数種付が記録された場合は末尾（最新）から1件のみ削除
 */
function deleteMatingRecord(sowNo, dateStr, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName('種付');
    var data = sheet.getDataRange().getValues();
    var sn = String(sowNo);

    for (var i = data.length - 1; i >= 1; i--) {
      var row = data[i];
      if (normalizeSowNo(row[0]) !== sn) continue;
      if (dateStr && toDateString(row[1]) !== dateStr) continue;

      markQueuedMutation_();

      sheet.deleteRow(i + 1);

      invalidateSowHistory_();
      // 種付Mapキャッシュは末尾200行から再構築されるので、削除後はリセット
      try { getCache_().remove(CACHE_KEY_MATING); } catch(e) {}
      syncCurrentStatusForSow_(ss, sn);
      invalidateInitialCache_();
      return { success: true };
    }
    return { success: false, error: '該当する種付記録が見つかりません' };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

function deleteFarrowingRecord(sowNo, dateStr, totalBorn, stillBorn, authToken) {
  requireAuth_(authToken);
  return deleteLifecycleRecord_('分娩', sowNo, dateStr, totalBorn, stillBorn);
}

function deleteWeaningRecord(sowNo, dateStr, weanedCount, deathCount, authToken) {
  requireAuth_(authToken);
  return deleteLifecycleRecord_('離乳', sowNo, dateStr, weanedCount, deathCount);
}

function deleteLifecycleRecord_(sheetName, sowNo, dateStr, value1, value2) {
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) return { success: false, error: sheetName + 'シートが見つかりません' };
    var data = sheet.getDataRange().getValues();
    var sn = String(sowNo);

    for (var i = data.length - 1; i >= 1; i--) {
      var row = data[i];
      if (normalizeSowNo(row[0]) !== sn) continue;
      if (dateStr && toDateString(row[1]) !== dateStr) continue;
      if (value1 !== null && value1 !== undefined && value1 !== '' && Number(row[2]) !== Number(value1)) continue;
      if (value2 !== null && value2 !== undefined && value2 !== '' && Number(row[3]) !== Number(value2)) continue;

      markQueuedMutation_();

      sheet.deleteRow(i + 1);

      invalidateSowHistory_();
      syncCurrentStatusForSow_(ss, sn);
      invalidateInitialCache_();
      return { success: true };
    }
    return { success: false, error: '該当する' + sheetName + '記録が見つかりません' };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

/**
 * 繁殖管理シートの1行を削除（タイプミス修正用）
 * 末尾から検索して最初に一致した行を削除
 */
function deleteBreedingRecord(sowNo, dateStr, penNo, bt, status, authToken, selection) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName('繁殖管理');
    var data = sheet.getDataRange().getValues();
    var sn = String(sowNo);
    validateBtRecordSelection_(selection);
    var heatColumn = btHeatSignColumn_(data[0]);
    var targets = [];

    for (var i = data.length - 1; i >= 1; i--) {
      var row = data[i];
      if (normalizeSowNo(row[1]) !== sn) continue;
      if (dateStr && toDateString(row[0]) !== dateStr) continue;
      if (penNo && String(row[2]) !== String(penNo)) continue;
      if (bt !== null && bt !== undefined && bt !== '' && Math.abs(Number(row[3]) - Number(bt)) > 0.001) continue;
      if (status && String(row[4]) !== String(status)) continue;
      if (!btRecordSelectionMatches_(row, heatColumn, selection, false)) continue;
      targets.push(i);
    }
    if (targets.length > 1) throw new Error('同じ条件の繁殖記録が複数あります。対象を確認してください');
    if (targets.length === 1) {
      var i = targets[0];
      var row = data[i];
      if (isRetiredStatus_(row[4])) throw new Error('廃用の取消は連携元台帳の日付も含めて確認してください。この画面からは削除できません');
      markQueuedMutation_();

      sheet.deleteRow(i + 1);

      invalidateSowHistory_();
      if (row[4] === '流産') undoAbortionDate_(ss, sn, row[0]);
      syncCurrentStatusForSow_(ss, sn);
      invalidateInitialCache_();
      return { success: true };
    }
    return { success: false, error: '該当する記録が見つかりません' };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

// ============================================================
//  ほ育事故
// ============================================================

/** ほ育事故シートの直近30件を取得（日付降順） */
function getRecentAccidents_(ss) {
  var sheet = ss.getSheetByName('ほ育事故');
  if (!sheet || sheet.getLastRow() <= 1) return [];
  var data = getSheetDataTail(ss, 'ほ育事故', 30);
  var result = [];
  var columns = namedColumns_(data[0] || [], ACCIDENT_FIELDS);
  for (var i = 1; i < data.length; i++) {
    var sowNo = normalizeSowNo(data[i][0]);
    var date = data[i][1];
    var count = Number(data[i][2]) || 0;
    if (!sowNo) continue;
    result.push({
      sowNo: sowNo,
      date: date instanceof Date ? toDateString(date) : String(date),
      count: count,
      cause: normalizeDeathCause_(namedValue_(data[i], columns, 'cause')) || '',
      weightKg: namedValue_(data[i], columns, 'weight') !== '' && namedValue_(data[i], columns, 'weight') !== undefined ? Number(namedValue_(data[i], columns, 'weight')) : '',
      memo: String(namedValue_(data[i], columns, 'memo') || '')
    });
  }
  result.sort(function(a, b) { return b.date.localeCompare(a.date); });
  return result;
}

/** ほ育事故を記録 シート列: [母豚No, 日付, 頭数] */
function recordNursingAccident(sowNo, dateStr, count, authToken, cause, weightKg, memo) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var sn = normalizeSowNo(sowNo), date = parseEditableRecordDate_(dateStr, '記録日');
    var number = parseEditableRecordCount_(count, '頭数', 1);
    var ss = getSpreadsheet(), sheet = ss.getSheetByName('ほ育事故');
    validateNursingCountAvailable_(ss, { sowNo: sn, date: date, farrowDate: '', count: number }, '死亡');
    if (!sheet) { markQueuedMutation_(); sheet = ss.insertSheet('ほ育事故'); }
    var columns = ensureAccidentAnalysisHeaders_(sheet);
    var weight = weightKg === '' || weightKg === undefined || weightKg === null ? '' : Number(weightKg);
    if (!isFinite(weight) || weight < 0) throw new Error('体重を確認してください');
    appendNamedRecord_(sheet, [sn, date, number], columns, { cause: normalizeDeathCause_(cause) || '', weight: weight, memo: String(memo || '') });
    invalidateInitialCache_(); return { success: true };
  } catch (e) { return { success: false, error: e.message }; }
  finally { lock.releaseLock(); }
}


function findAbortionMatingRow_(ss, sowNo, date) {
  var mating = getSheetData(ss, '種付');
  var latest = null;
  var rowIndex = 0;
  for (var i = 1; i < mating.length; i++) {
    var d = mating[i][1];
    if (normalizeSowNo(mating[i][0]) !== sowNo || !(d instanceof Date) || d > date) continue;
    if (!latest || d >= latest) { latest = d; rowIndex = i + 1; }
  }
  var farrowing = getSheetData(ss, '分娩');
  for (var j = 1; latest && j < farrowing.length; j++) {
    var f = farrowing[j][1];
    if (normalizeSowNo(farrowing[j][0]) === sowNo && f instanceof Date && f > latest && f <= date) return 0;
  }
  return rowIndex;
}


function writeAbortionDate_(ss, sowNo, date) {
  var rowIndex = findAbortionMatingRow_(ss, sowNo, date);
  if (rowIndex) {
    ss.getSheetByName('種付').getRange(rowIndex, 4).setValue(date);
    invalidateSowHistory_();
  }
  else console.log('流産: 有効な種付行なし No.' + sowNo);
}


function undoAbortionDate_(ss, sowNo, date) {
  var mating = getSheetData(ss, '種付');
  var breeding = getSheetData(ss, '繁殖管理');
  for (var i = 1; i < mating.length; i++) {
    if (normalizeSowNo(mating[i][0]) !== sowNo || toDateString(mating[i][3]) !== toDateString(date)) continue;
    var remaining = '';
    for (var j = 1; j < breeding.length; j++) {
      var row = breeding[j];
      if (normalizeSowNo(row[1]) !== sowNo || row[4] !== '流産' || !(row[0] instanceof Date)) continue;
      if (findAbortionMatingRow_(ss, sowNo, row[0]) === i + 1 && (!remaining || row[0] > remaining)) remaining = row[0];
    }
    ss.getSheetByName('種付').getRange(i + 1, 4).setValue(remaining);
    invalidateSowHistory_();
  }
}


function parseMatingSemen_(options, matingDateStr) {
  if (!options || typeof options.semenCollectionDate !== 'string') return null;
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(options.semenCollectionDate.trim());
  if (!m) return null;
  var collected = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (collected.getMonth() !== Number(m[2]) - 1 || collected.getDate() !== Number(m[3])) return null;
  var semenCollectionDate = m[1] + '-' + m[2] + '-' + m[3];
  var mate = parseInputDate(matingDateStr);
  var age = Math.round((mate.getTime() - collected.getTime()) / 86400000);
  if (options.semenAgeDays !== undefined && options.semenAgeDays !== null && options.semenAgeDays !== '' && Number(options.semenAgeDays) !== age) throw new Error('精液採取日と日齢を確認してください');
  return { semenCollectionDate: semenCollectionDate, semenAgeDays: age };
}

function matingSemenColumns_(header) {
  var result = { collected: 0, age: 0 };
  for (var i = 0; i < header.length; i++) {
    var name = String(header[i] || '').trim();
    if (name === '精液採取日') result.collected = i + 1;
    if (name === '精液日齢') result.age = i + 1;
  }
  return result;
}

function matingSemenFromRow_(row, columns) {
  if (!columns || !columns.collected || !row[columns.collected - 1]) return null;
  var collected = toDateString(row[columns.collected - 1]);
  var age = columns.age ? row[columns.age - 1] : '';
  if (age === '' || age === null || age === undefined) age = Math.round((parseInputDate(toDateString(row[1])).getTime() - parseInputDate(collected).getTime()) / 86400000);
  return { semenCollectionDate: collected, semenAgeDays: Number(age) };
}


function ensureMatingSemenHeaders_(sheet) {
  if (!sheet) throw new Error('種付シートが見つかりません');
  return ensureNamedColumns_(sheet, { collected: ['精液採取日'], age: ['精液日齢'] });
}

var MATING_SEMEN_HEADERS = ['精液採取日', '精液日齢'];


function deriveCurrentRowForSow_(ss, sowNo, source) {
  var sn = String(sowNo);
  var breeding = source ? source.breeding : getSheetData(ss, '繁殖管理');
  var mating = source ? source.mating : getSheetData(ss, '種付');
  var farrowing = source ? source.farrowing : getSheetData(ss, '分娩');
  var latestMating = latestDateForSow_(mating, 0, 1, sn);
  var latestFarrowing = latestDateForSow_(farrowing, 0, 1, sn);

  var latestPen = null;
  var latestStatus = null;
  var statusEvents = [];
  var btHistory = [];
  var heatColumn = btHeatSignColumn_(breeding[0]);
  for (var i = 1; i < breeding.length; i++) {
    var row = breeding[i];
    if (normalizeSowNo(row[1]) !== sn) continue;
    var d = row[0];
    if (!(d instanceof Date)) continue;
    var penNo = normalizePenNo(row[2]);
    var bt = row[3];
    var status = row[4] || '';
    if (penNo && (!latestPen || d >= latestPen.date)) {
      latestPen = { date: d, penNo: penNo, area: source ? (source.penAreas[penNo] || '') : getPenAreaForCurrent_(ss, penNo) };
    }
    if (status) {
      statusEvents.push({ date: d, status: status });
      if (!latestStatus || shouldReplaceStatus_(latestStatus, status, d)) {
        latestStatus = { date: d, status: status };
      }
    }
    if (bt !== '' && bt !== null && bt !== undefined) {
      btHistory.push(btHistoryEntry_(toDateString(d), bt, heatColumn ? row[heatColumn - 1] : false));
    }
  }

  if (!latestPen || (latestStatus && isRetiredStatus_(latestStatus.status))) {
    return null;
  }

  var latestMatingStr = latestMating ? toDateString(latestMating) : '';
  var latestFarrowingStr = latestFarrowing ? toDateString(latestFarrowing) : '';
  var activeMating = latestMating && (!latestFarrowing || latestMating >= latestFarrowing);
  var breedingDone = '';
  var postMatingDone = '';
  var reheatDone = '';
  var pregDone = '';
  var emptyDate = '';
  var emptyStatus = '';
  statusEvents.sort(function(a, b) { return a.date - b.date; });
  for (var j = 0; j < statusEvents.length; j++) {
    var ev = statusEvents[j];
    if (ev.status === '測定終了' && ev.date >= latestPen.date && (!latestMating || latestPen.date > latestMating)) {
      breedingDone = toDateString(ev.date);
    } else if (isPostMatingDoneStatus_(ev.status) && activeMating && ev.date >= latestMating) {
      postMatingDone = toDateString(ev.date);
    } else if (ev.status === '再発情確認終了' && activeMating && ev.date >= latestMating) {
      reheatDone = toDateString(ev.date);
    } else if (ev.status === '妊娠鑑定済' && activeMating && ev.date >= latestMating) {
      pregDone = toDateString(ev.date);
    } else if ((ev.status === '空胎' || ev.status === '流産') && activeMating && ev.date >= latestMating) {
      emptyDate = toDateString(ev.date);
      emptyStatus = ev.status;
    }
  }

  // 空胎・流産後の測定終了は、空胎/流産日（=最新種付以降）以降のものを保持する
  // （朝リストで測定終了から15日間だけ非表示にするため）。
  // 新しい種付より前の測定終了は emptyDate が付かないため持ち越さない。
  if (activeMating && (emptyStatus === '空胎' || emptyStatus === '流産') && emptyDate) {
    for (var k = 0; k < statusEvents.length; k++) {
      var doneEv = statusEvents[k];
      if (doneEv.status !== '測定終了') continue;
      var doneStr = toDateString(doneEv.date);
      if (doneStr >= emptyDate && doneStr > breedingDone) breedingDone = doneStr;
    }
  }

  var matingStatus = '';
  if (activeMating) {
    if (emptyDate) {
      matingStatus = emptyStatus;
      if (!reheatDone) reheatDone = emptyDate;
    } else if (pregDone) {
      matingStatus = '妊娠鑑定済';
      if (!reheatDone) reheatDone = pregDone;
    } else {
      matingStatus = '通常';
    }
  }
  btHistory.sort(function(a, b) { return String(b.date).localeCompare(String(a.date)); });
  return {
    sowNo: sn,
    penNo: latestPen.penNo,
    area: latestPen.area,
    latestMoveDate: toDateString(latestPen.date),
    latestMatingDate: latestMatingStr,
    latestFarrowingDate: latestFarrowingStr,
    matingStatus: matingStatus,
    breedingDoneDate: breedingDone,
    postMatingDoneDate: postMatingDone,
    reheatDoneDate: reheatDone,
    pregnancyDoneDate: pregDone,
    emptyDate: emptyDate,
    btHistory: btHistory.slice(0, 10)
  };
}

/** Build a compatible current view without touching source or index sheets. */
function deriveCurrentStatusRows_(ss) {
  var groups = Object.create(null);
  var definitions = [['繁殖管理', 'breeding', 1], ['種付', 'mating', 0], ['分娩', 'farrowing', 0]];
  var penAreas = Object.create(null);
  var pens = getSheetData(ss, 'ペンマスタ');
  for (var p = 1; p < pens.length; p++) penAreas[normalizePenNo(pens[p][0])] = String(pens[p][1] || '');
  definitions.forEach(function(definition) {
    var rows = getSheetData(ss, definition[0]);
    for (var i = 1; i < rows.length; i++) {
      var sowNo = normalizeSowNo(rows[i][definition[2]]);
      if (!sowNo) continue;
      if (!groups[sowNo]) groups[sowNo] = { breeding: [[]], mating: [[]], farrowing: [[]], penAreas: penAreas };
      groups[sowNo][definition[1]][0] = rows[0] || [];
      groups[sowNo][definition[1]].push(rows[i]);
    }
  });
  return Object.keys(groups).map(function(sowNo) { return deriveCurrentRowForSow_(ss, sowNo, groups[sowNo]); }).filter(function(row) { return !!row; });
}
