/**
 * 母豚管理API
 * 個体カード（1頭分の全履歴）
 *
 * 繁殖管理シート: [日付, 母豚No, ペンNo, BT値, ステータス]
 */

/**
 * 母豚個体カード（1頭分の全履歴）
 * CacheServiceで5分キャッシュ（シートデータ部分）
 * @param {number} sowNo 母豚番号
 * @return {Object} 個体情報 + 各種履歴
 */
function getSowCard(sowNo, authToken) {
  requireAuth_(authToken);
  try {
    if (typeof getSowCardFromIndex_ === 'function') {
      var indexed = getSowCardFromIndex_(sowNo);
      if (indexed && !indexed.error) return indexed;
    }
  } catch (indexError) { /* The original sheet data remains the fallback. */ }
  return getSowCardDirect_(getSpreadsheet(), sowNo);
}

function getSowCardDirect_(ss, sowNo) {
  return buildSowCardFromData_(sowNo, readSowCardData_(ss));
}

function sowMasterColumns_(header) {
  var patterns = [/母豚番号|母豚No/, /耳刻|耳標/, /生年月日/, /導入産次|導入時産歴/];
  return patterns.map(function(pattern, fallback) {
    for (var i = 0; i < header.length; i++) if (pattern.test(String(header[i] || ''))) return i;
    return fallback;
  });
}

function readSowCardData_(ss) {
  var data = {};
  ['母豚記録', '繁殖管理', '種付', '分娩', '離乳'].forEach(function(name) {
    data[name] = ss.getSheetByName(name) ? getSheetData(ss, name) : [];
  });
  return data;
}

/** 初回同期で在籍母豚の編集用履歴も保存する。各シートは1回だけ読み、母豚別に分割。 */
function buildOfflineSowCards_(ss, currentRows) {
  var data = readSowCardData_(ss);
  var wanted = Object.create(null);
  currentRows.forEach(function(row) { wanted[String(row.sowNo)] = true; });
  var bySow = Object.create(null);
  Object.keys(data).forEach(function(name) {
    var rows = data[name];
    var sowColumn = name === '繁殖管理' ? 1 : 0;
    if (name === '母豚記録') {
      (rows[0] || []).some(function(header, column) {
        if (/母豚番号|母豚No/.test(String(header))) { sowColumn = column; return true; }
        return false;
      });
    }
    for (var i = 1; i < rows.length; i++) {
      var sowNo = normalizeSowNo(rows[i][sowColumn]);
      if (!wanted[sowNo]) continue;
      if (!bySow[sowNo]) bySow[sowNo] = {};
      if (!bySow[sowNo][name]) bySow[sowNo][name] = [rows[0]];
      bySow[sowNo][name].push(rows[i]);
    }
  });
  var cards = {};
  Object.keys(wanted).forEach(function(sowNo) {
    var card = buildSowCardFromData_(sowNo, bySow[sowNo] || {});
    if (!card.error) cards[sowNo] = card;
  });
  return cards;
}

function buildSowCardFromData_(sowNo, cardData) {

  // 母豚基本情報: まず母豚記録を参照、なければ種付記録から構築
  var sowInfo = null;
  try {
    var sowData = cardData['母豚記録'] || [];
    var sowHeaders = (sowData[0] || []).map(function(value) { return String(value || '').trim(); });
    function sowColumn_(patterns, fallback) {
      for (var column = 0; column < sowHeaders.length; column++) {
        for (var patternIndex = 0; patternIndex < patterns.length; patternIndex++) {
          if (sowHeaders[column].indexOf(patterns[patternIndex]) >= 0) return column;
        }
      }
      return fallback;
    }
    var sowNoColumn = sowColumn_(['母豚番号', '母豚No'], 0);
    var earTagColumn = sowColumn_(['耳刻', '耳標'], 1);
    var birthDateColumn = sowColumn_(['生年月日'], 2);
    var introductionParityColumn = sowColumn_(['導入産次', '導入時産歴'], 3);
    for (var i = 1; i < sowData.length; i++) {
      if (sowData[i][sowNoColumn] == sowNo) {
        sowInfo = {
          sowNo: sowData[i][sowNoColumn],
          earTag: sowData[i][earTagColumn] || '',
          birthDate: toDateString(sowData[i][birthDateColumn]),
          introductionParity: sowData[i][introductionParityColumn] || ''
        };
        break;
      }
    }
  } catch (e) {
    // 母豚記録シートが存在しない場合は無視
  }

  // 繁殖管理（移動・BT値・ステータス統合）
  var breedData = cardData['繁殖管理'] || [];
  var heatColumn = btHeatSignColumn_(breedData[0]);
  var breedingRecords = [];
  var currentPen = '未登録';
  var latestPenDate = null;
  for (var i = 1; i < breedData.length; i++) {
    if (breedData[i][1] != sowNo) continue;
    var date = breedData[i][0];
    var penNo = breedData[i][2];
    var bt = breedData[i][3];
    var status = breedData[i][4];

    breedingRecords.push({
      date: toDateString(date),
      penNo: penNo || '',
      bt: bt || '',
      status: status || '',
      heatSign: heatColumn ? isBtHeatSign_(breedData[i][heatColumn - 1]) : false
    });

    if (penNo && date instanceof Date && (!latestPenDate || date >= latestPenDate)) {
      currentPen = penNo;
      latestPenDate = date;
    }
  }
  // 全イベントを1つのtimelineにまとめる
  var timeline = [];

  // 繁殖管理レコード
  for (var i = 0; i < breedingRecords.length; i++) {
    var r = breedingRecords[i];
    var details = [];
    if (r.penNo) details.push('Pen ' + r.penNo);
    if (r.bt) details.push('BT ' + r.bt + (r.heatSign ? ' ♥' : ''));
    if (r.status) details.push(r.status);
    var breedingEvent = { date: r.date, event: '繁殖管理', detail: details.join(' / '), _penNo: r.penNo, _bt: r.bt, _status: r.status };
    if (r.heatSign) breedingEvent.heatSign = true;
    timeline.push(breedingEvent);
  }

  // 種付履歴（＋母豚記録にない場合の基本情報構築）
  var matingData = cardData['種付'] || [];
  var makerColumn = typeof findHeaderColumn_ === 'function' ? findHeaderColumn_(matingData[0] || [], '精液メーカー') : 0;
  var semenColumns = matingSemenColumns_(matingData[0] || []);
  var firstMatingDate = null;
  for (var i = 1; i < matingData.length; i++) {
    if (matingData[i][0] != sowNo) continue;
    var mateDate = matingData[i][1];
    if (mateDate instanceof Date && (!firstMatingDate || mateDate < firstMatingDate)) {
      firstMatingDate = mateDate;
    }
    var details = [];
    if (matingData[i][2]) details.push('再発情:' + matingData[i][2]);
    if (matingData[i][3]) details.push('流産:' + matingData[i][3]);
    if (makerColumn && matingData[i][makerColumn - 1]) details.push('メーカー:' + String(matingData[i][makerColumn - 1]).trim());
    var matingEvent = { date: toDateString(mateDate), event: '種付', detail: details.join(' / ') };
    var semen = matingSemenFromRow_(matingData[i], semenColumns);
    if (semen) { matingEvent.semenCollectionDate = semen.semenCollectionDate; matingEvent.semenAgeDays = semen.semenAgeDays; }
    timeline.push(matingEvent);
  }

  // 母豚記録に未登録の場合、種付記録から基本情報を構築
  if (!sowInfo && firstMatingDate) {
    var birth = new Date(firstMatingDate.getTime());
    birth.setDate(birth.getDate() - 240);
    sowInfo = {
      sowNo: sowNo,
      earTag: '',
      birthDate: toDateString(birth) + '(推定)',
      introductionParity: ''
    };
  }

  // 分娩履歴
  var rawFarrowData = cardData['分娩'] || [];
  var farrowingColumns = typeof namedColumns_ === 'function' ? namedColumns_(rawFarrowData[0] || [], FARROWING_FIELDS) : null;
  var farrowData = farrowingColumns ? [rawFarrowData[0]].concat(rawFarrowData.slice(1).map(function(row) { return canonicalFarrowingRow_(row, farrowingColumns); })) : rawFarrowData;
  for (var i = 1; i < farrowData.length; i++) {
    if (farrowData[i][0] != sowNo) continue;
    var total = farrowData[i][2] || 0;
    var still = farrowData[i][3] || 0;
    var detail = '総産子:' + total + ' 死産:' + still;
    if (farrowData[i][4] || farrowData[i][5]) detail += ' 白:' + (farrowData[i][4] || 0) + ' 黒:' + (farrowData[i][5] || 0);
    if (farrowData[i][6]) detail += ' サイズ:' + farrowData[i][6];
    if (farrowData[i][7]) detail += ' ばらつき:' + farrowData[i][7];
    if (farrowData[i][8]) detail += ' ' + farrowData[i][8];
    timeline.push({ date: toDateString(farrowData[i][1]), event: '分娩', detail: detail, _total: total, _still: still });
  }

  // 離乳履歴
  var weanData = cardData['離乳'] || [];
  for (var i = 1; i < weanData.length; i++) {
    if (weanData[i][0] != sowNo) continue;
    var weaned = weanData[i][2] || 0;
    var deaths = weanData[i][3] || 0;
    timeline.push({ date: toDateString(weanData[i][1]), event: '離乳', detail: '離乳頭数:' + weaned + ' 死亡:' + deaths, _weaned: weaned, _deaths: deaths });
  }

  // 日付昇順
  timeline.sort(function(a, b) { return (a.date || '').localeCompare(b.date || ''); });

  // sowInfoが未構築の場合（母豚記録にも種付記録にもない）
  if (!sowInfo) {
    if (timeline.length === 0) {
      return { error: '母豚番号 ' + sowNo + ' の記録は見つかりません' };
    }
    // 繁殖管理・分娩・離乳など他シートに記録がある場合
    sowInfo = {
      sowNo: sowNo,
      earTag: '',
      birthDate: '',
      introductionParity: ''
    };
  }

  return {
    info: sowInfo,
    currentPen: currentPen,
    timeline: timeline
  };
}

/**
 * ペンマスタ全件取得（後方互換用）
 */
function getPenList(authToken) {
  requireAuth_(authToken);
  var ss = getSpreadsheet();
  var data = getSheetData(ss, 'ペンマスタ');
  var result = [];
  for (var i = 1; i < data.length; i++) {
    result.push({ penNo: data[i][0], area: data[i][1] || '' });
  }
  return result;
}
