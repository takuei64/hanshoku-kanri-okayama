/**
 * 精液メーカー
 *
 * 「精液メーカー」シート: [メーカー名, 色, 有効]
 *   色はプリセットの日本語名（青/橙/緑/紫/赤/茶）。キーや16進でも読める。
 * 「種付」シート: 見出し「精液メーカー」の列にメーカー名を保存する。
 *   列はヘッダー名で探し、無ければ既存の最終列の右に足す。
 *   吉備のE～I列（分娩予定日・妊娠鑑定・備考・離乳予定・pen）は変更しない。
 */

var SEMEN_MAKER_SHEET = '精液メーカー';
var SEMEN_MAKER_HEADERS = ['メーカー名', '色', '有効'];
var MATING_MAKER_HEADER = '精液メーカー';
// 吉備の既存A～I列を予約し、新規項目はJ列以降に追加する。
var MATING_MAKER_MIN_COLUMN = 10;
var SEMEN_MAKER_MAX_NAME = 20;
var SEMEN_MAKER_MAX_COUNT = 30;
var SEMEN_MAKER_COLORS = [
  { key: 'blue', label: '青', hex: '#1967d2' },
  { key: 'orange', label: '橙', hex: '#c25e00' },
  { key: 'green', label: '緑', hex: '#137333' },
  { key: 'purple', label: '紫', hex: '#8430ce' },
  { key: 'red', label: '赤', hex: '#c5221f' },
  { key: 'brown', label: '茶', hex: '#6d4c41' }
];
// 初期選択肢。未設定のときだけ読み取り結果として返し、シートには自動保存しない。
var SEMEN_MAKER_DEFAULTS = [
  { name: '全農デュロック', color: 'blue', active: true },
  { name: 'ハイポーデュロック', color: 'orange', active: true }
];
// 初期値を入れた／利用者が保存した印。全部消した後に初期値を復活させないため。
var SEMEN_MAKER_SEEDED_PROPERTY = 'OKAYAMA_SEMEN_MAKER_SEEDED';

/** キー・日本語名・16進のどれでも色キーに直す。不明なら空（画面では灰色）。 */
function normalizeSemenMakerColor_(value) {
  var v = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  if (!v) return '';
  for (var i = 0; i < SEMEN_MAKER_COLORS.length; i++) {
    var c = SEMEN_MAKER_COLORS[i];
    if (v === c.key || v === c.label || v === c.hex) return c.key;
  }
  return '';
}

function semenMakerColorLabel_(key) {
  for (var i = 0; i < SEMEN_MAKER_COLORS.length; i++) {
    if (SEMEN_MAKER_COLORS[i].key === key) return SEMEN_MAKER_COLORS[i].label;
  }
  return '';
}

/** 文字列以外・空は ''。制御文字を除き、長すぎる名前は切る。 */
function normalizeSemenMakerName_(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLength || 40);
}

function isSemenMakerActive_(value) {
  if (value === false || value === 0) return false;
  var v = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return !(v === 'false' || v === '0' || v === '無効' || v === '停止' || v === 'いいえ');
}

/** 空・重複名を落とした一覧（最大30件）。 */
function normalizeSemenMakerList_(list) {
  var out = [];
  var seen = {};
  if (!Array.isArray(list)) return out;
  for (var i = 0; i < list.length && out.length < SEMEN_MAKER_MAX_COUNT; i++) {
    var item = list[i] || {};
    var name = normalizeSemenMakerName_(String(item.name === null || item.name === undefined ? '' : item.name), SEMEN_MAKER_MAX_NAME);
    if (!name || seen[name.toLowerCase()]) continue;
    seen[name.toLowerCase()] = true;
    out.push({ name: name, color: normalizeSemenMakerColor_(item.color), active: isSemenMakerActive_(item.active) });
  }
  return out;
}

/** 明示的な保存時だけ、シートが無ければ見出しを作る。 */
function ensureSemenMakerSheet_(ss) {
  var sheet = ss.getSheetByName(SEMEN_MAKER_SHEET);
  if (!sheet) {
    markQueuedMutation_();
    sheet = ss.insertSheet(SEMEN_MAKER_SHEET);
  }
  if (sheet.getLastRow() === 0) {
    markQueuedMutation_();
    sheet.getRange(1, 1, 1, SEMEN_MAKER_HEADERS.length).setValues([SEMEN_MAKER_HEADERS.slice()]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function semenMakerProps_() {
  try {
    return typeof PropertiesService !== 'undefined' ? PropertiesService.getScriptProperties() : null;
  } catch (e) { return null; }
}

function isSemenMakerSeeded_() {
  var props = semenMakerProps_();
  if (!props) return false;
  try { return props.getProperty(SEMEN_MAKER_SEEDED_PROPERTY) === '1'; } catch (e) { return false; }
}

function markSemenMakerSeeded_() {
  var props = semenMakerProps_();
  if (!props) return;
  try { props.setProperty(SEMEN_MAKER_SEEDED_PROPERTY, '1'); } catch (e) {}
}

/** シートを作らずに読む。create は従来呼び出しとの互換のため未使用。 */
function readSemenMakers_(ss, create) {
  // Reading initial data never creates sheets or overwrites the farm master.
  var sheet = ss.getSheetByName(SEMEN_MAKER_SHEET);
  if (!sheet || sheet.getLastRow() <= 1) return isSemenMakerSeeded_() ? [] : normalizeSemenMakerList_(SEMEN_MAKER_DEFAULTS);
  var lastRow = sheet.getLastRow();
  var values = sheet.getRange(2, 1, lastRow - 1, SEMEN_MAKER_HEADERS.length).getValues();
  return normalizeSemenMakerList_(values.map(function(r) {
    return { name: r[0], color: r[1], active: r[2] };
  }));
}

function getSemenMakers(authToken) {
  requireAuth_(authToken);
  return { success: true, makers: readSemenMakers_(getSpreadsheet(), false) };
}

/** 一覧全体を置き換える（追加・名前変更・色・有効/無効・削除）。過去の種付行は変えない。 */
function saveSemenMakers(list, authToken) {
  requireAuth_(authToken);
  if (!Array.isArray(list)) return { success: false, error: 'メーカー一覧が不正です' };
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var makers = normalizeSemenMakerList_(list);
    var sheet = ensureSemenMakerSheet_(getSpreadsheet());
    var width = SEMEN_MAKER_HEADERS.length;
    var lastRow = sheet.getLastRow();
    markQueuedMutation_();
    if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, width).clearContent();
    if (makers.length) {
      var rows = makers.map(function(m) { return [m.name, semenMakerColorLabel_(m.color), m.active]; });
      markQueuedMutation_();
      sheet.getRange(2, 1, rows.length, width).setValues(rows);
    }
    markSemenMakerSeeded_();
    invalidateInitialCache_();
    return { success: true, makers: makers };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

/** 見出し行から列番号（1始まり）を探す。無ければ 0。 */
function findHeaderColumn_(headerRow, name) {
  for (var i = 0; i < (headerRow || []).length; i++) {
    if (String(headerRow[i] === null || headerRow[i] === undefined ? '' : headerRow[i]).trim() === name) return i + 1;
  }
  return 0;
}

/**
 * 種付シートの「精液メーカー」列を返す。無ければ見出しを1セルだけ書いて作る。
 * 2026-09 の E1:F1 列数不一致を繰り返さないよう、getRange と setValues は常に 1行×1列。
 */
function ensureMatingMakerColumn_(sheet) {
  var lastCol = sheet.getLastColumn();
  if (lastCol > 0) {
    var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var found = findHeaderColumn_(header, MATING_MAKER_HEADER);
    if (found) return found;
  }
  var col = Math.max(lastCol + 1, MATING_MAKER_MIN_COLUMN);
  markQueuedMutation_();
  sheet.getRange(1, col, 1, 1).setValues([[MATING_MAKER_HEADER]]);
  return col;
}

/** 種付の最新周期（最新種付日から3日以内＝追い種付）のメーカーを一覧に付ける。 */
function attachSemenMakers_(ss, list, makers) {
  if (!list || !list.length) return;
  var data = getSheetDataTail(ss, '種付', EVENT_LOOKBACK_ROWS);
  var col = findHeaderColumn_(data[0] || [], MATING_MAKER_HEADER);
  if (!col) return;
  var colorByName = {};
  (makers || []).forEach(function(m) { colorByName[m.name] = m.color; });
  var bySow = {};
  for (var i = 1; i < data.length; i++) {
    var sowNo = normalizeSowNo(data[i][0]);
    var d = data[i][1];
    if (!sowNo || !(d instanceof Date)) continue;
    if (!bySow[sowNo]) bySow[sowNo] = [];
    bySow[sowNo].push({ t: d.getTime(), row: i, maker: normalizeSemenMakerName_(String(data[i][col - 1] || ''), 40) });
  }
  var windowMs = 3 * 86400000;
  for (var k = 0; k < list.length; k++) {
    var item = list[k];
    var entries = bySow[String(item.sowNo)];
    if (!entries || !entries.length) continue;
    // 新しい種付を先頭に（同日は後の行を新しいとみなす）
    entries.sort(function(a, b) { return b.t - a.t || b.row - a.row; });
    var latest = entries[0].t;
    var names = [];
    for (var e = 0; e < entries.length && entries[e].t >= latest - windowMs; e++) {
      if (entries[e].maker && names.indexOf(entries[e].maker) < 0) names.push(entries[e].maker);
    }
    if (!names.length) continue;
    item.semenMaker = names[0];
    item.semenMakerColor = colorByName[names[0]] || '';
    if (names.length > 1) {
      item.semenMakers = names.map(function(n) { return { name: n, color: colorByName[n] || '' }; });
    }
  }
}
