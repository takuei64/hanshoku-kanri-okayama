/**
 * ペン作業（子豚向け処置・母豚ワクチン）API
 *
 * シート: ペン作業 [日付, ペンNoまたは離乳日キー, 作業種別, 接種ロット, 頭数, 接種内容, 針種]
 * 対象ペン:
 *   - 分娩舎: 分娩日を起点に子豚処置と母豚ワクチンを管理
 *   - 交配舎（ペンマスタ上は「ストール」）: 種付日を起点に母豚ワクチンを管理
 *   - 離乳舎: 実際の離乳日ごとに、元の母豚の現在地とは独立して管理
 */

var PEN_TASK_MASTER_SHEET = '作業マスタ';
var WEANING_TASK_START = '2026-12-17';
var PEN_TASK_COLUMNS = ['日付', 'ペンNo', '作業種別', '接種ロット', '頭数', '接種内容', '針種'];

function publicPenTaskConfig_(config) {
  var result = { farrowingTypes: config.farrowingTypes, breedingTypes: config.breedingTypes, days: config.days };
  if (config.weaningTypes.length) result.weaningTypes = config.weaningTypes;
  return result;
}

function samePenTaskName_(a, b) {
  return String(a).normalize('NFKC').trim() === String(b).normalize('NFKC').trim();
}

function isWeaningTask_(name) {
  return name === '離乳後サーコ' || name === '離乳後丹毒生';
}

/** 作業マスターだけを最新のシートから読む。未送信記録や実施日は変更しない。 */
function getPenTaskMaster(authToken) {
  requireAuth_(authToken);
  var config = getPenTaskConfig_(getSpreadsheet());
  return publicPenTaskConfig_(config);
}

/** 初期一覧のキャッシュが有効でも、シートで更新した作業設定はすぐ反映する。 */
function attachFreshPenTaskMaster_(data) {
  var config = getPenTaskConfig_(getSpreadsheet());
  data.penTaskConfig = publicPenTaskConfig_(config);
  (data.penTaskList || []).forEach(function(pen) {
    var types = pen.areaType === 'weaning' ? config.weaningTypes :
      pen.areaType === 'breeding' ? config.breedingTypes : config.farrowingTypes;
    var taskMap = {}, oldTasks = pen.tasks || {};
    var penKey = String(pen.penNo);
    taskMap[penKey] = {};
    Object.keys(oldTasks).forEach(function(type) { taskMap[penKey][type] = oldTasks[type].date || ''; });
    pen.taskTypes = types.slice();
    // 無効化で実施日を捨てず、再有効化したときに戻せるよう履歴は保つ。
    var activeTasks = buildPenTaskStates_(taskMap, penKey, pen.startDate || '', pen.ageDays, types, config.days);
    pen.tasks = {};
    Object.keys(oldTasks).forEach(function(type) { pen.tasks[type] = oldTasks[type]; });
    Object.keys(activeTasks).forEach(function(type) { pen.tasks[type] = activeTasks[type]; });
  });
  return data;
}

/** 岡山農場固有の作業種別をシートから取得する。 */
function getPenTaskConfig_(ss) {
  var config = { farrowingTypes: [], breedingTypes: [], weaningTypes: [], days: {}, allTypes: {} };
  var sheet = ss.getSheetByName(PEN_TASK_MASTER_SHEET);
  if (!sheet || sheet.getLastRow() <= 1) return config;

  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getDisplayValues();
  var entries = [];
  for (var i = 0; i < rows.length; i++) {
    var area = String(rows[i][0] || '').trim();
    var type = String(rows[i][1] || '').trim();
    var dueDay = Number(rows[i][2]);
    var order = Number(rows[i][3]);
    var enabled = String(rows[i][4] || '').trim().toLowerCase();
    if (!type || enabled === 'false' || enabled === '0' || enabled === '無効' || enabled === 'いいえ') continue;
    var areaType = /分娩|子豚|farrow/i.test(area) ? 'farrowing' :
      (/繁殖|交配|種付|ストール|breed/i.test(area) ? 'breeding' : '');
    if (isWeaningTask_(type)) {
      areaType = 'weaning';
      // 旧マスターの21は日齢。移行後は離乳日を0日目にする。
      dueDay = 7;
    }
    if (!areaType) continue;
    entries.push({ areaType: areaType, type: type, dueDay: dueDay, order: order || 9999, row: i });
  }

  entries.sort(function(a, b) { return a.order - b.order || a.row - b.row; });
  entries.forEach(function(entry) {
    if (entry.areaType === 'weaning') config.weaningTypes.push(entry.type);
    if (entry.areaType === 'farrowing') config.farrowingTypes.push(entry.type);
    if (entry.areaType === 'breeding') config.breedingTypes.push(entry.type);
    config.days[entry.type] = entry.dueDay;
    config.allTypes[entry.type] = true;
  });
  return config;
}

/** ペン作業シートを取得（無ければ作成） */
function ensurePenTaskSheet_(ss) {
  var sheet = ss.getSheetByName('ペン作業');
  if (sheet) return sheet;
  markQueuedMutation_();
  sheet = ss.insertSheet('ペン作業');
  sheet.getRange(1, 1, 1, PEN_TASK_COLUMNS.length).setValues([PEN_TASK_COLUMNS])
    .setFontWeight('bold').setBackground('#9b59b6').setFontColor('#ffffff');
  sheet.getRange('A2:A').setNumberFormat('yyyy/mm/dd');
  sheet.setColumnWidth(1, 110);
  sheet.setColumnWidth(2, 80);
  sheet.setColumnWidth(3, 120);
  return sheet;
}

/**
 * 「ペンNo→{作業種別→最終実施日(yyyy-MM-dd)}」のマップを構築
 */
function getPenTaskMap_(ss) {
  var sheet = ss.getSheetByName('ペン作業');
  if (!sheet || sheet.getLastRow() <= 1) return {};
  // 一覧に不要な針使用歴用の列は読み込まない。
  var data = sheet.getRange(1, 1, sheet.getLastRow(), 3).getValues();
  var map = {};
  for (var i = 1; i < data.length; i++) {
    var date = data[i][0];
    var penNo = data[i][1];
    var type = data[i][2];
    if (!penNo || !type || !(date instanceof Date)) continue;
    var penKey = String(penNo);
    var ds = toDateString(date);
    if (!map[penKey]) map[penKey] = {};
    if (!map[penKey][type] || ds > map[penKey][type]) map[penKey][type] = ds;
  }
  return map;
}

/**
 * 指定ペン・ロットの作業状態を構築
 */
function buildPenTaskStates_(taskMap, penKey, startStr, ageDays, taskTypes, taskDays) {
  var tasks = {};
  // 無効中の作業も同じ周期の実施日は保持する。表示欄は taskTypes で制限する。
  var recorded = taskMap[penKey] || {};
  Object.keys(recorded).forEach(function(type) {
    var date = recorded[type];
    if (date && date >= startStr) tasks[type] = { date: date, state: 'done', dueDay: Number(taskDays[type]) || 0 };
  });
  for (var i = 0; i < taskTypes.length; i++) {
    var type = taskTypes[i];
    var doneDate = recorded[type] || '';
    // 半角・全角の表記変更で、実施済みのワクチンを再表示しない。
    Object.keys(recorded).forEach(function(key) {
      if (recorded[key] > doneDate && samePenTaskName_(key, type)) doneDate = recorded[key];
    });
    // 実施日が今回の分娩・種付より前なら、前ロットの記録として扱う
    if (doneDate && doneDate < startStr) doneDate = '';
    var dueDay = Number(taskDays[type]) || 0;
    var state = doneDate ? 'done' : (dueDay > 0 && ageDays >= dueDay ? 'overdue' : 'pending');
    tasks[type] = { date: doneDate, state: state, dueDay: dueDay };
  }
  return tasks;
}

function isBreedingPenInfo_(info) {
  var area = String(info.area || '').trim();
  return area === 'ストール' || area === '交配舎' || area === '種付舎' || area === '繁殖舎';
}

/**
 * 作業対象ペン一覧（行データ）を構築
 * 分娩舎と交配舎を別グループとして返す。
 */
function buildPenTaskList_(ss, parsed, latestFarrowingMap, latestMatingMap, taskConfig) {
  var taskMap = getPenTaskMap_(ss);
  taskConfig = taskConfig || getPenTaskConfig_(ss);
  var latestPen = parsed.latestPen;
  var latestStatus = parsed.latestStatus;
  var today = new Date();
  today.setHours(0, 0, 0, 0);

  var currentRowsBySow = {};
  var currentRows = parsed.currentRows || [];
  for (var cr = 0; cr < currentRows.length; cr++) {
    currentRowsBySow[String(currentRows[cr].sowNo)] = currentRows[cr];
  }

  // 分娩舎: 今回の実分娩だけを起点にする。予定日・入舎日は子豚の日齢に使わない。
  var farrowingGroups = {};
  // 交配舎: 種付日を起点に母豚ワクチンを管理
  var breedingGroups = {};

  for (var sowNo in latestPen) {
    if (isRetiredSow_(latestStatus, sowNo)) continue;
    var info = latestPen[sowNo];
    var penKey = String(info.penNo);

    if (info.area === '分娩舎') {
      var farrowStr = latestFarrowingMap[sowNo] || '';
      var farrowingMateStr = latestMatingMap && latestMatingMap[sowNo] || '';
      if (!farrowStr || (farrowingMateStr && farrowStr <= farrowingMateStr)) continue;
      if (!farrowingGroups[penKey]) {
        farrowingGroups[penKey] = {
          penNo: info.penNo, sows: [], latestFarrowStr: ''
        };
      }
      var fg = farrowingGroups[penKey];
      fg.sows.push(String(sowNo));
      if (farrowStr && farrowStr > fg.latestFarrowStr) fg.latestFarrowStr = farrowStr;
      continue;
    }

    if (!isBreedingPenInfo_(info)) continue;
    var mateStr = latestMatingMap && latestMatingMap[sowNo];
    if (!mateStr) continue;
    var latestFarrowStr = latestFarrowingMap[sowNo] || '';
    if (latestFarrowStr && latestFarrowStr > mateStr) continue;
    var currentRow = currentRowsBySow[String(sowNo)];
    if (latestStatus[sowNo] && /^(空胎|流産)$/.test(latestStatus[sowNo].status)) continue;
    if (currentRow && currentRow.emptyDate && currentRow.emptyDate >= mateStr) continue;

    if (!breedingGroups[penKey]) {
      breedingGroups[penKey] = { penNo: info.penNo, sows: [], latestMatingStr: '' };
    }
    var bg = breedingGroups[penKey];
    bg.sows.push(String(sowNo));
    if (mateStr > bg.latestMatingStr) bg.latestMatingStr = mateStr;
  }

  var result = [];
  for (var farrowingPenKey in farrowingGroups) {
    var f = farrowingGroups[farrowingPenKey];
    var farrowingStartStr = f.latestFarrowStr;
    if (!farrowingStartStr) continue;
    var fp = farrowingStartStr.split('-');
    var farrowingStartDate = new Date(Number(fp[0]), Number(fp[1]) - 1, Number(fp[2]));
    var farrowingAgeDays = daysBetween(farrowingStartDate, today);
    if (farrowingAgeDays < 0 || farrowingAgeDays > 50) continue;
    result.push({
      areaType: 'farrowing',
      penNo: f.penNo,
      sows: f.sows.sort(function(a, b) { return (parseInt(a) || 0) - (parseInt(b) || 0); }),
      startDate: farrowingStartStr,
      startSource: 'farrow',
      ageDays: farrowingAgeDays,
      dayLabel: '日齢',
      taskTypes: taskConfig.farrowingTypes.slice(),
      tasks: buildPenTaskStates_(taskMap, farrowingPenKey, farrowingStartStr, farrowingAgeDays, taskConfig.farrowingTypes, taskConfig.days)
    });
  }

  for (var breedingPenKey in breedingGroups) {
    var b = breedingGroups[breedingPenKey];
    var bp = b.latestMatingStr.split('-');
    var breedingStartDate = new Date(Number(bp[0]), Number(bp[1]) - 1, Number(bp[2]));
    var matingDays = daysBetween(breedingStartDate, today);
    if (matingDays < 0 || matingDays > 150) continue;
    result.push({
      areaType: 'breeding',
      penNo: b.penNo,
      sows: b.sows.sort(function(a, b) { return (parseInt(a) || 0) - (parseInt(b) || 0); }),
      startDate: b.latestMatingStr,
      startSource: 'mating',
      ageDays: matingDays,
      dayLabel: '種付後',
      taskTypes: taskConfig.breedingTypes.slice(),
      tasks: buildPenTaskStates_(taskMap, breedingPenKey, b.latestMatingStr, matingDays, taskConfig.breedingTypes, taskConfig.days)
    });
  }

  if (taskConfig.weaningTypes.length) {
    var lots = weaningTaskLots_(ss);
    var todayStr = toDateString(new Date());
    Object.keys(lots).forEach(function(date) {
      var lot = lots[date];
      var age = (Date.parse(todayStr) - Date.parse(date)) / 86400000;
      if (!Number.isInteger(age) || age < 0) return;
      var key = '離乳:' + date;
      var tasks = buildPenTaskStates_(taskMap, key, date, age, taskConfig.weaningTypes, taskConfig.days);
      // 未実施のまま一覧から消さない。古い完了分だけ通信対象から外す。
      if (age > 60 && taskConfig.weaningTypes.every(function(type) {
        return tasks[type].date && Date.parse(todayStr) - Date.parse(tasks[type].date) >= 7 * 86400000;
      })) return;
      result.push({ penNo: key, areaType: 'weaning', startDate: date, startSource: 'weaning', ageDays: age,
        dayLabel: '離乳後', sows: Object.keys(lot.counts).sort(), counts: lot.counts, headCount: lot.headCount,
        taskTypes: taskConfig.weaningTypes.slice(),
        tasks: tasks });
    });
  }
  var order = { farrowing: 0, weaning: 1, breeding: 2 };
  result.sort(function(a, b) {
    if (a.areaType !== b.areaType) return order[a.areaType] - order[b.areaType];
    if (a.areaType === 'weaning') return a.startDate.localeCompare(b.startDate);
    return (parseInt(a.penNo) || 99999) - (parseInt(b.penNo) || 99999);
  });
  return result;
}

/**
 * 【デバッグ】ペン作業の起点日と日齢を可視化
 */
function debugPenTaskAge_() {
  var ss = getSpreadsheet();
  var breedingData = getSheetData(ss, '繁殖管理');
  var penMaster = getSheetData(ss, 'ペンマスタ');
  var penAreaMap = {};
  for (var i = 1; i < penMaster.length; i++) {
    var masterPenNo = normalizePenNo(penMaster[i][0]);
    if (masterPenNo) penAreaMap[masterPenNo] = penMaster[i][1];
  }
  var parsed = parseBreedingData_(breedingData, penAreaMap);
  var latestFarrowingMap = getLatestFarrowingMap_(ss);
  var latestMatingMap = getLatestMatingMap_();
  var list = buildPenTaskList_(ss, parsed, latestFarrowingMap, latestMatingMap);
  var lines = ['=== ペン作業 表示対象 ' + list.length + '件 ==='];
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    var src = p.startSource === 'weaning' ? '離乳' : p.startSource === 'farrow' ? '分娩' : p.startSource === 'estimated' ? '推定' :
      p.startSource === 'mating' ? '種付' : '移動';
    lines.push('Pen ' + p.penNo + ' 起点=' + p.startDate + '(' + src + ') ' +
      (p.dayLabel || '日齢') + p.ageDays + '日 母豚[' + p.sows.join(',') + ']');
  }
  return lines.join('\n');
}

// 実際の離乳日単位。母豚の移動・廃用後も離乳台帳の頭数を使う。
function weaningTaskLots_(ss) {
  var sheet = ss.getSheetByName('離乳'), lots = Object.create(null);
  var last = sheet && sheet.getLastRow();
  if (!last || last < 2) return lots;
  sheet.getRange(2, 1, last - 1, 3).getValues().forEach(function(row) {
    var date = currentDateStr_(row[1]);
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || date < WEANING_TASK_START) return;
    var sow = normalizeSowNo(row[0]), n = Number(row[2]);
    if (!sow || !Number.isSafeInteger(n) || n <= 0) return;
    var lot = lots[date] || (lots[date] = { counts: Object.create(null), headCount: 0 });
    if (lot.counts[sow]) { lot.ambiguous = true; return; }
    lot.counts[sow] = n;
    lot.headCount += n;
  });
  return lots;
}

// 実施日時点の対象母豚を照合。過去日の入力は当時の移動履歴を参照する。
function treatedSows_(ss, penKey, day) {
  var bySow = Object.create(null), current = getCurrentStatusRows_(ss);
  current.forEach(function(r) {
    if (String(r.penNo) === penKey && r.latestMoveDate && r.latestMoveDate <= day) bySow[r.sowNo] = true;
  });
  if (!Object.keys(bySow).length || day < toDateString(new Date())) {
    var sheet = ss.getSheetByName('繁殖管理');
    var last = sheet && sheet.getLastRow();
    if (last > 1) {
      var positions = Object.create(null);
      sheet.getRange(2, 1, last - 1, 5).getValues().forEach(function(row) {
        if (!row[2] && !isRetiredStatus_(row[4])) return;
        var sow = normalizeSowNo(row[1]), date = currentDateStr_(row[0]);
        if (!sow || !date || date > day || (positions[sow] && positions[sow].date > date)) return;
        positions[sow] = { date: date, pen: isRetiredStatus_(row[4]) ? '' : normalizePenNo(row[2]) };
      });
      Object.keys(positions).forEach(function(sn) { bySow[sn] = positions[sn].pen === penKey; });
    }
  }
  return Object.keys(bySow).filter(function(sn) { return bySow[sn]; }).sort();
}

// 里子と死亡は実施日まで。事故と哺乳履歴を照合し、同じ死亡は一度だけ引く。
function treatedPigletCount_(ss, sows, day) {
  if (!sows.length) return '要確認';
  var births = getSheetData(ss, '分娩');
  var events = getSheetData(ss, NURSING_SHEET_NAME).filter(function(r, i) { return !i || toDateString(r[2]) <= day; });
  var accidents = getSheetData(ss, 'ほ育事故').filter(function(r, i) { return !i || toDateString(r[1]) <= day; });
  var count = 0;
  for (var i = 0; i < sows.length; i++) {
    var sn = sows[i], cycle;
    try { cycle = nursingCycleForDate_(ss, { sowNo: sn, date: day }, births); }
    catch (e) { return '要確認'; }
    if (cycle.duplicate || Date.parse(day) - Date.parse(cycle.date) > 50 * 86400000) return '要確認';
    count += nursingBalance_(sn, cycle, events, accidents);
  }
  return count || '要確認';
}

// 針使用歴用の値は実施行と一緒に固定。別の書き込みを行わず、作業の取消にも連動。
function penTaskDoses_(ss, key, types, date, config) {
  var day = toDateString(date);
  var isLot = /^離乳:\d{4}-\d\d-\d\d$/.test(key);
  if (!isLot && !/^\d+$/.test(key)) throw new Error('ペン番号または離乳日を確認してください');
  var targetDate = isLot ? key.slice(3) : '';
  var lot, sows, nursingCount;
  if (isLot) {
    lot = weaningTaskLots_(ss)[targetDate];
    if (!lot || lot.ambiguous || day < targetDate || day > toDateString(new Date())) {
      throw new Error('離乳日・離乳頭数・接種日を確認してください');
    }
    var existing = getPenTaskMap_(ss)[key] || {};
    if (types.some(function(name) { return existing[name]; })) {
      throw new Error('同じ離乳日の接種がすでに登録されています。最新の作業一覧を確認してください');
    }
  }
  return types.map(function(type) {
    if (isLot !== isWeaningTask_(type)) throw new Error('離乳後の接種は離乳舎で登録してください。対象を確認してください');
    var row = [date, isLot ? key : Number(key), type];
    if (isLot) return row.concat(['離乳 ' + targetDate, lot.headCount, type, 18]);
    if (type === '去勢' || type === '鉄剤' || type === '豚熱') {
      if (!nursingCount) {
        sows = sows || treatedSows_(ss, key, day);
        nursingCount = treatedPigletCount_(ss, sows, day);
      }
      return row.concat(['分娩ペン ' + key, nursingCount, type === '去勢' ? '鉄剤' : type, 20]);
    }
    if (config.breedingTypes.indexOf(type) >= 0) {
      sows = sows || treatedSows_(ss, key, day);
      return row.concat([sows.length ? '母豚 ' + sows.join('・') : '要確認（ペン' + key + '）', sows.length || '要確認', type, 16]);
    }
    return row.concat(['', '', '', '']);
  });
}

/**
 * 作業を記録（複数種別を一括）
 * @param {string|number} penNo ペン番号
 * @param {Array<string>} types 作業種別配列
 * @param {string} dateStr 'yyyy-MM-dd'
 */
function recordPenTasks(penNo, types, dateStr, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var taskConfig = getPenTaskConfig_(ss);
    var date = parseInputDate(dateStr);
    var selected = [];
    if (!dateStr || toDateString(date) !== dateStr) throw new Error('実施日を確認してください');
    for (var i = 0; i < types.length; i++) {
      var requested = String(types[i] || '').trim();
      var type = Object.keys(taskConfig.allTypes).find(function(t) { return samePenTaskName_(t, requested); });
      if (!type || selected.indexOf(type) !== -1) throw new Error('作業マスタと選択項目を確認してください');
      selected.push(type);
    }
    var rows = penTaskDoses_(ss, String(penNo), selected, date, taskConfig);
    if (rows.length === 0) return { success: false, error: '作業種別が選択されていません' };
    var sheet = ensurePenTaskSheet_(ss);
    markQueuedMutation_();
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, PEN_TASK_COLUMNS.length).setValues(rows);
    invalidateInitialCache_();
    return { success: true, count: rows.length };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}

/**
 * 作業記録を1件削除（取消用）
 */
function deletePenTask(penNo, type, dateStr, authToken) {
  requireAuth_(authToken);
  var lock = getQueuedWriteLock_();
  try {
    lock.waitLock(10000);
    var ss = getSpreadsheet();
    var sheet = ensurePenTaskSheet_(ss);
    if (sheet.getLastRow() <= 1) return { success: false, error: '記録なし' };
    var data = sheet.getDataRange().getValues();
    var penKey = String(penNo);
    for (var i = data.length - 1; i >= 1; i--) {
      var row = data[i];
      if (String(row[1]) !== penKey) continue;
      if (!samePenTaskName_(row[2], type)) continue;
      if (dateStr && toDateString(row[0]) !== dateStr) continue;
      markQueuedMutation_();
      sheet.deleteRow(i + 1);
      invalidateInitialCache_();
      return { success: true };
    }
    return { success: false, error: '該当する記録が見つかりません' };
  } catch (e) {
    return { success: false, error: e.message };
  } finally { lock.releaseLock(); }
}
