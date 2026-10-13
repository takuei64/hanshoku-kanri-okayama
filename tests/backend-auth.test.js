const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');

function authEnvironment() {
  let now = Date.now();
  const properties = new Map([['BREEDING_APP_PASSWORD', 'fixture-password-only']]);
  const cache = new Map();
  let unavailable = false;
  const context = vm.createContext({ Date: class extends Date { static now() { return now; } },
    PropertiesService: { getScriptProperties: () => ({
      getProperty(key) { if (unavailable) throw new Error('Service temporarily unavailable'); return properties.get(key) || null; },
      setProperty(key, value) { if (unavailable) throw new Error('Service temporarily unavailable'); properties.set(key, value); }
    }) },
    CacheService: { getScriptCache: () => ({
      put(key, value, ttl) { cache.set(key, { value, until: now + ttl * 1000 }); },
      get(key) { const entry = cache.get(key); return entry && entry.until > now ? entry.value : null; }
    }) },
    Utilities: { getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (_type, value) => [...crypto.createHash('sha256').update(value).digest()] },
    ContentService: { MimeType: { JSON: 'json', JAVASCRIPT: 'js' }, createTextOutput: text => ({ text, setMimeType() { return this; } }) }
  });
  for (const name of ['auth.js', 'webapp.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script-project', name), 'utf8'), context);
  return { context, properties, cache, advance(ms) { now += ms; }, outage(value) { unavailable = value; } };
}

test('device credential renews after access cache expiry and survives a lost renewal response', () => {
  const h = authEnvironment(), api = h.context;
  const login = api.issueAuthToken('fixture-password-only');
  assert.equal(api.isAuthTokenValid_(login.token), true);
  assert.match(login.refreshToken, /^[a-f0-9]{64}$/);
  assert.ok(![...h.properties.values()].join('').includes(login.refreshToken), 'server stores hashes only');
  h.advance(7 * 60 * 60 * 1000);
  assert.equal(api.isAuthTokenValid_(login.token), false);
  const lost = api.renewAuthToken(login.refreshToken, login.token);
  const retry = api.renewAuthToken(login.refreshToken, login.token);
  assert.notEqual(retry.token, lost.token);
  assert.equal(retry.refreshToken, login.refreshToken);
  assert.equal(api.isAuthTokenValid_(retry.token), true);
});

test('valid legacy access enrols once; expired access cannot mint a device credential', () => {
  const h = authEnvironment(), api = h.context;
  h.cache.set('auth_token_fixture-legacy', { value: '1', until: Date.now() + 1000 });
  const upgraded = api.renewAuthToken('', 'fixture-legacy');
  assert.ok(upgraded.refreshToken);
  h.advance(2000);
  assert.throws(() => api.renewAuthToken('', 'fixture-legacy'), error => error.code === 'AUTH_REQUIRED');
});

test('revocation and password changes invalidate device credentials and their access sessions', () => {
  for (const change of ['revoke', 'password']) {
    const h = authEnvironment(), api = h.context, login = api.issueAuthToken('fixture-password-only');
    if (change === 'revoke') h.properties.delete(api.AUTH_DEVICE_PREFIX + api.authDigest_(login.refreshToken));
    else h.properties.set('BREEDING_APP_PASSWORD', 'changed-fixture-password');
    assert.equal(api.isAuthTokenValid_(login.token), false);
    assert.throws(() => api.renewAuthToken(login.refreshToken, login.token), error => error.code === 'AUTH_REQUIRED');
    assert.throws(() => api.renewAuthToken('', login.token), error => error.code === 'AUTH_REQUIRED');
  }
});

test('invalid, corrupted, or long-unused credentials never bypass authentication', () => {
  const h = authEnvironment(), api = h.context, login = api.issueAuthToken('fixture-password-only');
  assert.throws(() => api.renewAuthToken('invalid', login.token), error => error.code === 'AUTH_REQUIRED');
  assert.throws(() => api.renewAuthToken('a'.repeat(64), login.token), error => error.code === 'AUTH_REQUIRED');
  h.advance(91 * 24 * 60 * 60 * 1000);
  assert.throws(() => api.renewAuthToken(login.refreshToken, ''), error => error.code === 'AUTH_REQUIRED');
});

test('temporary credential-service failure is retryable and does not masquerade as revocation', () => {
  const h = authEnvironment(), api = h.context, login = api.issueAuthToken('fixture-password-only');
  h.outage(true);
  const output = api.doGet({ parameter: { action: 'pwa', method: 'renewAuthToken', requestId: 'fixture-renewal',
    transport: 'json', token: '', payload: JSON.stringify([login.refreshToken]) } });
  const response = JSON.parse(output.text);
  assert.equal(response.ok, false);
  assert.equal(response.authRequired, false);
  assert.equal(response.retryable, true);
  h.outage(false);
  assert.ok(api.renewAuthToken(login.refreshToken, '').token);
});

test('JSON and JSONP renewal routes authenticate the credential before issuing new access', () => {
  const h = authEnvironment(), api = h.context, login = api.issueAuthToken('fixture-password-only');
  h.advance(7 * 60 * 60 * 1000);
  for (const transport of ['json', '']) {
    const output = api.doGet({ parameter: { action: 'pwa', method: 'renewAuthToken', requestId: 'fixture-renewal',
      transport, payload: JSON.stringify([login.refreshToken]) } });
    const response = JSON.parse(transport ? output.text : output.text.slice('PwaJsonp.handle('.length, -2));
    assert.equal(response.ok, true);
    assert.equal(api.isAuthTokenValid_(response.result.token), true);
  }
  const output = api.doGet({ parameter: { action: 'pwa', method: 'renewAuthToken', requestId: 'fixture-denied', transport: 'json', payload: '[""]' } });
  assert.equal(JSON.parse(output.text).authRequired, true);
});

test('body-only POST renews access and rejects an unauthenticated or malformed request', () => {
  const h = authEnvironment(), api = h.context, login = api.issueAuthToken('fixture-password-only');
  h.advance(7 * 60 * 60 * 1000);
  const response = JSON.parse(api.doPost({ postData: { contents: JSON.stringify({ refreshToken: login.refreshToken }) } }).text);
  assert.equal(response.ok, true);
  assert.equal(api.isAuthTokenValid_(response.result.token), true);
  assert.equal(JSON.parse(api.doPost({ postData: { contents: '{}' } }).text).authRequired, true);
  assert.equal(JSON.parse(api.doPost({ postData: { contents: 'broken' } }).text).ok, false);
});
