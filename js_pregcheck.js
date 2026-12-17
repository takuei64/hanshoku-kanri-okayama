// 妊娠鑑定画面

var PregCheck = {
  list: [],
  selectedSow: null,
  startDays: 20,

  render: function() {
    var container = document.getElementById('pregcheck-list');
    if (PregCheck.list.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<div class="icon">&#10003;</div>' +
          '<div>鑑定対象はありません</div>' +
        '</div>';
      return;
    }

    var html = '<div class="loc-group-header">鑑定対象 ' + PregCheck.list.length + '頭（最終種付から' + PregCheck.startDays + '日以上）</div>';
    for (var i = 0; i < PregCheck.list.length; i++) {
      var s = PregCheck.list[i];
      html += '<div class="list-item" id="preg-' + s.sowNo + '" style="flex-wrap:wrap;gap:6px">';
      html += '<div class="preg-info">';
      html += '<strong class="preg-sow">No.' + s.sowNo + '</strong>';
      html += '<span class="preg-pen">Pen ' + s.penNo + '</span>';
      html += '<div style="font-size:12px;color:var(--text-sub);margin-top:2px">種付' + s.days + '日目（' + s.mateDate + '）</div>';
      html += '</div>';
      html += '<div style="display:flex;gap:4px">';
      html += '<button class="btn-move-sm" style="background:var(--success)" onclick="PregCheck.confirm(\'' + s.sowNo + '\',\'妊娠鑑定済\')">合格</button>';
      html += '<button class="btn-move-sm" style="background:var(--danger)" onclick="Breeding.openStatusModal(\'' + s.sowNo + '\',\'流産\')">流産</button>';
      html += '<button class="btn-move-sm" style="background:var(--danger)" onclick="PregCheck.confirm(\'' + s.sowNo + '\',\'空胎\')">空胎</button>';
      html += '</div>';
      html += Breeding.renderHistory(s);
      html += '</div>';
    }
    container.innerHTML = html;
  },

  // 繁殖・妊鑑のどちらから判定しても、両方の一覧から外す。
  finishLocal: function(sowNo, status, dateStr) {
    var location = SowLocation.findSow(sowNo);
    if (location && location.latestMatingDate > dateStr) return false;
    PregCheck.list = PregCheck.list.filter(function(s) { return String(s.sowNo) !== String(sowNo); });
    ReheatCheck.list = ReheatCheck.list.filter(function(s) { return String(s.sowNo) !== String(sowNo); });
    if (location) {
      location.status = status;
      if (status === '空胎') location.emptyDate = dateStr;
      else location.pregnancyDoneDate = dateStr;
    }
    return true;
  },

  confirm: async function(sowNo, status) {
    var pregRow = PregCheck.list.find(function(s) { return String(s.sowNo) === String(sowNo); });
    if (!pregRow) return;
    var dateStr = App.today();
    if (!await OfflineSync.enqueueDurably('recordStatusChange', [sowNo, status, dateStr], { applyLocal: function() {
      if (!PregCheck.finishLocal(sowNo, status, dateStr)) return;
      setTimeout(function() { PregCheck.render(); }, 500);
      if (status === '空胎') {
        Breeding.list = Breeding.list.filter(function(s) { return String(s.sowNo) !== String(sowNo); });
        Breeding.list.push({
          sowNo: String(sowNo),
          penNo: pregRow.penNo || '不明',
          reason: '空胎 0日目',
          group: 0,
          days: 0,
          status: '空胎',
          reproductiveHistory: pregRow.reproductiveHistory,
          btHistory: []
        });
      }
    } })) return;
    App.toast(status + ' No.' + sowNo);
  }
};
