var AUTH_PASSWORD_PROPERTY = 'BREEDING_APP_PASSWORD';
var AUTH_TOKEN_PREFIX = 'auth_token_';
var AUTH_TOKEN_TTL_SECONDS = 21600; // 6 hours
var AUTH_DEVICE_PREFIX = 'auth_device_';
var AUTH_DEVICE_TTL_SECONDS = 90 * 24 * 60 * 60;

function authRequired_() {
  var error = new Error('認証が切れました。もう一度パスワードを入力してください。');
  error.code = 'AUTH_REQUIRED';
  return error;
}

function authDigest_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value), Utilities.Charset.UTF_8)
    .map(function(byte) { return ('0' + ((byte + 256) % 256).toString(16)).slice(-2); }).join('');
}

function newAuthSecret_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
}

function issueAccessToken_(refreshToken) {
  var token = newAuthSecret_();
  CacheService.getScriptCache().put(AUTH_TOKEN_PREFIX + token, JSON.stringify({
    deviceKey: AUTH_DEVICE_PREFIX + authDigest_(refreshToken),
    passwordStamp: authDigest_(getBreedingAppPassword_())
  }), AUTH_TOKEN_TTL_SECONDS);
  return token;
}

// Device credentials are durable and revocable. Store only their hash; never the password or raw credential.
function rememberDeviceCredential_(refreshToken) {
  PropertiesService.getScriptProperties().setProperty(AUTH_DEVICE_PREFIX + authDigest_(refreshToken), JSON.stringify({
    expiresAt: Date.now() + AUTH_DEVICE_TTL_SECONDS * 1000,
    passwordStamp: authDigest_(getBreedingAppPassword_())
  }));
}

function getBreedingAppPassword_() {
  var password = PropertiesService.getScriptProperties().getProperty(AUTH_PASSWORD_PROPERTY);
  if (!password) {
    throw new Error('アプリの初期設定が未完了です。管理者へ連絡してください。');
  }
  return password;
}

function issueAuthToken(password) {
  if (String(password || '') !== getBreedingAppPassword_()) {
    throw new Error('パスワードが違います');
  }
  var refreshToken = newAuthSecret_();
  rememberDeviceCredential_(refreshToken);
  return { token: issueAccessToken_(refreshToken), expiresIn: AUTH_TOKEN_TTL_SECONDS, refreshToken: refreshToken };
}

/** Renew without a visible page. A valid legacy session can enrol once during the app upgrade. */
function renewAuthToken(refreshToken, authToken) {
  refreshToken = String(refreshToken || '');
  if (refreshToken) {
    if (!/^[a-f0-9]{64}$/i.test(refreshToken)) throw authRequired_();
    var raw = PropertiesService.getScriptProperties().getProperty(AUTH_DEVICE_PREFIX + authDigest_(refreshToken));
    var record;
    try { record = JSON.parse(raw || 'null'); } catch (error) { throw authRequired_(); }
    if (!record || !(Number(record.expiresAt) > Date.now()) ||
        record.passwordStamp !== authDigest_(getBreedingAppPassword_())) throw authRequired_();
  } else {
    requireAuth_(authToken);
    refreshToken = newAuthSecret_();
  }
  // Keep the credential stable: a lost renewal response must be safe to retry.
  rememberDeviceCredential_(refreshToken);
  return { token: issueAccessToken_(refreshToken), expiresIn: AUTH_TOKEN_TTL_SECONDS, refreshToken: refreshToken };
}

function isAuthTokenValid_(token) {
  if (!token) return false;
  var raw = CacheService.getScriptCache().get(AUTH_TOKEN_PREFIX + String(token));
  if (raw === '1') return true; // Existing sessions remain usable during rollout.
  var session;
  try { session = JSON.parse(raw || 'null'); } catch (error) { return false; }
  if (!session || session.passwordStamp !== authDigest_(getBreedingAppPassword_())) return false;
  var device;
  try { device = JSON.parse(PropertiesService.getScriptProperties().getProperty(session.deviceKey) || 'null'); }
  catch (error) { if (error instanceof SyntaxError) return false; throw error; }
  return !!device && Number(device.expiresAt) > Date.now() && device.passwordStamp === session.passwordStamp;
}

function requireAuth_(token) {
  if (!isAuthTokenValid_(token)) {
    throw authRequired_();
  }
}

/** 疎通確認は認証不要。業務データや認証情報を返さず、シートも開かない。 */
function ping(authToken) {
  try {
    var authenticated = isAuthTokenValid_(authToken);
    return {
      reachable: true, authenticated: authenticated,
      status: authenticated ? 'online' : 'auth', authRequired: !authenticated,
      retryable: false, protocolVersion: 3
    };
  } catch (error) {
    return {
      reachable: true, authenticated: false, status: 'server',
      authRequired: false, retryable: true, errorKind: 'network',
      error: '認証サービスへ一時的に接続できません。', protocolVersion: 3
    };
  }
}
