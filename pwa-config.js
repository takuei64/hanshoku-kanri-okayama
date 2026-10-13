(function(global) {
  'use strict';
  global.OKAYAMA_APP_CONFIG = {
    backendUrl: 'https://script.google.com/macros/s/AKfycbzEhyJyyDuSIlMo3Yek5MBVKWbkZ8ic6kKrZ5z3wNaAp1PxU9FLZYqihU4Z_IdFUFGh/exec',
    storageNamespace: 'hanshoku-kanri-okayama-v1',
    pingTimeoutMs: 3500,
    requestTimeoutMs: 15000,
    backgroundPingTimeoutMs: 10000,
    backgroundRequestTimeoutMs: 30000
  };
})(typeof window !== 'undefined' ? window : self);
