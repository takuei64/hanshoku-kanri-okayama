/**
 * 母豚カード（1頭の全履歴）の閲覧用JSON（v157）
 *
 * 入力はこれまでどおりスプレッドシート。母豚カードを開くたびに5シートを丸ごと読み直すと
 * 遅いので、全母豚の履歴をJSONにまとめて CacheService に作り置きし、カードはそこから返す。
 *  - 作り置き: 5シートを1回だけ読み、母豚ごとのJSONを「束」に詰めて保存する（6時間）。
 *  - 追記: シートの行数だけ確かめ、増えた行だけ読んで該当する母豚に足す（他の経路の追記も拾う）。
 *  - 削除・上書き・並べ替え: invalidateSowHistory_() で世代を変え、次は全件作り直す。
 *  - 返す内容は従来の getSowCard と同じ形・同じ並び。うまくいかないときは従来の読み方に戻す。
 *  - 通常の閲覧・起動ではDriveへの書き出しを行わない。
 */
var SOW_HIST_PREFIX = 'okayama_sh5:';   // 精液採取日・日齢を含む履歴へ更新するため旧キャッシュを分ける
var SOW_HIST_META_KEY = SOW_HIST_PREFIX + 'm';
var SOW_HIST_GEN_KEY = SOW_HIST_PREFIX + 'g';
var SOW_HIST_DIRTY_KEY = SOW_HIST_PREFIX + 'd';
var SOW_HIST_BUCKET_PREFIX = SOW_HIST_PREFIX + 'b:';
var SOW_HIST_TTL = 21600;            // 6時間（CacheServiceの上限）
var SOW_HIST_CHECK_MS = 120000;      // 他の経路の追記は最大2分で反映する
var SOW_HIST_REFRESH_MS = 5 * 3600 * 1000;   // 6時間で消える前に、アプリ起動時の受け取りで作り直す
// CacheService は 1件100KBまで・全体で1,000件まで。母豚ごとに1件ずつ置くと件数上限を超えるので、
// 母豚を番号から決まる「束」に分けて、束ごとに1件として置く（全体で数十件）。
var SOW_HIST_BUCKET_BYTES = 90000;   // 1束の上限（sowHistSize_ の見積もり）
var SOW_HIST_BUCKET_TARGET = 45000;  // 作り置き時の目安（追記で膨らむ余裕を残す）
var SOW_HIST_PUT_BATCH = 5;
var SOW_HIST_GET_BATCH = 10;
// 読む順番は従来の getSowCard と同じ（母豚記録 → 繁殖管理 → 種付 → 分娩 → 離乳）。
var SOW_HIST_SHEETS = ['母豚記録', '繁殖管理', '種付', '分娩', '離乳'];
var SOW_HIST_SOW_COL = { '母豚記録': 0, '繁殖管理': 1, '種付': 0, '分娩': 0, '離乳': 0 };

function sowHistCache_() { return CacheService.getScriptCache(); }

/** 削除・上書き・並べ替えなど、追記以外でシートが変わったときに呼ぶ（次は全件作り直し）。 */
function invalidateSowHistory_() {
  try { sowHistCache_().put(SOW_HIST_GEN_KEY, Utilities.getUuid(), SOW_HIST_TTL); } catch (e) {}
}

/** アプリからの追記のあとに呼ぶ（次にカードを開いたとき、行数を確かめてから返す）。 */
function markSowHistoryDirty_() {
  try { sowHistCache_().put(SOW_HIST_DIRTY_KEY, '1', SOW_HIST_TTL); } catch (e) {}
}

/**
 * 母豚Noのキー。日付に化けたセルは従来どおり一致させない。
 * 数字だけの番号は「01003」「 1003 」も 1003 にそろえる（従来の == による一致と同じ範囲）。
 */
function sowHistKey_(value) {
  if (value === null || value === undefined || value === '' || value instanceof Date) return '';
  var s = String(value).trim();
  if (/^\d+$/.test(s)) s = String(Number(s));
  return s;
}

function sowHistNewEntry_() {
  return { info: null, fm: null, pen: '未登録', penAt: null, tl: [] };
}

// ---- 1行 → 履歴1件（従来の getSowCard と同じ組み立て。_t/_r は並び順用で返さない） ----

function sowHistBreedingEvent_(row, rowNo, heatCol) {
  var penNo = row[2] || '';
  var bt = row[3] || '';
  var status = row[4] || '';
  var heatSign = heatCol ? isBtHeatSign_(row[heatCol - 1]) : false;
  var details = [];
  if (penNo) details.push('Pen ' + penNo);
  if (bt) details.push('BT ' + bt + (heatSign ? ' ♥' : ''));
  if (status) details.push(status);
  var event = { date: toDateString(row[0]), event: '繁殖管理', detail: details.join(' / '),
    _penNo: penNo, _bt: bt, _status: status, _t: 0, _r: rowNo };
  if (heatSign) event.heatSign = true;
  return event;
}

function sowHistMatingEvent_(row, rowNo, makerCol, semenColumns) {
  var details = [];
  if (row[2]) details.push('再発情:' + row[2]);
  if (row[3]) details.push('流産:' + row[3]);
  if (makerCol && row[makerCol - 1]) details.push('メーカー:' + String(row[makerCol - 1]).trim());
  var event = { date: toDateString(row[1]), event: '種付', detail: details.join(' / '), _t: 1, _r: rowNo };
  var semen = matingSemenFromRow_(row, semenColumns);
  if (semen) { event.semenCollectionDate = semen.semenCollectionDate; event.semenAgeDays = semen.semenAgeDays; }
  return event;
}

function sowHistFarrowingEvent_(row, rowNo) {
  var total = row[2] || 0;
  var still = row[3] || 0;
  var stillWhite = row[4] || 0;
  var stillBlack = row[5] || 0;
  var sizeLevel = row[6] || '';
  var litterVar = row[7] || '';
  var memo = row[8] || '';
  var detailParts = ['総産子:' + total, '死産:' + still];
  if (stillWhite || stillBlack) detailParts.push('白:' + stillWhite + ' 黒:' + stillBlack);
  if (sizeLevel) detailParts.push('サイズ:' + sizeLevel);
  if (litterVar) detailParts.push('ばらつき:' + litterVar);
  if (memo) detailParts.push(memo);
  return { date: toDateString(row[1]), event: '分娩', detail: detailParts.join(' '),
    _total: total, _still: still, _t: 2, _r: rowNo };
}

function sowHistWeaningEvent_(row, rowNo) {
  var weaned = row[2] || 0;
  var deaths = row[3] || 0;
  return { date: toDateString(row[1]), event: '離乳', detail: '離乳頭数:' + weaned + ' 死亡:' + deaths,
    _weaned: weaned, _deaths: deaths, _t: 3, _r: rowNo };
}

/** 1行をその母豚のJSONに足す。 */
function sowHistAddRow_(entry, sheetName, row, rowNo, makerCol, heatCol, semenColumns) {
  if (sheetName === '母豚記録') {
    // 従来どおり、母豚記録は最初に見つかった行を使う
    if (!entry.info) {
      entry.info = { sowNo: row[0], earTag: row[1] || '', birthDate: toDateString(row[2]),
        introductionParity: row[3] || '' };
    }
  } else if (sheetName === '繁殖管理') {
    entry.tl.push(sowHistBreedingEvent_(row, rowNo, heatCol));
    var d = row[0];
    if (row[2] && d instanceof Date && (entry.penAt === null || d.getTime() >= entry.penAt)) {
      entry.pen = row[2];
      entry.penAt = d.getTime();
    }
  } else if (sheetName === '種付') {
    entry.tl.push(sowHistMatingEvent_(row, rowNo, makerCol, semenColumns));
    var m = row[1];
    if (m instanceof Date && (entry.fm === null || m.getTime() < entry.fm)) entry.fm = m.getTime();
  } else if (sheetName === '分娩') {
    entry.tl.push(sowHistFarrowingEvent_(row, rowNo));
  } else if (sheetName === '離乳') {
    entry.tl.push(sowHistWeaningEvent_(row, rowNo));
  }
}

/** 日付順。同じ日付は従来どおり 繁殖管理→種付→分娩→離乳、同じシートは行順。 */
function sowHistSort_(tl) {
  tl.sort(function(a, b) {
    var d = (a.date || '').localeCompare(b.date || '');
    if (d) return d;
    if (a._t !== b._t) return a._t - b._t;
    return a._r - b._r;
  });
}

/** 母豚JSON → 母豚カード（従来の getSowCard と同じ形）。 */
function sowHistCard_(entry, sowNo) {
  var timeline = [];
  for (var i = 0; i < entry.tl.length; i++) {
    var src = entry.tl[i];
    var item = {};
    for (var k in src) {
      if (k !== '_t' && k !== '_r') item[k] = src[k];
    }
    timeline.push(item);
  }
  var info = entry.info ? {
    sowNo: entry.info.sowNo, earTag: entry.info.earTag,
    birthDate: entry.info.birthDate, introductionParity: entry.info.introductionParity
  } : null;
  if (!info && entry.fm !== null && entry.fm !== undefined) {
    var birth = new Date(entry.fm);
    birth.setDate(birth.getDate() - 240);
    info = { sowNo: sowNo, earTag: '', birthDate: toDateString(birth) + '(推定)', introductionParity: '' };
  }
  if (!info) {
    if (timeline.length === 0) return { error: '母豚番号 ' + sowNo + ' の記録は見つかりません' };
    info = { sowNo: sowNo, earTag: '', birthDate: '', introductionParity: '' };
  }
  return { info: info, currentPen: entry.pen, timeline: timeline };
}

// ---- 束（キャッシュへの置き方） ----

/** UTF-8でのバイト数（CacheServiceの100KB制限はバイトで効く）。 */
function sowHistBytes_(str) {
  var n = 0;
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/** キャッシュ1件の大きさの見積もり。数え方の違いに備えて、UTF-8バイト数と文字数×2の大きい方。 */
function sowHistSize_(str) {
  return Math.max(sowHistBytes_(str), str.length * 2);
}

/** 母豚No → 束の番号（FNV-1a）。 */
function sowHistBucketOf_(key, n) {
  var h = 2166136261;
  for (var i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % n;
}

/** 束1つ分のJSON文字列（中の母豚の履歴は並べ直す）。 */
function sowHistBucketJson_(bucket) {
  var parts = [];
  for (var k in bucket) {
    sowHistSort_(bucket[k].tl);
    parts.push(JSON.stringify(k) + ':' + JSON.stringify(bucket[k]));
  }
  return '{' + parts.join(',') + '}';
}

/**
 * 全母豚を束に詰める。1頭だけで上限を超える母豚は meta.big に回す（従来の読み方で表示）。
 * @return {Object} { n: 束の数, buckets: {番号: JSON文字列} }
 */
function sowHistPack_(entries, keys, meta) {
  var parts = {};
  var sizes = {};
  var total = 0;
  var fit = [];
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    sowHistSort_(entries[k].tl);
    var part = JSON.stringify(k) + ':' + JSON.stringify(entries[k]);
    var size = sowHistSize_(part) + 2;
    if (size > SOW_HIST_BUCKET_BYTES - 2) {
      if (meta.big.indexOf(k) < 0) meta.big.push(k);
      continue;
    }
    parts[k] = part;
    sizes[k] = size;
    total += size;
    fit.push(k);
  }
  var n = Math.max(1, Math.ceil(total / SOW_HIST_BUCKET_TARGET));
  for (var tries = 0; tries < 30; tries++) {
    var load = [];
    for (var b = 0; b < n; b++) load.push(2);
    var over = false;
    for (var j = 0; j < fit.length; j++) {
      var idx = sowHistBucketOf_(fit[j], n);
      load[idx] += sizes[fit[j]];
      if (load[idx] > SOW_HIST_BUCKET_BYTES) { over = true; break; }
    }
    if (!over) break;
    n = Math.ceil(n * 1.5);
  }
  var groups = {};
  for (var q = 0; q < fit.length; q++) {
    var bi = sowHistBucketOf_(fit[q], n);
    (groups[bi] || (groups[bi] = [])).push(parts[fit[q]]);
  }
  var buckets = {};
  for (var g = 0; g < n; g++) buckets[g] = '{' + (groups[g] || []).join(',') + '}';
  return { n: n, buckets: buckets };
}

function sowHistPutBuckets_(buckets) {
  var cache = sowHistCache_();
  var ids = Object.keys(buckets);
  for (var i = 0; i < ids.length; i += SOW_HIST_PUT_BATCH) {
    var part = {};
    var slice = ids.slice(i, i + SOW_HIST_PUT_BATCH);
    for (var j = 0; j < slice.length; j++) part[SOW_HIST_BUCKET_PREFIX + slice[j]] = buckets[slice[j]];
    cache.putAll(part, SOW_HIST_TTL);
  }
}

/** 束をまとめて読む。1つでも消えていれば null。 */
function sowHistGetBuckets_(ids) {
  var cache = sowHistCache_();
  var out = {};
  for (var i = 0; i < ids.length; i += SOW_HIST_GET_BATCH) {
    var slice = ids.slice(i, i + SOW_HIST_GET_BATCH);
    var got = cache.getAll(slice.map(function(b) { return SOW_HIST_BUCKET_PREFIX + b; }));
    for (var j = 0; j < slice.length; j++) {
      var raw = got[SOW_HIST_BUCKET_PREFIX + slice[j]];
      if (!raw) return null;
      out[slice[j]] = JSON.parse(raw);
    }
  }
  return out;
}

function sowHistReadEntry_(meta, key) {
  var id = sowHistBucketOf_(key, meta.n);
  var got = sowHistGetBuckets_([id]);
  if (!got) return null;
  return got[id][key] || null;
}

// ---- 作り置き・追記の反映 ----

/** 有効な作り置きの目次（世代が一致するときだけ）。 */
function sowHistValidMeta_() {
  var got = sowHistCache_().getAll([SOW_HIST_META_KEY, SOW_HIST_GEN_KEY, SOW_HIST_DIRTY_KEY]);
  if (!got[SOW_HIST_META_KEY] || !got[SOW_HIST_GEN_KEY]) return { meta: null, dirty: true };
  var meta = JSON.parse(got[SOW_HIST_META_KEY]);
  if (meta.gen !== got[SOW_HIST_GEN_KEY] || !meta.n) return { meta: null, dirty: true };
  return { meta: meta, dirty: !!got[SOW_HIST_DIRTY_KEY] };
}

/** 5シートを1回だけ読み、全母豚のJSONを作り置きする。 */
function buildSowHistoryIndex_(ss) {
  var cache = sowHistCache_();
  var gen = cache.get(SOW_HIST_GEN_KEY);
  if (!gen) {
    gen = Utilities.getUuid();
    cache.put(SOW_HIST_GEN_KEY, gen, SOW_HIST_TTL);
  }
  var entries = {};
  var rows = {};
  var makerCol = 0;
  var heatCol = 0;
  var semenColumns = null;
  var masterColumns = [0, 1, 2, 3];
  for (var s = 0; s < SOW_HIST_SHEETS.length; s++) {
    var name = SOW_HIST_SHEETS[s];
    var sheet = ss.getSheetByName(name);
    var data = sheet && sheet.getLastRow() > 0 ? sheet.getDataRange().getValues() : [];
    rows[name] = data.length;   // 読んだ行数（読んでいる間に増えた行は次の追記反映で拾う）
    if (name === '種付') {
      makerCol = data.length ? findHeaderColumn_(data[0] || [], MATING_MAKER_HEADER) : 0;
      semenColumns = matingSemenColumns_(data[0] || []);
    }
    if (name === '繁殖管理') heatCol = btHeatSignColumn_(data[0]);
    var farrowingColumns = name === '分娩' ? namedColumns_(data[0] || [], FARROWING_FIELDS) : null;
    if (name === '母豚記録') masterColumns = sowMasterColumns_(data[0] || []);
    var col = name === '母豚記録' ? masterColumns[0] : SOW_HIST_SOW_COL[name];
    for (var i = 1; i < data.length; i++) {
      var key = sowHistKey_(data[i][col]);
      if (!key) continue;
      var entry = entries[key] || (entries[key] = sowHistNewEntry_());
      var row = name === '母豚記録' ? masterColumns.map(function(column) { return data[i][column]; }) : data[i];
      if (farrowingColumns) row = canonicalFarrowingRow_(row, farrowingColumns);
      sowHistAddRow_(entry, name, row, i + 1, makerCol, heatCol, semenColumns);
    }
  }
  var keys = Object.keys(entries);
  var now = Date.now();
  var meta = { gen: gen, at: now, checked: now, rows: rows, maker: makerCol, heat: heatCol, semen: semenColumns, masterColumns: masterColumns, sows: keys, big: [], n: 0 };
  var packed = sowHistPack_(entries, keys, meta);
  meta.n = packed.n;
  var stored = true;
  try {
    sowHistPutBuckets_(packed.buckets);
  } catch (putError) {
    stored = false;   // 保存できなくても、今回読んだデータでカードは返せる
    console.log('閲覧用JSONの保存に失敗: ' + (putError && putError.message));
  }
  // 作り置きの間に削除などで世代が変わっていたら、目次は保存しない（次で作り直し）。
  var lock = LockService.getScriptLock();
  if (stored && lock.tryLock(5000)) {
    try {
      if (cache.get(SOW_HIST_GEN_KEY) === gen) {
        cache.put(SOW_HIST_META_KEY, JSON.stringify(meta), SOW_HIST_TTL);
        cache.put(SOW_HIST_GEN_KEY, gen, SOW_HIST_TTL);
      }
    } finally {
      lock.releaseLock();
    }
  }
  return { meta: meta, entries: entries, buckets: packed.buckets };
}

/**
 * 行数を確かめ、増えた行だけを該当する母豚に足す。
 * 行が減った・世代が変わった・束が消えていた・束が大きくなりすぎた → null（呼び出し側で全件作り直し）。
 */
function sowHistApplyDelta_(ss, meta) {
  var cache = sowHistCache_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return meta;   // 混み合っているときは今の作り置きで返す（印は残るので次に反映）
  try {
    var cur = sowHistValidMeta_();
    if (!cur.meta) return null;
    meta = cur.meta;   // 他の端末が先に反映していれば、その結果から続ける
    var lastRows = {};
    var grew = false;
    for (var s = 0; s < SOW_HIST_SHEETS.length; s++) {
      var name = SOW_HIST_SHEETS[s];
      var sheet = ss.getSheetByName(name);
      var lr = sheet ? sheet.getLastRow() : 0;
      if (lr < (meta.rows[name] || 0)) return null;
      lastRows[name] = lr;
      if (lr > (meta.rows[name] || 0)) grew = true;
    }
    if (grew) {
      var deltas = [];
      for (var t = 0; t < SOW_HIST_SHEETS.length; t++) {
        var sn = SOW_HIST_SHEETS[t];
        var from = Math.max((meta.rows[sn] || 0) + 1, 2);   // 1行目は見出し
        if (lastRows[sn] < from) continue;
        var sh = ss.getSheetByName(sn);
        var width = Math.max(sh.getLastColumn(), 1);
        var values = sh.getRange(from, 1, lastRows[sn] - from + 1, width).getValues();
        var mc = meta.maker || 0;
        var hc = meta.heat || 0;
        var sc = meta.semen || null;
        if (sn === '種付') {
          var matingHeader = sh.getRange(1, 1, 1, width).getValues()[0];
          mc = findHeaderColumn_(matingHeader, MATING_MAKER_HEADER);
          sc = matingSemenColumns_(matingHeader);
          meta.maker = mc;
          meta.semen = sc;
        }
        if (sn === '繁殖管理') {
          hc = btHeatSignColumn_(sh.getRange(1, 1, 1, width).getValues()[0]);
          meta.heat = hc;
        }
        if (sn === '母豚記録') {
          var columns = sowMasterColumns_(sh.getRange(1, 1, 1, width).getValues()[0]);
          values = values.map(function(row) { return columns.map(function(column) { return row[column]; }); });
        }
        if (sn === '分娩') {
          var farrowingColumns = namedColumns_(sh.getRange(1, 1, 1, width).getValues()[0], FARROWING_FIELDS);
          values = values.map(function(row) { return canonicalFarrowingRow_(row, farrowingColumns); });
        }
        deltas.push({ name: sn, from: from, values: values, makerCol: mc, heatCol: hc, semenColumns: sc });
      }
      // 影響する束だけ読む
      var idSet = {};
      for (var b = 0; b < deltas.length; b++) {
        for (var r = 0; r < deltas[b].values.length; r++) {
          var k = sowHistKey_(deltas[b].values[r][SOW_HIST_SOW_COL[deltas[b].name]]);
          if (k && meta.big.indexOf(k) < 0) idSet[sowHistBucketOf_(k, meta.n)] = true;
        }
      }
      var ids = Object.keys(idSet).map(Number);
      var buckets = sowHistGetBuckets_(ids);
      if (!buckets) return null;
      var known = {};
      for (var a = 0; a < meta.sows.length; a++) known[meta.sows[a]] = true;
      var newKeys = [];
      for (var c = 0; c < deltas.length; c++) {
        var dl = deltas[c];
        for (var q = 0; q < dl.values.length; q++) {
          var key = sowHistKey_(dl.values[q][SOW_HIST_SOW_COL[dl.name]]);
          if (!key || meta.big.indexOf(key) >= 0) continue;
          var bucket = buckets[sowHistBucketOf_(key, meta.n)];
          var entry = bucket[key];
          if (!entry) {
            if (known[key]) return null;   // 目次にあるのに束にない → 作り直し
            entry = bucket[key] = sowHistNewEntry_();
            known[key] = true;
            newKeys.push(key);
          }
          sowHistAddRow_(entry, dl.name, dl.values[q], dl.from + q, dl.makerCol, dl.heatCol, dl.semenColumns);
        }
      }
      var out = {};
      for (var x = 0; x < ids.length; x++) {
        var json = sowHistBucketJson_(buckets[ids[x]]);
        if (sowHistSize_(json) > SOW_HIST_BUCKET_BYTES) return null;   // 膨らみすぎ → 束を増やして作り直し
        out[ids[x]] = json;
      }
      sowHistPutBuckets_(out);
      meta.sows = meta.sows.concat(newKeys);
      meta.rows = lastRows;
    }
    meta.checked = Date.now();
    cache.put(SOW_HIST_META_KEY, JSON.stringify(meta), SOW_HIST_TTL);
    cache.put(SOW_HIST_GEN_KEY, meta.gen, SOW_HIST_TTL);
    cache.remove(SOW_HIST_DIRTY_KEY);
    return meta;
  } finally {
    lock.releaseLock();
  }
}

function sowHistFindKey_(meta, sowNo) {
  var key = sowHistKey_(sowNo);
  return key && meta.sows.indexOf(key) >= 0 ? key : '';
}

/** 作り置きから母豚カードを返す。返せないとき（見つからない等）は null → 従来の読み方へ。 */
function getSowCardFromIndex_(sowNo) {
  var t0 = Date.now();
  var path = 'cache';
  var cur = sowHistValidMeta_();
  var meta = cur.meta;
  var ss = null;
  var built = null;
  var checked = false;
  if (!meta || cur.dirty || Date.now() - (meta.checked || 0) > SOW_HIST_CHECK_MS) {
    ss = getSpreadsheet();
    path = 'check';
    if (meta) meta = sowHistApplyDelta_(ss, meta);
    if (!meta) {
      built = buildSowHistoryIndex_(ss);
      meta = built.meta;
      path = 'build';
    }
    checked = true;
  }
  var key = sowHistFindKey_(meta, sowNo);
  if (!key && !checked) {
    // 直近に他の経路で追加された母豚かもしれないので、行数を確かめてからもう一度探す
    ss = getSpreadsheet();
    meta = sowHistApplyDelta_(ss, meta);
    if (!meta) {
      built = buildSowHistoryIndex_(ss);
      meta = built.meta;
    }
    key = sowHistFindKey_(meta, sowNo);
  }
  if (!key) {
    // 行数を確かめた上で見つからない → 従来と同じ「見つかりません」をすぐ返す
    return { error: '母豚番号 ' + sowNo + ' の記録は見つかりません', _perf: { p: 'notfound', ms: Date.now() - t0 } };
  }
  if (meta.big.indexOf(key) >= 0) return null;
  var entry = built ? built.entries[key] : sowHistReadEntry_(meta, key);
  if (!entry) {
    built = buildSowHistoryIndex_(ss || getSpreadsheet());
    entry = built.entries[key];
  }
  if (!entry) return null;
  var card = sowHistCard_(entry, sowNo);
  card._perf = { p: built ? 'build' : path, ms: Date.now() - t0 };
  return card;
}

/**
 * 全母豚の閲覧用JSONをまとめて返す（スマホ側に持たせて、母豚カードを即表示するため）。
 * 束はJSON文字列のまま返す。大きすぎて作り置きしていない母豚（big）は、従来どおりサーバーで表示する。
 * 一覧受信は読み取り専用。Driveへの書き出しは行わない。
 */
function getSowHistoryBundle(authToken) {
  requireAuth_(authToken);
  var t0 = Date.now();
  var ss = getSpreadsheet();
  var meta = sowHistValidMeta_().meta;
  if (meta && Date.now() - (meta.at || 0) > SOW_HIST_REFRESH_MS) meta = null;   // 消える前に作り直す
  if (meta) meta = sowHistApplyDelta_(ss, meta);
  var built = null;
  var strings = null;
  if (meta) {
    var ids = [];
    for (var i = 0; i < meta.n; i++) ids.push(i);
    strings = sowHistGetBucketStrings_(ids);
  }
  if (!strings) {
    built = buildSowHistoryIndex_(ss);
    meta = built.meta;
    strings = [];
    for (var b = 0; b < meta.n; b++) strings.push(built.buckets[b]);
  }
  return { v: 1, gen: meta.gen, at: Date.now(), big: meta.big, buckets: strings,
    _perf: { p: built ? 'build' : 'cache', ms: Date.now() - t0 } };
}

/** 束をJSON文字列のまま読む（番号順）。1つでも消えていれば null。 */
function sowHistGetBucketStrings_(ids) {
  var cache = sowHistCache_();
  var out = [];
  for (var i = 0; i < ids.length; i += SOW_HIST_GET_BATCH) {
    var slice = ids.slice(i, i + SOW_HIST_GET_BATCH);
    var got = cache.getAll(slice.map(function(b) { return SOW_HIST_BUCKET_PREFIX + b; }));
    for (var j = 0; j < slice.length; j++) {
      var raw = got[SOW_HIST_BUCKET_PREFIX + slice[j]];
      if (!raw) return null;
      out.push(raw);
    }
  }
  return out;
}

/**
 * アプリ起動時に裏で呼ぶ: 閲覧用キャッシュだけを用意する。
 */
function warmSowHistory(authToken) {
  requireAuth_(authToken);
  var cache = sowHistCache_();
  var ss = getSpreadsheet();
  var meta = sowHistValidMeta_().meta;
  if (meta) meta = sowHistApplyDelta_(ss, meta);
  var built = null;
  if (!meta) {
    // 何人かが同時にアプリを開いたときに、裏の作り置きが重複しないようにする
    if (cache.get(SOW_HIST_PREFIX + 'w')) return { ok: true, skipped: true };
    cache.put(SOW_HIST_PREFIX + 'w', '1', 120);
    try {
      built = buildSowHistoryIndex_(ss);
    } finally {
      cache.remove(SOW_HIST_PREFIX + 'w');
    }
    meta = built.meta;
  }
  return { ok: true, sows: meta.sows.length, buckets: meta.n };
}
