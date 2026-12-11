(function() {
  'use strict';

  // 未送信がなくても、圏外であることは左上へ明示する。
  var originalUpdateStatus = OfflineSync.updateStatus;
  OfflineSync.updateStatus = function() {
    originalUpdateStatus.apply(OfflineSync, arguments);
    if ((navigator.onLine !== false && PwaNetwork.result.state !== 'offline' && PwaNetwork.result.state !== 'server') || OfflineSync.pendingCount() || OfflineSync.failedCount() || OfflineSync.needsRefresh || !OfflineSync.storageAvailable) return;
    var status = document.getElementById('sync-status');
    if (!status) return;
    status.textContent = 'オフライン';
    status.className = 'sync-status sync-waiting';
    status.title = '保存済みデータを表示しています';
  };

  var originalShowStatus = OfflineSync.showStatus;
  OfflineSync.showStatus = function() {
    if ((navigator.onLine === false || PwaNetwork.result.state === 'offline' || PwaNetwork.result.state === 'server') && !OfflineSync.pendingCount() && !OfflineSync.failedCount() && !OfflineSync.needsRefresh && OfflineSync.storageAvailable) {
      App.toast('オフラインです。保存済みデータを表示中です');
      return;
    }
    originalShowStatus.apply(OfflineSync, arguments);
  };

  // Androidの「戻る」スワイプでアプリが閉じないようにする。
  // 戻る操作は、開いている入力画面を閉じる → 繁殖画面へ戻る、の順に使い、アプリ自体は閉じない。
  var BackGuard = {
    ensure: function() {
      try {
        if (!history.state || !history.state.breedingGuard) {
          history.pushState({ breedingGuard: true }, '', location.href);
        }
      } catch (e) {}
    },
    onPop: function() {
      var open = document.querySelectorAll('.modal-overlay.active');
      if (open.length) {
        for (var i = 0; i < open.length; i++) App.hideModal(open[i].id);
      } else if (typeof App !== 'undefined' && App.currentPage !== 'breeding') {
        App.navigateTo('breeding');
      } else if (typeof App !== 'undefined') {
        App.toast('アプリを閉じるときはホームボタンを使ってください');
      }
      BackGuard.ensure();
    }
  };
  window.addEventListener('popstate', BackGuard.onPop);
  // Chromeは操作なしで積んだ履歴を戻る操作で飛ばすため、タップのたびに積み直しを確認する。
  document.addEventListener('click', BackGuard.ensure, true);
  document.addEventListener('touchend', BackGuard.ensure, true);

  document.addEventListener('DOMContentLoaded', function() {
    BackGuard.ensure();
    PwaShell.init();
    OfflineSync.updateStatus();
  });
})();
