/** 廃用日は、表示用 IMPORTRANGE ではなく確認済みの元台帳へ書く。 */
var OKAYAMA_SOW_MASTER_SOURCE_ID = '1zEjIKaNeY9PDo6YLyXDWjni9-qG3Fyeo6rSSKhRapJk';

function prepareSowRetirementWrite_(ss, sowNo, date) {
  var sheet = ss.getSheetByName('母豚記録');
  if (!sheet) throw new Error('母豚記録シートが見つかりません');
  var formula = sheet.getRange(1, 1).getFormulas()[0][0] || '';
  var linked = false;
  if (formula) {
    var source = formula.match(/IMPORTRANGE\s*\(\s*"([^"]+)"\s*[,;]\s*"母豚記録!A:I"/i);
    if (!source || source[1] !== OKAYAMA_SOW_MASTER_SOURCE_ID) {
      throw new Error('母豚記録の連携元を確認できません。台帳設定を確認してください');
    }
    sheet = SpreadsheetApp.openById(OKAYAMA_SOW_MASTER_SOURCE_ID).getSheetByName('母豚記録');
    if (!sheet) throw new Error('連携元の母豚記録が見つかりません。台帳を確認してください');
    if (sheet.getRange(1, 1).getFormulas()[0][0]) throw new Error('連携元の母豚記録が数式のため更新できません。台帳を確認してください');
    linked = true;
  }
  var rows = sheet.getDataRange().getValues();
  var headers = rows[0].map(function(v) { return String(v).trim(); });
  var sowColumn = headers.indexOf('母豚番号'), dateColumn = headers.indexOf('廃用日');
  if (sowColumn < 0 || dateColumn < 0 || headers.lastIndexOf('母豚番号') !== sowColumn || headers.lastIndexOf('廃用日') !== dateColumn) {
    throw new Error('母豚記録の母豚番号・廃用日列を確認してください');
  }
  var found = [];
  for (var i = 1; i < rows.length; i++) {
    if (normalizeSowNo(rows[i][sowColumn]) === normalizeSowNo(sowNo)) found.push(i + 1);
  }
  if (found.length !== 1) throw new Error(found.length ? '元台帳に同じ母豚番号が複数あります。台帳を確認してください' : '元台帳に母豚番号がありません。台帳を確認してください');
  var cell = sheet.getRange(found[0], dateColumn + 1);
  assertRetirementCellWritable_(cell, date);
  return { cell: cell, date: date, linked: linked };
}

function assertRetirementCellWritable_(cell, date) {
  if (cell.getFormulas()[0][0]) throw new Error('元台帳の廃用日が数式のため変更できません。台帳を確認してください');
  var value = cell.getValue();
  if (value !== '' && value != null && (!(value instanceof Date) || toDateString(value) !== toDateString(date))) {
    throw new Error('元台帳には別の廃用日が登録されています。日付を確認してください');
  }
}

function applySowRetirementWrite_(plan) {
  // 事前確認後に元台帳が変更されていないか、書く直前にも確認する。
  assertRetirementCellWritable_(plan.cell, plan.date);
  if (plan.cell.getValue() === '' || plan.cell.getValue() == null) {
    markQueuedMutation_();
    plan.cell.setValue(plan.date);
    SpreadsheetApp.flush();
  }
  return { synced: true, linked: plan.linked, retirementDate: toDateString(plan.date) };
}
