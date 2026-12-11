/**
 * 分娩・保育死亡の分析用項目、種付ロット帳票
 */

var FARROWING_ANALYSIS_HEADERS = [
  '母豚No', '日付', '総産子数', '死産数', '死産白子', '死産黒子',
  'サイズ感', 'ばらつき', 'メモ'
];

var ACCIDENT_ANALYSIS_HEADERS = [
  '母豚No', '日付', '頭数', '原因', '体重kg', 'メモ'
];

var DEATH_CAUSE_OPTIONS = ['虚弱', '圧死', '下痢', 'その他'];
var MATING_LOT_MONTH_LIMIT = 24;

function ensureFarrowingAnalysisHeaders_(sheet) {
  if (!sheet) throw new Error('分娩シートが見つかりません');
  if (!sheet.getLastRow()) { markQueuedMutation_(); sheet.getRange(1, 1, 1, 4).setValues([FARROWING_ANALYSIS_HEADERS.slice(0, 4)]); }
  return ensureNamedColumns_(sheet, FARROWING_FIELDS);
}

function ensureAccidentAnalysisHeaders_(sheet) {
  if (!sheet) throw new Error('ほ育事故シートが見つかりません');
  if (!sheet.getLastRow()) { markQueuedMutation_(); sheet.getRange(1, 1, 1, 3).setValues([ACCIDENT_ANALYSIS_HEADERS.slice(0, 3)]); }
  return ensureNamedColumns_(sheet, ACCIDENT_FIELDS);
}

function normalizeDeathCause_(value) {
  var s = String(value || '').trim();
  if (!s) return '';
  for (var i = 0; i < DEATH_CAUSE_OPTIONS.length; i++) {
    if (s === DEATH_CAUSE_OPTIONS[i]) return s;
  }
  return 'その他';
}

function parseFarrowingExtras_(args) {
  if (!args || args.length < 4) {
    return { stillTotal: 0, stillWhite: 0, stillBlack: 0, sizeLevel: '', litterVar: '', memo: '' };
  }
  if (args.length >= 8) {
    var sw = Number(args[3]) || 0;
    var sb = Number(args[4]) || 0;
    return {
      stillTotal: sw + sb,
      stillWhite: sw,
      stillBlack: sb,
      sizeLevel: String(args[5] || '').trim(),
      litterVar: String(args[6] || '').trim(),
      memo: String(args[7] || '').trim()
    };
  }
  var legacyStill = Number(args[3]) || 0;
  return {
    stillTotal: legacyStill,
    stillWhite: 0,
    stillBlack: 0,
    sizeLevel: '',
    litterVar: '',
    memo: ''
  };
}

function formatYearMonthJa_(ym) {
  var p = String(ym || '').split('-');
  if (p.length < 2) return ym;
  return p[0] + '年' + parseInt(p[1], 10) + '月';
}

function avgTotalBorn_(records) {
  if (!records || !records.length) return null;
  var sum = 0;
  for (var i = 0; i < records.length; i++) sum += records[i].totalBorn || 0;
  return Math.round((sum / records.length) * 10) / 10;
}

function buildFarrowingHistoryBySow_(ss) {
  var sheet = ss.getSheetByName('分娩');
  var map = {};
  if (!sheet || sheet.getLastRow() <= 1) return map;
  var colCount = Math.max(sheet.getLastColumn(), FARROWING_ANALYSIS_HEADERS.length);
  var data = sheet.getRange(1, 1, sheet.getLastRow(), colCount).getValues();
  var columns = namedColumns_(data[0] || [], FARROWING_FIELDS);
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var sowNo = normalizeSowNo(row[0]);
    if (!sowNo) continue;
    var ds = currentDateStr_(row[1]);
    if (!ds) continue;
    var stillWhite = Number(namedValue_(row, columns, 'white')) || 0;
    var stillBlack = Number(namedValue_(row, columns, 'black')) || 0;
    var stillTotal = Number(row[3]) || 0;
    if (stillWhite + stillBlack > 0) stillTotal = stillWhite + stillBlack;
    if (!map[sowNo]) map[sowNo] = [];
    map[sowNo].push({
      date: ds,
      totalBorn: Number(row[2]) || 0,
      stillTotal: stillTotal,
      stillWhite: stillWhite,
      stillBlack: stillBlack,
      sizeLevel: String(namedValue_(row, columns, 'size') || '').trim(),
      litterVar: String(namedValue_(row, columns, 'variation') || '').trim(),
      memo: String(namedValue_(row, columns, 'memo') || '').trim()
    });
  }
  Object.keys(map).forEach(function(key) {
    map[key].sort(function(a, b) { return a.date.localeCompare(b.date); });
  });
  return map;
}

function historyBeforeDate_(history, beforeDateStr) {
  if (!history || !beforeDateStr) return history ? history.slice() : [];
  return history.filter(function(h) { return h.date && h.date < beforeDateStr; });
}

function farrowingOnOrAfter_(history, fromDateStr) {
  if (!history || !fromDateStr) return [];
  return history.filter(function(h) { return h.date && h.date >= fromDateStr; });
}

function buildLatestFarrowingDetailMap_(ss) {
  var historyMap = buildFarrowingHistoryBySow_(ss);
  var map = {};
  Object.keys(historyMap).forEach(function(sowNo) {
    var list = historyMap[sowNo];
    if (list.length) map[sowNo] = list[list.length - 1];
  });
  return map;
}

function buildAccidentsIndex_(ss) {
  var sheet = ss.getSheetByName('ほ育事故');
  var index = {};
  if (!sheet || sheet.getLastRow() <= 1) return index;
  var colCount = Math.max(sheet.getLastColumn(), ACCIDENT_ANALYSIS_HEADERS.length);
  var data = sheet.getRange(1, 1, sheet.getLastRow(), colCount).getValues();
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var sowNo = normalizeSowNo(row[0]);
    if (!sowNo) continue;
    var ds = currentDateStr_(row[1]);
    var c = Number(row[2]) || 0;
    if (c <= 0) continue;
    if (!index[sowNo]) index[sowNo] = [];
    index[sowNo].push({
      date: ds,
      count: c,
      cause: normalizeDeathCause_(namedValue_(row, columns, 'cause')) || 'その他',
      weight: parseFloat(namedValue_(row, columns, 'weight'))
    });
  }
  return index;
}

function summarizeAccidentsFromIndex_(accidentIndex, sowNo, sinceDateStr) {
  var summary = { count: 0, deaths: 0, byCause: {}, weights: [] };
  var rows = accidentIndex[String(sowNo)] || [];
  for (var i = 0; i < rows.length; i++) {
    var item = rows[i];
    if (sinceDateStr && item.date && item.date < sinceDateStr) continue;
    summary.count += 1;
    summary.deaths += item.count;
    summary.byCause[item.cause] = (summary.byCause[item.cause] || 0) + item.count;
    if (!isNaN(item.weight) && item.weight > 0) summary.weights.push(item.weight);
  }
  return summary;
}

function buildLotSowRowFromMating_(sowNo, matingDate, statusRow, historyMap, accidentIndex) {
  var history = historyMap[sowNo] || [];
  var before = historyBeforeDate_(history, matingDate);
  var after = farrowingOnOrAfter_(history, matingDate);
  var currentFarrow = after.length ? after[after.length - 1] : null;
  var lastBefore = before.length ? before[before.length - 1] : null;
  var histAvg = avgTotalBorn_(before);
  var todayStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  var daysSinceMate = matingDate ? daysSince_(matingDate, todayStr) : '';

  var accidentSince = currentFarrow ? currentFarrow.date : matingDate;
  var accidents = summarizeAccidentsFromIndex_(accidentIndex, sowNo, accidentSince);

  return {
    sowNo: sowNo,
    penNo: String(statusRow.penNo || ''),
    area: String(statusRow.area || ''),
    latestMatingDate: matingDate,
    latestFarrowingDate: currentFarrow ? currentFarrow.date : (statusRow.latestFarrowingDate || ''),
    matingStatus: String(statusRow.matingStatus || ''),
    daysSinceMating: daysSinceMate,
    parity: before.length,
    avgHistTotalBorn: histAvg,
    lastTotalBorn: lastBefore ? lastBefore.totalBorn : null,
    farrowing: currentFarrow,
    nurseryDeaths: accidents.deaths,
    nurseryDeathCauses: accidents.byCause,
    deathWeights: accidents.weights
  };
}

function countUniqueSows_(rows) {
  var seen = {};
  var n = 0;
  for (var i = 0; i < rows.length; i++) {
    var sn = String(rows[i].sowNo);
    if (seen[sn]) continue;
    seen[sn] = true;
    n += 1;
  }
  return n;
}

function summarizeLotRowsWithHistory_(rows) {
  var summary = summarizeLotRows_(rows);
  var histSum = 0;
  var histCount = 0;
  var bornBuckets = { low: 0, mid: 0, high: 0, unknown: 0 };
  for (var i = 0; i < rows.length; i++) {
    var avg = rows[i].avgHistTotalBorn;
    if (avg === null || avg === undefined || isNaN(avg)) {
      bornBuckets.unknown += 1;
      continue;
    }
    histSum += avg;
    histCount += 1;
    if (avg < 10) bornBuckets.low += 1;
    else if (avg <= 12) bornBuckets.mid += 1;
    else bornBuckets.high += 1;
  }
  summary.avgHistTotalBorn = histCount ? Math.round((histSum / histCount) * 10) / 10 : 0;
  summary.histBornBuckets = bornBuckets;
  summary.uniqueSows = countUniqueSows_(rows);
  summary.matingCount = rows.length;
  return summary;
}

function daysBetweenDates_(fromDate, toDate) {
  var a = Date.parse(fromDate);
  var b = Date.parse(toDate);
  if (isNaN(a) || isNaN(b)) return 999;
  return Math.round((b - a) / 86400000);
}

/** 種付初日から3日以内は追い種付として同一回。繁殖チェックと同じ目安。 */
function clusterSowMatings_(dates) {
  var sorted = dates.slice().sort();
  var clusters = [];
  for (var i = 0; i < sorted.length; i++) {
    var ds = sorted[i];
    var last = clusters.length ? clusters[clusters.length - 1] : null;
    if (!last || daysBetweenDates_(last.start, ds) > 3) {
      clusters.push({ start: ds, dates: [ds] });
    } else if (last.dates[last.dates.length - 1] !== ds) {
      last.dates.push(ds);
    }
  }
  return clusters;
}

function nextFarrowAfter_(history, afterDate) {
  if (!history) return '';
  for (var i = 0; i < history.length; i++) {
    if (history[i].date && history[i].date > afterDate) return history[i].date;
  }
  return '';
}

/** 分娩より前に次の種付がある回は再発・再種付で無効。その月の頭数には入れない。 */
function activeMatingClusters_(clusters, history) {
  var active = [];
  for (var i = 0; i < clusters.length; i++) {
    var nextFarrow = nextFarrowAfter_(history, clusters[i].start);
    var superseded = false;
    for (var j = i + 1; j < clusters.length; j++) {
      if (!nextFarrow || clusters[j].start < nextFarrow) {
        superseded = true;
        break;
      }
    }
    if (!superseded) active.push(clusters[i]);
  }
  return active;
}

function sowStillHoused_(status) {
  if (!status || !status.penNo) return false;
  if (String(status.matingStatus || '').indexOf('廃用') >= 0) return false;
  return true;
}

function nearTermCutoffMonth_() {
  var cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - 4);
  return Utilities.formatDate(cutoff, 'Asia/Tokyo', 'yyyy-MM');
}

function buildMatingLotReport_(ss, currentRows) {
  var historyMap = buildFarrowingHistoryBySow_(ss);
  var accidentIndex = buildAccidentsIndex_(ss);
  var statusBySow = {};
  for (var i = 0; i < currentRows.length; i++) {
    statusBySow[currentRows[i].sowNo] = currentRows[i];
  }

  var matingData = getSheetData(ss, '種付');
  var datesBySow = {};
  for (var r = 1; r < matingData.length; r++) {
    var sowNo = normalizeSowNo(matingData[r][0]);
    var matingDate = currentDateStr_(matingData[r][1]);
    if (!sowNo || !matingDate || matingDate.length < 7) continue;
    if (!datesBySow[sowNo]) datesBySow[sowNo] = [];
    datesBySow[sowNo].push(matingDate);
  }

  var nearTermCutoff = nearTermCutoffMonth_();
  var byMonth = {};
  Object.keys(datesBySow).forEach(function(sowNo) {
    var clusters = activeMatingClusters_(clusterSowMatings_(datesBySow[sowNo]), historyMap[sowNo] || []);
    var monthMap = {};
    clusters.forEach(function(cluster) {
      var month = cluster.start.substring(0, 7);
      if (!monthMap[month]) monthMap[month] = [];
      monthMap[month].push(cluster);
    });
    Object.keys(monthMap).forEach(function(month) {
      var group = monthMap[month];
      var first = group[0];
      var latest = group[group.length - 1];
      var followups = 0;
      group.forEach(function(cluster) { followups += Math.max(0, cluster.dates.length - 1); });
      var status = statusBySow[sowNo];
      var housed = sowStillHoused_(status);
      if (month >= nearTermCutoff && !housed) return;
      if (!byMonth[month]) byMonth[month] = [];
      var row = buildLotSowRowFromMating_(sowNo, first.start, status || {}, historyMap, accidentIndex);
      if (!housed) {
        row.penNo = '離脱';
        row.departed = true;
      }
      row.daysSinceMating = daysSince_(latest.start, Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'));
      row.followups = followups;
      row.servicesInMonth = group.length;
      row.latestServiceDate = latest.start;
      byMonth[month].push(row);
    });
  });

  var months = Object.keys(byMonth).sort();
  if (months.length > MATING_LOT_MONTH_LIMIT) {
    months = months.slice(months.length - MATING_LOT_MONTH_LIMIT);
  }

  var lots = [];
  for (var m = 0; m < months.length; m++) {
    var month = months[m];
    var rows = byMonth[month];
    rows.sort(function(a, b) {
      var departedOrder = (a.departed ? 1 : 0) - (b.departed ? 1 : 0);
      if (departedOrder) return departedOrder;
      return String(a.latestMatingDate).localeCompare(String(b.latestMatingDate)) ||
        String(a.sowNo).localeCompare(String(b.sowNo));
    });
    var departedCount = 0;
    for (var d = 0; d < rows.length; d++) if (rows[d].departed) departedCount++;
    var nearTerm = month >= nearTermCutoff;
    lots.push({
      lotNo: m + 1,
      month: month,
      label: formatYearMonthJa_(month),
      nearTerm: nearTerm,
      scopeLabel: nearTerm ? '今いる母豚' : 'その月の全員',
      departedCount: departedCount,
      count: rows.length,
      uniqueSows: countUniqueSows_(rows),
      from: rows.length ? rows[0].latestMatingDate : '',
      to: rows.length ? rows[rows.length - 1].latestMatingDate : '',
      rows: rows,
      summary: summarizeLotRowsWithHistory_(rows)
    });
  }
  lots.reverse();

  var undated = [];
  for (var u = 0; u < currentRows.length; u++) {
    var row = currentRows[u];
    if (!row.penNo) continue;
    if (String(row.matingStatus || '').indexOf('廃用') >= 0) continue;
    if (row.latestMatingDate) continue;
    undated.push(buildLotSowRowFromMating_(row.sowNo, '', row, historyMap, accidentIndex));
  }

  return {
    generatedAt: Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm'),
    nearTermFrom: nearTermCutoff,
    target: '直近4ヶ月は今いる母豚だけ。それより前の月は離脱した母豚も表示。再発で種付し直した前の回は除く。',
    currentCount: currentRows.length,
    datedCount: matingData.length > 1 ? matingData.length - 1 : 0,
    undatedCount: undated.length,
    lots: lots,
    undated: undated
  };
}

function summarizeLotRows_(rows) {
  var summary = {
    farrowed: 0,
    totalBornSum: 0,
    stillSum: 0,
    stillWhiteSum: 0,
    stillBlackSum: 0,
    nurseryDeaths: 0,
    sizeCounts: { '小': 0, '中': 0, '大': 0, '': 0 },
    litterVarCounts: { '小': 0, '大': 0, '': 0 }
  };
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    summary.nurseryDeaths += row.nurseryDeaths || 0;
    if (!row.farrowing) continue;
    summary.farrowed += 1;
    summary.totalBornSum += row.farrowing.totalBorn || 0;
    summary.stillSum += row.farrowing.stillTotal || 0;
    summary.stillWhiteSum += row.farrowing.stillWhite || 0;
    summary.stillBlackSum += row.farrowing.stillBlack || 0;
    var sz = row.farrowing.sizeLevel || '';
    if (summary.sizeCounts[sz] === undefined) sz = '';
    summary.sizeCounts[sz] += 1;
    var lv = row.farrowing.litterVar || '';
    if (summary.litterVarCounts[lv] === undefined) lv = '';
    summary.litterVarCounts[lv] += 1;
  }
  if (summary.farrowed > 0) {
    summary.avgTotalBorn = Math.round((summary.totalBornSum / summary.farrowed) * 10) / 10;
  } else {
    summary.avgTotalBorn = 0;
  }
  return summary;
}

function getMatingLotReport(authToken) {
  requireAuth_(authToken);
  var ss = getSpreadsheet();
  var currentRows = getCurrentStatusRows_(ss);
  return buildMatingLotReport_(ss, currentRows);
}

// Farm-specific columns and formulas must never be shifted or overwritten.
var FARROWING_FIELDS = { white: ['死産白子'], black: ['死産黒子'], size: ['サイズ感'], variation: ['ばらつき'], memo: ['メモ', '備考'] };
var ACCIDENT_FIELDS = { cause: ['原因'], weight: ['体重kg'], memo: ['メモ', '備考'] };
function namedColumns_(header, fields) {
  var result = {};
  Object.keys(fields).forEach(function(key) {
    result[key] = 0;
    fields[key].some(function(name) {
      for (var i = 0; i < header.length; i++) if (String(header[i] || '').trim() === name) { result[key] = i + 1; return true; }
      return false;
    });
  });
  return result;
}
function ensureNamedColumns_(sheet, fields) {
  var lastColumn = sheet.getLastColumn();
  var header = lastColumn ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0] : [];
  var columns = namedColumns_(header, fields);
  Object.keys(fields).forEach(function(key) {
    if (columns[key]) return;
    markQueuedMutation_();
    columns[key] = ++lastColumn;
    sheet.getRange(1, lastColumn).setValue(fields[key][0]);
  });
  return columns;
}
function namedValue_(row, columns, key) { return columns[key] ? row[columns[key] - 1] : ''; }
function appendNamedRecord_(sheet, base, columns, values) {
  var row = sheet.getLastRow() + 1;
  markQueuedMutation_();
  sheet.getRange(row, 1, 1, base.length).setValues([base]);
  Object.keys(values).forEach(function(key) {
    if (columns[key]) sheet.getRange(row, columns[key]).setValue(values[key]);
  });
  return row;
}

function canonicalFarrowingRow_(row, columns) {
  return row.slice(0, 4).concat(['white', 'black', 'size', 'variation', 'memo'].map(function(key) { return namedValue_(row, columns, key); }));
}
