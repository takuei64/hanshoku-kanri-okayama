/**
 * 今日の種付リスト（種付チェック）
 *
 * シート: 種付リスト [日付, 母豚No, ペンNo, 区分, 登録日時]
 * 現場で「今日打つ豚」をピックアップするだけの記録。種付シート（実績）とは連携しない。
 * 初回データの15分キャッシュは消さず、専用の小さなキャッシュだけ更新する
 * （チェックのたびに一覧全体を作り直して重くならないようにするため）。
 */

var MATING_PLAN_SHEET = '種付リスト';
var MATING_PLAN_HEADERS = ['日付', '母豚No', 'ペンNo', '区分', '登録日時'];
var CACHE_KEY_MATING_PLAN = 'matingPlan_v1';
var MATING_PLAN_TAIL_ROWS = 300;
var MATING_PLAN_KEEP_DAYS = 3;

function ensureMatingPlanSheet_(ss) {
  var sheet = ss.getSheetByName(MATING_PLAN_SHEET);
  if (sheet) return sheet;
  markQueuedMutation_();
  sheet = ss.insertSheet(MATING_PLAN_SHEET);
  sheet.getRange(1, 1, 1, MATING_PLAN_HEADERS.length).setValues([MATING_PLAN_HEADERS]);
  sheet.getRange(1, 1, 1, MATING_PLAN_HEADERS.length)
    .setFontWeight('bold').setBackground('#c5221f').setFontColor('#ffffff');
  sheet.setFrozenRows(1);
  sheet.getRange('A2:A').setNumberFormat('yyyy/mm/dd');
  sheet.getRange('E2:E').setNumberFormat('yyyy/mm/dd hh:mm');
  return sheet;
}

/** 直近数日分の種付リスト（古い日付は返さない）。端末側で今日の分だけ使う。 */
function readMatingPlanList_(ss) {
  var sheet = ss.getSheetByName(MATING_PLAN_SHEET);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  var start = Math.max(2, lastRow - MATING_PLAN_TAIL_ROWS + 1);
  var data = sheet.getRange(start, 1, lastRow - start + 1, MATING_PLAN_HEADERS.length).getValues();
  var oldest = Utilities.formatDate(new Date(Date.now() - MATING_PLAN_KEEP_DAYS * 86400000), 'Asia/Tokyo', 'yyyy-MM-dd');
  var list = [];
  for (var i = 0; i < data.length; i++) {
    var date = currentDateStr_(data[i][0]);
    var sowNo = normalizeSowNo(data[i][1]);
    if (!date || !sowNo || date < oldest) continue;
    list.push({
      date: date,
      sowNo: sowNo,
      penNo: normalizePenNo(data[i][2]),
      kind: String(data[i][3] || ''),
      at: data[i][4] instanceof Date ? Utilities.formatDate(data[i][4], 'Asia/Tokyo', 'HH:mm') : ''
    });
  }
  return list;
}

function getMatingPlanListCached_() {
  var cache = getCache_();
  try {
    var cached = cache.get(CACHE_KEY_MATING_PLAN);
    if (cached) return JSON.parse(cached);
  } catch (e) {}
  var list = [];
  try {
    list = readMatingPlanList_(getSpreadsheet());
    cache.put(CACHE_KEY_MATING_PLAN, JSON.stringify(list), CACHE_TTL_MATING);
  } catch (readError) {
    console.log('種付リスト読込をスキップ: ' + readError.message);
  }
  return list;
}

function invalidateMatingPlanCache_() {
  try { getCache_().remove(CACHE_KEY_MATING_PLAN); } catch (e) {}
}

/** 初回データ・更新データに種付リストを付ける（初回データのキャッシュには含めない）。 */
function attachMatingPlan_(data) {
  if (!data || typeof data !== 'object') return data;
  var active = Object.create(null);
  (data.locationList || []).forEach(function(row) {
    if (!isRetiredStatus_(row.status)) active[normalizeSowNo(row.sowNo)] = true;
  });
  data.matingPlanList = getMatingPlanListCached_().filter(function(row) { return !!active[normalizeSowNo(row.sowNo)]; });
  return data;
}

/** 種付チェックを付ける。同じ日・同じ母豚が既にあれば追加しない。 */
function recordMatingPlan(sowNo, penNo, dateStr, kind, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    sowNo = normalizeSowNo(sowNo);
    if (!sowNo) return { success: false, error: '母豚Noがありません' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return { success: false, error: '日付が不正です' };
    var ss = getSpreadsheet();
    var sheet = ensureMatingPlanSheet_(ss);
    var current = readMatingPlanList_(ss);
    for (var i = 0; i < current.length; i++) {
      if (current[i].date === dateStr && current[i].sowNo === sowNo) {
        invalidateMatingPlanCache_();
        return { success: true, duplicate: true };
      }
    }
    var pen = normalizePenNo(penNo);
    markQueuedMutation_();
    sheet.appendRow([parseInputDate(dateStr), Number(sowNo) || sowNo, Number(pen) || pen, String(kind || ''), new Date()]);
    invalidateMatingPlanCache_();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  } finally {
    lock.releaseLock();
  }
}

/** 種付チェックを外す。同じ日・同じ母豚の行をすべて消す（無ければ成功扱い）。 */
function deleteMatingPlan(sowNo, dateStr, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    sowNo = normalizeSowNo(sowNo);
    var ss = getSpreadsheet();
    var sheet = ensureMatingPlanSheet_(ss);
    var lastRow = sheet.getLastRow();
    var removed = 0;
    if (lastRow > 1) {
      var start = Math.max(2, lastRow - MATING_PLAN_TAIL_ROWS + 1);
      var data = sheet.getRange(start, 1, lastRow - start + 1, 2).getValues();
      for (var i = data.length - 1; i >= 0; i--) {
        if (currentDateStr_(data[i][0]) === dateStr && normalizeSowNo(data[i][1]) === sowNo) {
          markQueuedMutation_();
          sheet.deleteRow(start + i);
          removed++;
        }
      }
    }
    invalidateMatingPlanCache_();
    return { success: true, removed: removed };
  } catch (e) {
    return { success: false, error: e.message };
  } finally {
    lock.releaseLock();
  }
}
