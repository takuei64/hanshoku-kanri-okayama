// 再発情確認画面

var ReheatCheck = {
  list: [],

  /** 統合リスト（繁殖タブ）に描画を委譲 */
  render: function() {
    Breeding.render();
  },

  getBadgeClass: function(status) {
    return App.getStatusBadgeClass(status);
  },

  addBTLocal: function(sowNo, bt, dateStr, heatSign) {
    sowNo = String(sowNo);
    var updated = false;
    for (var i = 0; i < ReheatCheck.list.length; i++) {
      if (String(ReheatCheck.list[i].sowNo) === sowNo) {
        if (!ReheatCheck.list[i].btHistory) ReheatCheck.list[i].btHistory = [];
        var entry = { date: dateStr, bt: bt };
        if (heatSign === true) entry.heatSign = true;
        ReheatCheck.list[i].btHistory.unshift(entry);
        ReheatCheck.list[i].btHistory.sort(function(a, b) {
          return String(b.date || '').localeCompare(String(a.date || ''));
        });
        updated = true;
        break;
      }
    }
    if (updated && App.currentPage === 'breeding') ReheatCheck.render();
  },

  removeLocal: function(sowNo) {
    sowNo = String(sowNo);
    ReheatCheck.list = ReheatCheck.list.filter(function(s) { return String(s.sowNo) !== sowNo; });
    ReheatCheck.render();
  },

  confirmDone: async function(sowNo) {
    if (!await OfflineSync.enqueueDurably('recordStatusChange', [sowNo, '再発情確認終了', App.today()], {
      applyLocal: function() { ReheatCheck.removeLocal(sowNo); }
    })) return;
    App.toast('確認済 No.' + sowNo);
  }
};
