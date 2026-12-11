const { test, expect, chromium } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const appUrl = 'http://127.0.0.1:8765/hanshoku-kanri-okayama/';
const prefix = 'hanshoku-kanri-okayama-v1:';
const fixture = { morningList: [{ sowNo: '900', penNo: '1', reason: '育成', btHistory: [] }],
  locationList: [{ sowNo: '900', penNo: '1', area: '繁殖舎', info: '育成' }] };

async function seed(context, token = 'fixture-access') {
  await context.addInitScript(({ prefix, fixture, token }) => {
    if (localStorage.getItem(prefix + 'background-auth-fixture')) return;
    localStorage.setItem(prefix + 'data-snapshot', JSON.stringify(fixture));
    localStorage.setItem(prefix + 'auth-token', token);
    localStorage.setItem(prefix + 'refresh-token', 'fixture-device-credential');
    localStorage.setItem(prefix + 'background-auth-fixture', '1');
  }, { prefix, fixture, token });
}

async function enterBT(page) {
  await page.locator('#card-900 .btn-bt').click();
  await page.locator('#bt-value').fill('29');
  await page.locator('#bt-date').fill('2026-10-13');
  await page.locator('#bt-modal .submit-btn').click();
}

test('BT入力の完了表示は端末DBへの保存と送信予約の両方を待つ', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await seed(context);
  await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
  const page = await context.newPage(); await page.goto(appUrl);
  await page.evaluate(() => {
    const original = PwaSyncStore.putOperation;
    const stored = new Promise(resolve => { window.fixtureCommit = resolve; });
    const registered = new Promise(resolve => { window.fixtureRegister = resolve; });
    PwaSyncStore.putOperation = function(...args) { return stored.then(() => original.apply(this, args)); };
    PwaBackgroundSync.register = () => registered;
  });
  await enterBT(page);
  await expect(page.locator('#bt-modal')).toBeVisible();
  await page.locator('#bt-modal .submit-btn').click(); // A quick second tap must not duplicate input.
  expect(await page.evaluate(() => OfflineSync.loadQueue().length)).toBe(1);
  await page.evaluate(() => fixtureCommit());
  await expect.poll(() => page.evaluate(async () => (await PwaSyncStore.getOperations()).length)).toBe(1);
  await expect(page.locator('#bt-modal')).toBeVisible();
  await page.evaluate(() => fixtureRegister(true));
  await expect(page.locator('#bt-modal')).not.toBeVisible();
  expect(await page.evaluate(() => OfflineSync.loadQueue().length)).toBe(1);
  await context.close();
});

test('全画面を閉じた後、期限切れ認証をSWが自動更新して同じIDのBTを送信する', async () => {
  // Chromium disables Background Sync in incognito contexts. Use a disposable normal profile.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kibi-background-sync-'));
  const context = await chromium.launchPersistentContext(profile, { headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chromium',
    ignoreDefaultArgs: ['--disable-background-networking'] });
  try {
    await context.grantPermissions(['background-sync'], { origin: new URL(appUrl).origin });
    const cdp = await context.newCDPSession(context.pages()[0]);
    let registrationId;
    cdp.on('ServiceWorker.workerRegistrationUpdated', event => {
      for (const registration of event.registrations) if (registration.scopeURL === appUrl) registrationId = registration.registrationId;
    });
    await cdp.send('ServiceWorker.enable');
    await seed(context, 'expired-fixture-access');
    await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
    let networkAvailable = false;
    const delivered = [], renewals = [];
    await context.route('**/mock-backend**', async route => {
      if (!networkAvailable) return route.abort('internetdisconnected');
      const url = new URL(route.request().url()), posted = route.request().postDataJSON();
      const method = posted ? 'renewAuthToken' : url.searchParams.get('method');
      const args = posted ? [posted.refreshToken] : JSON.parse(url.searchParams.get('payload') || '[]');
      const token = posted ? posted.token : url.searchParams.get('token');
      let result;
      if (method === 'ping') result = { reachable: true, authenticated: token === 'renewed-fixture-access', status: token === 'renewed-fixture-access' ? 'online' : 'auth', protocolVersion: 3 };
      else if (method === 'renewAuthToken') {
        expect(route.request().method()).toBe('POST'); expect(url.search).toBe('');
        renewals.push(args[0]); result = { token: 'renewed-fixture-access', refreshToken: 'fixture-device-credential' };
      } else if (method === 'executeQueuedOperation') {
        expect(token).toBe('renewed-fixture-access'); delivered.push(args[0]); result = { success: true };
      } else result = fixture;
      const response = { requestId: url.searchParams.get('requestId'), ok: true, result };
      const json = !!posted || url.searchParams.get('transport') === 'json';
      await route.fulfill({ contentType: json ? 'application/json' : 'application/javascript',
        headers: { 'Access-Control-Allow-Origin': '*' }, body: json ? JSON.stringify(response) : 'PwaJsonp.handle(' + JSON.stringify(response) + ');' });
    });
    const page = await context.newPage(); await page.goto(appUrl);
    await page.evaluate(() => navigator.serviceWorker.ready);
    const worker = context.serviceWorkers()[0];
    await enterBT(page);
    await expect(page.locator('#bt-modal')).not.toBeVisible();
    const id = await page.evaluate(() => OfflineSync.loadQueue()[0].id);
    const ready = await page.evaluate(async () => ({
      rows: (await PwaSyncStore.getOperations()).map(op => op.id),
      credential: (await PwaSyncStore.getCredentials()).refreshToken,
      tags: await (await navigator.serviceWorker.ready).sync.getTags()
    }));
    expect(ready.rows).toContain(id); expect(ready.credential).toBe('fixture-device-credential');
    expect(registrationId).toBeDefined();
    // Trigger the browser's actual sync event after closing the app, without calling its handler directly.
    await page.close();
    await worker.evaluate(async () => { if (backgroundSyncRunning) await backgroundSyncRunning.catch(() => {}); });
    networkAvailable = true;
    await cdp.send('ServiceWorker.dispatchSyncEvent', { origin: new URL(appUrl).origin, registrationId,
      tag: 'okayama-pending-operations', lastChance: false });
    await expect.poll(() => delivered.length).toBe(1);
    const result = await worker.evaluate(async () => {
      if (backgroundSyncRunning) await backgroundSyncRunning.catch(() => {});
      return { clients: (await self.clients.matchAll({ type: 'window' })).length,
        rows: await PwaSyncStore.getOperations(), acks: await PwaSyncStore.consumeAcknowledgements(),
        token: (await PwaSyncStore.getCredentials()).token };
    });
    expect(result.clients).toBe(0); expect(result.rows).toEqual([]); expect(result.acks).toContain(id);
    expect(result.token).toBe('renewed-fixture-access'); expect(renewals).toEqual(['fixture-device-credential']);
    expect(delivered.map(op => op.id)).toEqual([id]); expect(delivered[0].args).toEqual(['900', 29, '2026-10-13']);
  } finally { await context.close(); fs.rmSync(profile, { recursive: true, force: true }); }
});

test('遅い旧画面の認証保存はSWが更新した新しい認証を巻き戻さない', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' }); await seed(context, 'old-access');
  await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
  const page = await context.newPage(); await page.goto(appUrl);
  const result = await page.evaluate(async () => {
    const newer = { token: 'worker-new-access', refreshToken: 'fixture-device-credential', updatedAt: Date.now() + 100 };
    await PwaSyncStore.saveCredentials(newer);
    await PwaSyncStore.saveCredentials({ token: 'old-access', refreshToken: '', updatedAt: 1 });
    await PwaAuth.restoreCredentials();
    return { local: PwaAuth.loadToken(), worker: await PwaSyncStore.getToken() };
  });
  expect(result).toEqual({ local: 'worker-new-access', worker: 'worker-new-access' }); await context.close();
});
