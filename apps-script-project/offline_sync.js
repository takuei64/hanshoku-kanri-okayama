/**
 * 電波が弱い現場向けの保存受付。
 * クライアントが保持した操作IDで再送を重複排除し、既存の記録関数へ渡す。
 */
var OFFLINE_SYNC_LOG_SHEET = 'アプリ同期履歴';
// 操作IDは期限なしで保持する。古い端末からの再送も同じ履歴で重複排除する。
var queuedOperationContext_ = null;

/** 個々のAPIが同じScriptLockを再取得しないための実行単位のアダプタ。 */
function getQueuedWriteLock_() {
  if (queuedOperationContext_) return { waitLock: function() {}, releaseLock: function() {} };
  return LockService.getScriptLock();
}

/** 業務データへの最初の書込み直前に呼ぶ。失敗時に無条件再送しない。 */
function markQueuedMutation_() {
  var context = queuedOperationContext_;
  if (!context || context.mutationStarted) return;
  context.mutationStarted = true;
  saveOfflineSyncEntry_(context.sheet, context.row, context.operation, { state: 'processing', fingerprint: context.fingerprint });
  SpreadsheetApp.flush();
}

function executeQueuedOperation(operation, authToken) {
  try {
    requireAuth_(authToken);
  } catch (authError) {
    return queuedErrorResult_(authError);
  }

  var validation = validateQueuedOperation_(operation);
  if (validation) return { success: false, error: validation, retryable: false, errorKind: 'permanent' };

  // ユーザー、複数タブ、画面とSWの違いによらず、履歴確認から完了保存まで直列化する。
  var scriptLock = LockService.getScriptLock();
  var locked = false;
  var journalRow = 0;
  var logSheet;
  var fingerprint;
  var result;
  try {
    scriptLock.waitLock(30000);
    locked = true;

    var ss = getSpreadsheet();
    logSheet = ensureOfflineSyncLogSheet_(ss);
    fingerprint = queuedOperationFingerprint_(operation);
    var previous = findOfflineSyncEntry_(logSheet, operation.id);
    if (previous) {
      journalRow = previous.row;
      if (previous.value.fingerprint && previous.value.fingerprint !== fingerprint) {
        return { success: false, operationId: operation.id, error: '同じ操作IDで異なる内容が送信されました。確認してください。', errorKind: 'permanent', retryable: false, code: 'OPERATION_ID_CONFLICT' };
      }
      // rejected は業務書込み前に検証で止まった記録。マスタ修正後の明示的な
      // 再送は再検証できる。処理中・結果不明・完了の記録は再実行しない。
      if (['retryable', 'reserved', 'rejected'].indexOf(previous.value.state) < 0) {
        result = previous.value.result || previous.value;
        if (previous.value.state === 'processing' || previous.value.state === 'uncertain') result = uncertainQueuedResult_(operation.id);
        result.duplicate = true;
        result.operationId = operation.id;
        return result;
      }
    }

    // 先に受付を永続化し、書込み完了と履歴保存の間で停止しても再実行しない。
    journalRow = saveOfflineSyncEntry_(logSheet, journalRow, operation, {
      state: 'reserved', fingerprint: fingerprint
    });
    SpreadsheetApp.flush();
    queuedOperationContext_ = { mutationStarted: false, sheet: logSheet, row: journalRow, operation: operation, fingerprint: fingerprint };
    try {
      result = dispatchQueuedOperation_(operation.type, operation.args, authToken, operation);
    } catch (dispatchError) {
      result = queuedErrorResult_(dispatchError);
    }
    if (!result || typeof result !== 'object') {
      result = queuedErrorResult_(new Error('保存結果を確認できませんでした'));
    }
    result.operationId = operation.id;

    var state = 'completed';
    if (!result.success) {
      if (queuedOperationContext_.mutationStarted) {
        result = uncertainQueuedResult_(operation.id);
        state = 'uncertain';
      } else {
        result = queuedErrorResult_(result);
        result.operationId = operation.id;
        state = result.retryable || result.authRequired ? 'retryable' : 'rejected';
      }
    }
    // 受付・業務書込み・完了履歴を同じロック内で確定させる。
    SpreadsheetApp.flush();
    saveOfflineSyncEntry_(logSheet, journalRow, operation, { state: state, fingerprint: fingerprint, result: result });
    SpreadsheetApp.flush();
    return result;
  } catch (e) {
    // 完了履歴を書けなかった場合も成功を推測しない。受付行が二重実行を防ぐ。
    if (queuedOperationContext_ && queuedOperationContext_.mutationStarted) return uncertainQueuedResult_(operation.id);
    return queuedErrorResult_(e);
  } finally {
    queuedOperationContext_ = null;
    if (locked) scriptLock.releaseLock();
  }
}

function uncertainQueuedResult_(operationId) {
  return {
    success: false, operationId: operationId, retryable: false, errorKind: 'permanent',
    code: 'OPERATION_OUTCOME_UNKNOWN',
    error: '保存処理が中断され、反映結果の確認が必要です。二重登録を防ぐため再送を停止しました。操作IDを管理者へ伝えてください。'
  };
}

function queuedErrorResult_(error) {
  var message = String(error && (error.message || error.error) || error || '一時的に処理できませんでした');
  var auth = (error && (error.code === 'AUTH_REQUIRED' || error.authRequired)) || /認証が切れました/.test(message);
  var permanent = !auth && /(?:不正|未対応|確認してください|入力してください|指定してください|マスタにない|選択されていません|現在、分娩舎にいません|シートが見つかりません|記録なし|(?:該当する|修正対象の).*記録が見つかりません)/.test(message);
  return { success: false, error: message, errorKind: auth ? 'auth' : permanent ? 'permanent' : 'network', authRequired: !!auth, retryable: !auth && !permanent };
}

function validateQueuedOperation_(operation) {
  if (!operation || typeof operation !== 'object') return '送信データが不正です';
  if (!validOperationId_(operation.id)) return '操作IDが不正です';
  if (!Array.isArray(operation.args)) return '送信項目が不正です';

  var allowed = {
    recordMovement: 3,
    recordBTValue: [3, 4],
    recordStatusChange: 3,
    recordMating: 2,
    recordFarrowing: [4, 8],
    recordWeaning: 4,
    recordNursingAccident: [3, 6],
    recordPenTasks: 3,
    deletePenTask: 3,
    deleteBreedingRecord: [5, 6],
    deleteMatingRecord: 2,
    deleteFarrowingRecord: 4,
    deleteWeaningRecord: 4,
    updateMatingRecord: 3,
    updateFarrowingRecord: 7,
    updateWeaningRecord: 7,
    updateBTRecord: [5, 6],
    saveSemenMakers: 1,
    recordMatingPlan: 4,
    deleteMatingPlan: 2,
    recordNursingGroup: 6,
    recordNursingEvent: 8,
    recordFosterTransfer: 9,
    changeFosterTransfer: 3,
    changeNursingDeath: 4,
    changeNursingWeaning: 4,
    recordNursingWeaning: [5, 6],
    upsertSowMaster: 4,
    batchUpsertSowMaster: 1
  };
  var type = String(operation.type || '');
  if (!allowed[type]) return '未対応の保存処理です';
  var lengths = Array.isArray(allowed[type]) ? allowed[type] : [allowed[type]];
  if (lengths.indexOf(operation.args.length) < 0) return '送信項目の数が不正です';
  if (type === 'recordPenTasks' && !Array.isArray(operation.args[1])) return '作業項目が不正です';
  if (type === 'saveSemenMakers') return Array.isArray(operation.args[0]) ? '' : 'メーカー一覧が不正です';
  if (type === 'batchUpsertSowMaster') return Array.isArray(operation.args[0]) && operation.args[0].length ? '' : '母豚マスターの一覧が不正です';
  if (type === 'changeNursingDeath' || type === 'changeNursingWeaning') {
    var args = operation.args, death = type === 'changeNursingDeath';
    var validDay = function(day) {
      if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
      var parsed = new Date(day + 'T00:00:00Z');
      return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
    };
    if (typeof args[0] !== 'string' || !args[0].trim() || /^\s*=/.test(args[0]) || !validDay(args[1])) return '母豚Noと分娩日を確認してください';
    for (var p = 2; p <= 3; p++) {
      var rec = args[p];
      if (p === 3 && rec === null) break;
      if (!rec || Array.isArray(rec) || !validDay(rec.date)) return '日付を確認してください';
      if (p === 3 && rec.date < args[1]) return '分娩日以降を指定してください';
      if (p === 3 && rec.date > toDateString(new Date())) return '日付は今日以前を指定してください';
      if (typeof rec.memo !== 'string' || (p === 3 && /^\s*=/.test(rec.memo))) return 'メモを確認してください';
      if (death) {
        if (!Number.isSafeInteger(rec.count) || rec.count < 1) return '死亡頭数は1以上の整数で入力してください';
        if (typeof rec.cause !== 'string' || (p === 3 && (/^\s*=/.test(rec.cause) ||
            (rec.cause !== args[2].cause && ['', '圧死', '虚弱', '下痢', 'その他'].indexOf(rec.cause) < 0)))) return '死亡原因を確認してください';
        if ((rec.weightKg !== '' && (!Number.isFinite(rec.weightKg) || rec.weightKg < 0)) ||
            rec.weightKg !== args[2].weightKg) return '元の体重を確認してください';
        if (rec.deathSource !== undefined && ['nursing', 'accident', 'both'].indexOf(rec.deathSource) < 0) return '死亡の登録元を確認してください';
      } else {
        if (!Number.isSafeInteger(rec.weaned) || rec.weaned < 0 || !Number.isSafeInteger(rec.deaths) || rec.deaths < 0 ||
            (rec.deathsBlank !== undefined && typeof rec.deathsBlank !== 'boolean') || (rec.deathsBlank && rec.deaths)) return '離乳・死亡頭数を確認してください';
      }
    }
    return '';
  }
  if (type === 'changeFosterTransfer') {
    // 旧版で自動作成した対だけは空のIDで照合する。削除時は変更後の値をnullにする。
    var previousId = operation.args[0], previous = operation.args[1], next = operation.args[2];
    if ((previousId !== '' && !validOperationId_(previousId)) || previousId === operation.id) return '里子移動IDを確認してください';
    var error = validateQueuedOperation_({ type: 'recordFosterTransfer', id: operation.id, args: previous });
    if (error || next === null) return error;
    error = validateQueuedOperation_({ type: 'recordFosterTransfer', id: operation.id, args: next });
    if (error) return error;
    if (previous[0] !== next[0] || previous[1] !== next[1] || previous[2] !== next[2]) return '元の里子記録の移動元を確認してください';
    return '';
  }
  if (!String(operation.args[0] === null || operation.args[0] === undefined ? '' : operation.args[0]).trim()) return '対象の母豚NoまたはPENを確認してください';
  var dateColumns = {
    recordMovement: [2], recordBTValue: [2], recordStatusChange: [2], recordMating: [1],
    recordFarrowing: [1], recordWeaning: [1], recordNursingAccident: [1], recordPenTasks: [2],
    deletePenTask: [2], deleteBreedingRecord: [1], deleteMatingRecord: [1], deleteFarrowingRecord: [1], deleteWeaningRecord: [1],
    updateMatingRecord: [1, 2], updateFarrowingRecord: [1, 4], updateWeaningRecord: [1, 4], updateBTRecord: [1, 3],
    recordMatingPlan: [2], deleteMatingPlan: [1], recordNursingGroup: [1, 2],
    recordFosterTransfer: [1, 4, 6],
    recordNursingEvent: [1, 2], recordNursingWeaning: operation.args.length === 6 ? [1, 5] : [1], upsertSowMaster: operation.args[1] ? [1] : []
  };
  for (var i = 0; i < dateColumns[type].length; i++) {
    var dateText = String(operation.args[dateColumns[type][i]] || '');
    var date = /^\d{4}-\d{2}-\d{2}$/.test(dateText) ? new Date(dateText + 'T00:00:00Z') : null;
    if (!date || isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateText) return '日付を確認してください';
  }
  if (type === 'recordBTValue' && (!isFinite(Number(operation.args[1])) || Number(operation.args[1]) <= 0)) return 'BT値を確認してください';
  if (type === 'recordBTValue' && operation.args.length === 4 && typeof operation.args[3] !== 'boolean') return '発情兆候を確認してください';
  if ((type === 'updateBTRecord' || type === 'deleteBreedingRecord') && operation.args.length === 6) {
    var selector = operation.args[5];
    if (!selector || typeof selector !== 'object' || Array.isArray(selector)) return '修正対象の記録を確認してください';
    if (typeof selector.oldHeatSign !== 'boolean') return '修正前の発情兆候を確認してください';
    if (selector.heatSign !== undefined && typeof selector.heatSign !== 'boolean') return '発情兆候を確認してください';
    if (selector.oldPenNo !== undefined && typeof selector.oldPenNo !== 'string') return '修正前のペンNoを確認してください';
    if (selector.oldStatus !== undefined && typeof selector.oldStatus !== 'string') return '修正前の状態を確認してください';
  }
  if (type === 'recordMovement' && !String(operation.args[1] || '').trim()) return '移動先PENを確認してください';
  if (type === 'recordStatusChange' && !String(operation.args[1] || '').trim()) return '状態を確認してください';
  if (type === 'recordFosterTransfer') {
    var transfer = operation.args;
    for (var t = 0; t < transfer.length; t++) {
      if (t !== 7 && typeof transfer[t] !== 'string') return '里子の送信項目が不正です';
    }
    if (!transfer[3].trim() || transfer[0].trim() === transfer[3].trim() ||
        /^\s*=/.test(transfer[0]) || /^\s*=/.test(transfer[3])) return '移動元と移動先の母豚Noを確認してください';
    var fosterPen = /^10(?:0[1-9]|1[01])$/;
    if (!fosterPen.test(transfer[2]) || !fosterPen.test(transfer[5]) || transfer[2] === transfer[5]) return '移動元と移動先は1001～1011の異なるペンを指定してください';
    if (!Number.isSafeInteger(transfer[7]) || transfer[7] < 1) return '里子頭数は1以上の整数で入力してください';
  }
  if (type === 'recordFarrowing' || type === 'recordWeaning' || type === 'recordNursingAccident') {
    var count = Number(operation.args[2]);
    var minimum = type === 'recordWeaning' ? 0 : 1;
    if (operation.args[2] === '' || operation.args[2] === null || !isFinite(count) || count < minimum || Math.floor(count) !== count) return '頭数を確認してください';
    if (type === 'recordFarrowing') {
      var stillBorn = Number(operation.args[3]);
      if (operation.args.length === 8) {
        var stillBlack = Number(operation.args[4]);
        if (!isFinite(stillBlack) || stillBlack < 0 || Math.floor(stillBlack) !== stillBlack) return '死産数を確認してください';
        stillBorn += stillBlack;
      }
      if (!isFinite(stillBorn) || stillBorn < 0 || Math.floor(stillBorn) !== stillBorn || stillBorn > count) return '死産数を確認してください';
    }
  }
  return '';
}

function validOperationId_(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,120}$/.test(id);
}

function queuedMatingOptions_(operation) {
  if (!operation || operation.type !== 'recordMating') return null;
  var options = {};
  ['semenCollectionDate', 'semenMaker'].forEach(function(key) {
    if (typeof operation[key] === 'string' && operation[key]) options[key] = operation[key];
  });
  if (options.semenCollectionDate && operation.semenAgeDays !== undefined && operation.semenAgeDays !== null) options.semenAgeDays = operation.semenAgeDays;
  return Object.keys(options).length ? options : null;
}

function dispatchQueuedOperation_(type, args, authToken, operation) {
  // 既存シートの欠落は書込み前に判定する。マスタ/設定の修復後に同じIDを
  // 再送可能にし、複数シートを使う種付・離乳も片方だけ書き込まない。
  var requiredSheets = {
    recordMovement: ['繁殖管理', 'ペンマスタ'], recordBTValue: ['繁殖管理'], recordStatusChange: ['繁殖管理'],
    recordMating: ['種付', '繁殖管理'], recordFarrowing: ['分娩'], recordWeaning: ['離乳', '繁殖管理', 'ペンマスタ'],
    recordFosterTransfer: ['繁殖管理', 'ペンマスタ', '種付', '分娩', '離乳', 'ほ育事故'],
    changeFosterTransfer: ['哺乳群編成', '繁殖管理', 'ペンマスタ', '種付', '分娩', '離乳', 'ほ育事故'],
    changeNursingDeath: ['分娩', '離乳'],
    changeNursingWeaning: ['分娩', '離乳', '繁殖管理'],
    deleteBreedingRecord: ['繁殖管理'], deleteMatingRecord: ['種付'], deleteFarrowingRecord: ['分娩'], deleteWeaningRecord: ['離乳'],
    updateMatingRecord: ['種付'], updateFarrowingRecord: ['分娩'], updateWeaningRecord: ['離乳'], updateBTRecord: ['繁殖管理']
  }[type] || [];
  if (requiredSheets.length) {
    var ss = getSpreadsheet();
    for (var s = 0; s < requiredSheets.length; s++) {
      if (!ss.getSheetByName(requiredSheets[s])) return { success: false, error: requiredSheets[s] + 'シートが見つかりません。管理者へ連絡してください。' };
    }
  }
  switch (type) {
    case 'recordMovement':
      return recordMovement(args[0], args[1], args[2], authToken);
    case 'recordBTValue':
      return recordBTValue(args[0], args[1], args[2], authToken, args[3]);
    case 'recordStatusChange':
      return recordStatusChange(args[0], args[1], args[2], authToken);
    case 'recordMating':
      var matingOptions = queuedMatingOptions_(operation);
      return matingOptions ? recordMating(args[0], args[1], authToken, matingOptions) : recordMating(args[0], args[1], authToken);
    case 'recordFarrowing':
      if (args.length === 8) return recordFarrowing(args[0], args[1], args[2], args[3], authToken, args[4], args[5], args[6], args[7]);
      return recordFarrowing(args[0], args[1], args[2], args[3], authToken);
    case 'recordWeaning':
      return recordWeaning(args[0], args[1], args[2], args[3], authToken);
    case 'recordNursingAccident':
      if (args.length === 6) return recordNursingAccident(args[0], args[1], args[2], authToken, args[3], args[4], args[5]);
      return recordNursingAccident(args[0], args[1], args[2], authToken);
    case 'changeNursingDeath':
      return changeNursingDeath_(ss, operation);
    case 'changeNursingWeaning':
      return changeNursingWeaning_(ss, operation);
    case 'recordNursingWeaning':
      if (args.length === 6) return recordNursingWeaning(args[0], args[1], args[2], args[3], args[4], authToken, args[5]);
      return recordNursingWeaning(args[0], args[1], args[2], args[3], args[4], authToken);
    case 'recordNursingGroup':
      return recordNursingGroup(args[0], args[1], args[2], args[3], args[4], args[5], authToken);
    case 'recordNursingEvent':
      return recordNursingEvent(args[0], args[1], args[2], args[3], args[4], args[5], args[6], args[7], authToken);
    case 'recordFosterTransfer':
    case 'changeFosterTransfer':
      return saveFosterTransfer_(ss, operation);
    case 'recordMatingPlan':
      return recordMatingPlan(args[0], args[1], args[2], args[3], authToken);
    case 'deleteMatingPlan':
      return deleteMatingPlan(args[0], args[1], authToken);
    case 'saveSemenMakers':
      return saveSemenMakers(args[0], authToken);
    case 'upsertSowMaster':
      return upsertSowMaster(args[0], args[1], args[2], args[3], authToken);
    case 'batchUpsertSowMaster':
      return batchUpsertSowMaster(args[0], authToken);
    case 'recordPenTasks':
      return recordPenTasks(args[0], args[1], args[2], authToken);
    case 'deletePenTask':
      return deletePenTask(args[0], args[1], args[2], authToken);
    case 'deleteBreedingRecord':
      if (args.length === 6) return deleteBreedingRecord(args[0], args[1], args[2], args[3], args[4], authToken, args[5]);
      return deleteBreedingRecord(args[0], args[1], args[2], args[3], args[4], authToken);
    case 'deleteMatingRecord':
      return deleteMatingRecord(args[0], args[1], authToken);
    case 'deleteFarrowingRecord':
      return deleteFarrowingRecord(args[0], args[1], args[2], args[3], authToken);
    case 'deleteWeaningRecord':
      return deleteWeaningRecord(args[0], args[1], args[2], args[3], authToken);
    case 'updateMatingRecord':
      return updateMatingRecord(args[0], args[1], args[2], authToken);
    case 'updateFarrowingRecord':
      return updateFarrowingRecord(args[0], args[1], args[2], args[3], args[4], args[5], args[6], authToken);
    case 'updateWeaningRecord':
      return updateWeaningRecord(args[0], args[1], args[2], args[3], args[4], args[5], args[6], authToken);
    case 'updateBTRecord':
      if (args.length === 6) return updateBTRecord(args[0], args[1], args[2], args[3], args[4], authToken, args[5]);
      return updateBTRecord(args[0], args[1], args[2], args[3], args[4], authToken);
  }
  return { success: false, error: '未対応の保存処理です' };
}

function ensureOfflineSyncLogSheet_(ss) {
  var sheet = ss.getSheetByName(OFFLINE_SYNC_LOG_SHEET);
  if (sheet) return sheet;

  sheet = ss.insertSheet(OFFLINE_SYNC_LOG_SHEET);
  sheet.getRange(1, 1, 1, 4).setValues([['操作ID', '完了日時', '処理', '結果']]);
  sheet.setFrozenRows(1);
  sheet.hideSheet();
  return sheet;
}

function findOfflineSyncEntry_(sheet, operationId) {
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return null;
  var match = sheet.getRange(2, 1, lastRow - 1, 1).createTextFinder(String(operationId))
    .matchEntireCell(true).useRegularExpression(false).findNext();
  if (!match) return null;
  var row = match.getRow();
  try {
    var value = JSON.parse(String(sheet.getRange(row, 4).getValue() || '{}'));
    // 旧履歴のsuccess:trueはそのまま使用する。破損・空の履歴を成功扱いしない。
    if (!value.state && value.success !== true) value = { state: 'uncertain' };
    return { row: row, value: value };
  } catch (e) {
    return { row: row, value: { state: 'uncertain' } };
  }
}

function saveOfflineSyncEntry_(sheet, row, operation, value) {
  row = row || sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, 4).setValues([[operation.id, new Date(), operation.type, JSON.stringify(value)]]);
  return row;
}

function queuedOperationFingerprint_(operation) {
  // Metadata changes must not reuse a completed operation ID. Keep old hashes
  // byte-for-byte compatible for the queues already stored on existing devices.
  var fields = [operation.type, operation.args];
  var matingOptions = queuedMatingOptions_(operation);
  if (matingOptions) fields.push(matingOptions);
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(fields), Utilities.Charset.UTF_8);
  return bytes.map(function(value) { return ('0' + ((value + 256) % 256).toString(16)).slice(-2); }).join('');
}

function isRetryableQueuedError_(message) {
  return queuedErrorResult_(message).retryable;
}
