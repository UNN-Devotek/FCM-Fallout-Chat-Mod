import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

function pollCount(value: unknown): number {
  if (typeof value !== 'object' || value === null || !('polls' in value) || typeof value.polls !== 'number') return -1;
  return value.polls;
}

type QuietSnapshot = { active: boolean; controls: number; leaves: number; violation: boolean; violationReason: string;
  snapshot: { state: string; worldGeneration: string; observationSequence: number; observationAgeMs: number } };

for (const provider of ['zfe','xscal']) {
  test(`packaged ${provider} stays active through a quiet world and stops continuing at a loading screen`, async ({ page }) => {
    test.setTimeout(provider === 'xscal' ? 130_000 : 80_000);
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739' ? route.continue() : route.abort());
    await page.goto(`/?mode=packaged-bridge&provider=${provider}`);
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot')) as Promise<QuietSnapshot | null>;
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, controls: 1, leaves: 0, violation: false });
    const first = await snapshot();
    // The game publishes the roster once. Nothing changes afterwards.
    await page.evaluate(() => window.__FCM_SIM__?.packaged('refresh-roster'));
    await expect.poll(async () => (await snapshot())?.snapshot.observationSequence ?? -1, { timeout: 8_000 })
      .toBeGreaterThan(first!.snapshot.observationSequence);
    const published = await snapshot();
    // Real production timer ticks for longer than the 30-second evidence window.
    await page.waitForTimeout(34_000);
    const quiet = await snapshot();
    expect(quiet).toMatchObject({ active: true, controls: 1, leaves: 0, violation: false, violationReason: '',
      snapshot: { state: 'active', names: ['PeerA', 'PeerB'], worldGeneration: published!.snapshot.worldGeneration } });
    expect(quiet!.snapshot.observationSequence).toBeGreaterThan(published!.snapshot.observationSequence);
    expect(quiet!.snapshot.observationAgeMs).toBeLessThan(18000);
    // A continuation is published about every 12 seconds; wait for the next one.
    await expect.poll(async () => (await snapshot())?.snapshot.observationAgeMs ?? 99_999, { timeout: 25_000, intervals: [500] })
      .toBeLessThan(6000);
    // The host rejects a holding document whose observation was never written as active.
    await page.evaluate(() => window.__FCM_SIM__?.packaged('quiet-loading'));
    await expect.poll(snapshot, { timeout: 8_000 }).toMatchObject({ active: true, leaves: 0, violation: false,
      violationReason: '', snapshot: { state: 'holding' } });
    if (provider === 'xscal') {
      // The cache is unchanged after the load, so only the remaining window is left.
      await page.evaluate(() => window.__FCM_SIM__?.packaged('quiet-resume'));
      await expect.poll(snapshot, { timeout: 8_000 }).toMatchObject({ leaves: 0, violation: false, snapshot: { state: 'active' } });
      await expect.poll(async () => (await snapshot())?.leaves ?? -1, { timeout: 40_000, intervals: [1000] }).toBe(1);
      expect(await snapshot()).toMatchObject({ active: false, violation: false, snapshot: { state: 'inactive' } });
      // A new publication makes the roster evidence again. Whether it also starts a
      // new world generation depends on whether the bridge had already retired the old one.
      await page.evaluate(() => window.__FCM_SIM__?.packaged('refresh-roster'));
      await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ active: true, leaves: 1, violation: false,
        snapshot: { state: 'active', names: ['PeerA', 'PeerB'] } });
    }
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
  });
  test(`packaged ${provider} stops continuing when the menu can no longer be read`, async ({ page }) => {
    test.setTimeout(130_000);
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739' ? route.continue() : route.abort());
    await page.goto(`/?mode=packaged-bridge&provider=${provider}`);
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot')) as Promise<QuietSnapshot | null>;
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, controls: 1, leaves: 0, violation: false });
    const first = await snapshot();
    await page.evaluate(() => window.__FCM_SIM__?.packaged('refresh-roster'));
    await expect.poll(async () => (await snapshot())?.snapshot.observationSequence ?? -1, { timeout: 8_000 })
      .toBeGreaterThan(first!.snapshot.observationSequence);
    // The roster still reads cleanly, but the menu getter now returns an object that was
    // never published. The bridge trusts the published menu for 30 seconds and then has no
    // menu reading at all, so it must let the roster expire instead of confirming it.
    await page.evaluate(() => window.__FCM_SIM__?.packaged('menu-diverge'));
    await expect.poll(async () => (await snapshot())?.leaves ?? -1, { timeout: 90_000, intervals: [1000] }).toBe(1);
    expect(await snapshot()).toMatchObject({ active: false, violation: false, snapshot: { state: 'inactive' } });
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
  });
  test(`packaged ${provider} keeps self aliases and evidence generations consistent through travel`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739' ? route.continue() : route.abort());
    await page.goto(`/?mode=packaged-bridge&provider=${provider}&scenario=packaged-self-alias`);
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, violation: false,
      snapshot: { ownName: 'HarnessSelf', ownAliases: [], rosterSource: 'MapMenuData' } });
    const first = await snapshot();
    await page.evaluate(() => window.__FCM_SIM__?.packaged('self-label'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ violation: false,
      snapshot: { ownName: 'HarnessCharacter', ownAliases: ['harnessself'], names: ['PeerA','PeerB'],
        worldGeneration: first!.snapshot.worldGeneration } });
    const changed = await snapshot();
    expect(changed!.snapshot.observationSequence).toBeGreaterThan(first!.snapshot.observationSequence);
    await page.evaluate(() => window.__FCM_SIM__?.packaged('alternate-self-source'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ violation: false,
      snapshot: { ownName: 'HarnessSelf', ownAliases: ['harnesscharacter'], rosterSource: 'PlayerListData',
        names: ['PeerA','PeerB'], worldGeneration: first!.snapshot.worldGeneration } });
    const alternate = await snapshot();
    expect(alternate!.snapshot.observationSequence).toBeGreaterThan(changed!.snapshot.observationSequence);
    await page.evaluate(() => window.__FCM_SIM__?.packaged('loading'));
    await expect.poll(snapshot, { timeout: 8_000 }).toMatchObject({ violation: false,
      snapshot: { state: 'holding', ownName: 'HarnessSelf', ownAliases: ['harnesscharacter'],
        observationSequence: alternate!.snapshot.observationSequence } });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('resume'));
    await expect.poll(snapshot, { timeout: 8_000 }).toMatchObject({ active: true, snapshot: { state: 'active' } });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('hop'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ rebound: true, violation: false,
      snapshot: { ownAliases: [], names: ['NewPeer'] } });
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
  });
  test(`cosmetic receiver unload during native auth stops the remaining ${provider} lifecycle`, async ({ page }) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739' ? route.continue() : route.abort());
    await page.goto(`/?mode=packaged-bridge&provider=${provider}&scenario=packaged-nameplates`);
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, violation: false, nameColor: 0x167FAF });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-unload-auth'));
    await expect.poll(snapshot).toMatchObject({ disposed: true, subscriptions: 0, violation: false, nameColor: 0xFFFFFF });
    const stopped = await snapshot();
    await page.waitForTimeout(1200);
    expect(await snapshot()).toEqual(stopped);
  });
  test(`nameplate diagnostic reports a missing surface and native VM fault on ${provider}`, async ({ page }) => {
    test.setTimeout(45_000);
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739' ? route.continue() : route.abort());
    await page.goto(`/?mode=packaged-bridge&provider=${provider}&scenario=packaged-nameplates-probe`);
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, violation: false, cosmeticConnects: 0,
      snapshot: { build: expect.stringMatching(/-np:surface:none:r0:a0:j0$/) } });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-show-surface'));
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ violation: false, cosmeticConnects: 1, nameColor: 0x167FAF,
      snapshot: { build: expect.stringMatching(/-np:active:none:r[1-9]\d*:a[1-9]\d*:j0$/) } });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-fault'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ violation: false,
      snapshot: { build: expect.stringMatching(/-np:failure:E1014:r\d+:a\d+:j0$/) } });
    const result = await snapshot();
    expect(typeof result).toBe('object');
    const build = (result as { snapshot: { build: string } }).snapshot.build;
    expect(build.length).toBeLessThanOrEqual(64);
    expect(build).not.toMatch(/private|PeerA|HarnessSelf/);
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
    await page.waitForTimeout(1200);
    expect(await snapshot()).toEqual(stopped);
  });
  test(`isolated packaged bridge colors desktop-owned FCM peers from first live snapshot on ${provider}`, async ({ page }) => {
    test.setTimeout(55_000);
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739' ? route.continue() : route.abort());
    await page.goto(`/?mode=packaged-bridge&provider=${provider}&scenario=packaged-nameplates`);
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await expect.poll(snapshot, {timeout:15_000}).toMatchObject({isolated:true,active:true,violation:false,cosmeticConnects:1,nameColor:0x167FAF,
      nameplateAttached:true,markerPublications:1,markerPushes:0,
      cosmeticDiagnostic:'cosmetic receiver active names=1 markers=1 plates=1 painted=1'});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-redraw'));
    await expect.poll(snapshot).toMatchObject({violation:false,nameColor:0x167FAF});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-hostile'));
    await expect.poll(snapshot).toMatchObject({violation:false,nameColor:0xFFCC33});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-friendly'));
    await expect.poll(snapshot).toMatchObject({violation:false,nameColor:0x167FAF});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-unready'));
    await expect.poll(snapshot).toMatchObject({violation:false,nameColor:0xFFCC33});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-ready'));
    await expect.poll(snapshot, {timeout:8_000}).toMatchObject({violation:false,nameColor:0xFFCC33,
      cosmeticDiagnostic:expect.stringContaining('cosmetic receiver active')});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-friendly'));
    await expect.poll(snapshot).toMatchObject({violation:false,nameColor:0x167FAF});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('hop'));
    await expect.poll(snapshot, {timeout:15_000}).toMatchObject({rebound:true,violation:false,violationReason:'',nameColor:0xFFCC33});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-friendly'));
    await expect.poll(snapshot, {timeout:8_000}).toMatchObject({rebound:true,violation:false,nameColor:0x167FAF});
    await page.evaluate(() => window.__FCM_SIM__?.packaged('cosmetic-expire'));
    await expect.poll(snapshot, {timeout:12_000}).toMatchObject({violation:false,nameColor:0xFFCC33});
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    expect(stopped).toMatchObject({disposed:true,subscriptions:0,violation:false,nameColor:0xFFCC33});
    await page.waitForTimeout(1200);
    expect(await snapshot()).toEqual(stopped);
  });
}

test('native prototype writes one capsule and streams world changes without storage', async ({ page }) => {
  test.setTimeout(45_000);
  await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
    ? route.continue() : route.abort());
  await page.goto('/?mode=packaged-bridge&provider=xscal&scenario=packaged-native');
  const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
  await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, writes: 1,
    namedWrites: 1, registerCalls: 0, violation: false, snapshot: { environment: 'dev', state: 'active' } });
  await page.evaluate(() => window.__FCM_SIM__?.packaged('loading'));
  await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ writes: 1, snapshot: { state: 'holding' }, violation: false });
  await page.evaluate(() => window.__FCM_SIM__?.packaged('resume'));
  await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ writes: 1, snapshot: { state: 'active' }, violation: false });
  const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
  await page.waitForTimeout(1500);
  expect(await snapshot()).toEqual(stopped);
});

for (const fault of ['throw', 'malformed', 'oversized'] as const) {
  test(`packaged storage diagnostics distinguish ${fault} without exposing payloads`, async ({ page }) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
      ? route.continue() : route.abort());
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await page.goto(`/?mode=packaged-bridge&provider=zfe&scenario=packaged-probe-${fault}`);
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ writes: 0, active: false, violation: false,
      storageDiagnostic: fault === 'throw' ? '__ZFE call E1014' : '__ZFE parse error' });
    expect(JSON.stringify(await snapshot())).not.toContain('private');
    await page.evaluate(() => window.__FCM_SIM__?.packaged('storage-capability'));
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, storageDiagnostic: '__ZFE ready', violation: false });
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    await page.waitForTimeout(1200);
    expect(await snapshot()).toEqual(stopped);
  });
}

for (const scenario of ['packaged-legacy', 'packaged-legacy-unavailable']) {
  test(`ZFE BRG_OBJ fallback requires storage capability and exports through ${scenario}`, async ({ page }) => {
    test.setTimeout(40_000);
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
      ? route.continue() : route.abort());
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await page.goto(`/?mode=packaged-bridge&provider=zfe&scenario=${scenario}`);
    if (scenario === 'packaged-legacy-unavailable') {
      await expect.poll(async () => pollCount(await snapshot()), { timeout: 15_000 }).toBeGreaterThan(5);
      expect(await snapshot()).toMatchObject({ active: false, writes: 0, registered: false, violation: false });
      await page.evaluate(() => window.__FCM_SIM__?.packaged('storage-capability'));
    }
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ isolated: true, active: true,
      registered: true, subscriptions: 8, violation: false, snapshot: { build: expect.any(String), provider: 'zfe',
        environment: 'dev', state: 'active', names: ['PeerA', 'PeerB'] } });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('loading'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ controls: 1, leaves: 0, snapshot: { state: 'holding' } });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('resume'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ controls: 1, leaves: 0, snapshot: { state: 'active' } });
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
    await page.waitForTimeout(1200);
    expect(await snapshot()).toEqual(stopped);
    expect(errors).toEqual([]);
  });
}

test.afterEach(async ({ page }) => {
  await page.evaluate(() => window.__FCM_SIM_TEARDOWN__?.()).catch(() => undefined);
  await expect(page.locator('#ruffle-player')).toHaveCount(0);
});

test('isolated host cannot link production helpers and tests exact packaged bytes', async () => {
  const host = await readFile(new URL('../packaged-bridge.hxml', import.meta.url), 'utf8');
  expect(host).not.toContain('--class-path ..');
  const bytes = await readFile(new URL('../public/FCMServerBridge.swf', import.meta.url));
  expect(bytes.includes(Buffer.from('FcmJson'))).toBe(true);
  expect(bytes.includes(Buffer.from('JsonParser'))).toBe(false);
  const manifest: unknown = JSON.parse(await readFile(new URL('../public/bridge-manifest.json', import.meta.url), 'utf8'));
  expect(manifest).toMatchObject({ target: 'dev', swfSha256: createHash('sha256').update(bytes).digest('hex') });
  const hostBytes = await readFile(new URL('../public/PackagedBridgeHost.swf', import.meta.url));
  // FCMServerBridge is only an assertion string; no other production definitions may be supplied.
  for (const symbol of ['FcmRoster', 'FcmHudRosterReader', 'FcmBridgeState', 'FcmNativeApi', 'FcmBridgeStorage', 'FcmBridgeExport', 'FCMChatWidget']) {
    expect(hostBytes.includes(Buffer.from(symbol)), symbol).toBe(false);
  }
});

test('diagnostic bridge exports bounded timing without a second storage write', async ({ page }) => {
  const source = await readFile(new URL('../../../hudmodloader-bridge/FcmBridgeExport.hx', import.meta.url), 'utf8');
  const version = source.match(/VERSION:String\s*=\s*"([^"]+)"/)?.[1];
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  const buildPattern = new RegExp(`^${version!.replaceAll('.', '\\.')}-c5-perf:p\\d+/\\d+:e\\d+/\\d+:s\\d+/\\d+$`);
  await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
    ? route.continue() : route.abort());
  await page.goto('/?mode=packaged-bridge&provider=xscal&scenario=packaged-perf');
  const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
  await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, violation: false,
    snapshot: { build: expect.stringMatching(buildPattern) } });
  const result = await snapshot() as { writes: number; namedWrites: number; snapshot: { build: string } };
  expect(result.snapshot.build.length).toBeLessThanOrEqual(64);
  expect(result.namedWrites).toBe(result.writes);
  const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
  expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
});

test('xScal coalesces stable roster writes while continuing to poll', async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
    ? route.continue() : route.abort());
  await page.goto('/?mode=packaged-bridge&provider=xscal&scenario=packaged-perf');
  const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot')) as Promise<
    { active: boolean; polls: number; writes: number; violation: boolean; snapshot: { observationSequence: number } } | null>;
  await expect.poll(async () => (await snapshot())?.writes ?? -1, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  const first = await snapshot();
  await page.evaluate(() => window.__FCM_SIM__?.packaged('refresh-roster'));
  await expect.poll(async () => (await snapshot())?.snapshot.observationSequence ?? -1,
    { timeout: 5_000 }).toBeGreaterThan(first!.snapshot.observationSequence);
  await expect.poll(async () => (await snapshot())?.writes ?? -1, { timeout: 5_000 }).toBeGreaterThan(first!.writes);
  const before = await snapshot();
  expect(before).not.toBeNull();
  await page.evaluate(() => window.__FCM_SIM__?.packaged('refresh-roster'));
  await expect.poll(async () => (await snapshot())?.polls ?? -1, { timeout: 4_000 }).toBeGreaterThan(before!.polls);
  expect(await snapshot()).toMatchObject({ active: true, writes: before!.writes, violation: false });
  await expect.poll(async () => (await snapshot())?.writes ?? -1, { timeout: 7_000 }).toBeGreaterThan(before!.writes);
  expect((await snapshot())!.snapshot.observationSequence).toBeGreaterThan(before!.snapshot.observationSequence);
  const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
  expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
});

test('packaged bridge is input and loader-menu silent', async () => {
  const source = await readFile(new URL('../../../hudmodloader-bridge/FCMServerBridge.hx', import.meta.url), 'utf8');
  const bytes = await readFile(new URL('../public/FCMServerBridge.swf', import.meta.url));
  for (const forbidden of ['SharedHUDTools', 'HUDMod::UserEvent', 'ShowMenu', 'CloseMenu']) {
    expect(source, forbidden).not.toContain(forbidden);
    expect(bytes.includes(Buffer.from(forbidden)), forbidden).toBe(false);
  }
});

test('packaged bridge leaves the xScal callback name untouched until xScal attaches', async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
    ? route.continue() : route.abort());
  const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
  await page.goto('/?mode=packaged-bridge&provider=xscal&scenario=packaged-xscal-late');
  await expect.poll(async () => pollCount(await snapshot()), { timeout: 15_000 }).toBeGreaterThan(5);
  expect(await snapshot()).toMatchObject({ active: false, registered: false, stageProviderReserved: false, violation: false });
  await page.evaluate(() => window.__FCM_SIM__?.packaged('storage-capability'));
  await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, registered: true,
    stageProviderReserved: false, violation: false });
});

for (const provider of ['xscal', 'zfe']) {
  for (const boundary of ['getter', 'subscribe']) {
    test(`unload inside native ${boundary} stops ${provider} polling, subscriptions and exports`, async ({ page }) => {
      await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
        ? route.continue() : route.abort());
      const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
      await page.goto(`/?mode=packaged-bridge&provider=${provider}&scenario=packaged-unload-${boundary}`);
      await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ disposed: true, subscriptions: 0, writes: 0, violation: false });
      const stopped = await snapshot();
      await page.waitForTimeout(1200);
      expect(await snapshot()).toEqual(stopped);
    });
  }

  test(`storage failure is bounded and recovers without native chat calls through ${provider}`, async ({ page }) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
      ? route.continue() : route.abort());
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await page.goto(`/?mode=packaged-bridge&provider=${provider}`);
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ active: true, violation: false });
    const before = await snapshot() as { writes: number; snapshot: { sequence: number } };
    await page.evaluate(() => window.__FCM_SIM__?.packaged('storage-fail'));
    await expect.poll(async () => (await snapshot() as { writes: number }).writes, { timeout: 10_000 }).toBeGreaterThan(before.writes + 1);
    expect(await snapshot()).toMatchObject({ violation: false, snapshot: { sequence: before.snapshot.sequence } });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('storage-recover'));
    await expect.poll(async () => (await snapshot() as { snapshot: { sequence: number } }).snapshot.sequence,
      { timeout: 10_000 }).toBeGreaterThan(before.snapshot.sequence);
    expect(await snapshot()).toMatchObject({ active: true, violation: false, controls: 1 });
  });

  test(`loads isolated packaged bridge through ${provider}, exports fresh snapshots and tears down`, async ({ page }) => {
    test.setTimeout(40_000);
    const errors: string[] = [];
    await page.route('**/*', async route => {
      if (new URL(route.request().url()).origin !== 'http://127.0.0.1:41739') {
        errors.push('Unexpected nonlocal request'); await route.abort(); return;
      }
      await route.continue();
    });
    page.on('pageerror', error => errors.push(error.message));
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await page.goto(`/?mode=packaged-bridge&provider=${provider}`);
    await expect(page.locator('#log')).toContainText(`PACKAGED loaded provider=${provider} isolated=true`);
    await expect.poll(snapshot, { timeout: 15_000 }).toMatchObject({ isolated: true, registered: true,
      active: true, controls: 1, subscriptions: 8, acceptedNames: true, violation: false,
      snapshot: { schemaVersion: 1, environment: 'dev', provider, state: 'active', ownName: 'HarnessSelf', names: ['PeerA', 'PeerB'] } });
    if (provider === 'xscal') {
      const named = await snapshot() as { registerCalls: number; namedWrites: number };
      expect(named.registerCalls).toBe(0);
      expect(named.namedWrites).toBeGreaterThan(0);
    }
    await page.evaluate(() => window.__FCM_SIM__?.packaged('loading'));
    // Wait for real production poll ticks, not private-state calls or patched clocks.
    const before: unknown = await snapshot();
    expect(before).toMatchObject({ controls: 1, leaves: 0 });
    await expect.poll(async () => pollCount(await snapshot()), { timeout: 10_000 }).toBeGreaterThan(pollCount(before) + 2);
    expect(await snapshot()).toMatchObject({ controls: 1, leaves: 0 });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('resume'));
    const resumed = pollCount(await snapshot());
    await expect.poll(async () => pollCount(await snapshot()), { timeout: 10_000 }).toBeGreaterThan(resumed + 2);
    await expect.poll(snapshot).toMatchObject({ active: true, controls: 1, leaves: 0, rebound: false });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('hop'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ active: true, controls: 2, leaves: 0,
      rebound: true, acceptedNames: true, violation: false });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('main-menu'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ active: false, controls: 2, leaves: 1 });
    const stopped = await page.evaluate(() => window.__FCM_SIM__?.packaged('unload'));
    expect(stopped).toMatchObject({ disposed: true, subscriptions: 0, violation: false });
    // Observe more than two production 500 ms timer periods after removal.
    await page.waitForTimeout(1200);
    expect(await snapshot()).toEqual(stopped);
    expect(errors).toEqual([]);
  });

  test(`rejects unready cross-domain roster and recovers through ${provider}`, async ({ page }) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:41739'
      ? route.continue() : route.abort());
    const snapshot = () => page.evaluate(() => window.__FCM_SIM__?.packaged('snapshot'));
    await page.goto(`/?mode=packaged-bridge&provider=${provider}&scenario=packaged-unready`);
    await expect(page.locator('#log')).toContainText(`PACKAGED loaded provider=${provider} isolated=true`);
    await expect.poll(async () => pollCount(await snapshot()), { timeout: 15_000 }).toBeGreaterThan(5);
    expect(await snapshot()).toMatchObject({ registered: true, subscriptions: 8, controls: 0, active: false, violation: false });
    await page.evaluate(() => window.__FCM_SIM__?.packaged('resume'));
    await expect.poll(snapshot, { timeout: 10_000 }).toMatchObject({ controls: 1, active: true, acceptedNames: true, violation: false });
  });
}
