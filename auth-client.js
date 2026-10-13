(function(global) {
  'use strict';
  global.PwaAuthTransport = {
    renew: async function(backendUrl, credentials) {
      var controller = new AbortController();
      var timer = setTimeout(function() { controller.abort(); }, 15000);
      try {
        // Simple CORS POST: long-lived credentials never appear in a URL or browser history.
        var response = await fetch(backendUrl, {
          method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body: JSON.stringify({ refreshToken: credentials.refreshToken || '', token: credentials.token || '' }),
          credentials: 'omit', cache: 'no-store', redirect: 'follow', signal: controller.signal
        });
        if (!response.ok) throw new Error('認証サービスへ接続できませんでした');
        var body = await response.json();
        if (!body.ok || !body.result || !body.result.token || !body.result.refreshToken) {
          var error = new Error('認証を更新できませんでした');
          error.authRequired = !!body.authRequired; error.retryable = !error.authRequired; throw error;
        }
        return body.result;
      } finally { clearTimeout(timer); }
    }
  };
})(typeof window !== 'undefined' ? window : self);
