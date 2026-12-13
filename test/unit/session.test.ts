import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import type { Page } from 'playwright-core';
import { clickForResponse, exactly, waitForButton } from '../../src/browser/buttons.js';
import { pollUntil, waitForCollected } from '../../src/browser/capture.js';
import type { CollectedResponse } from '../../src/browser/capture.js';
import { localeFrom, regionFor } from '../../src/browser/config.js';
import { idleTimer } from '../../src/browser/idle.js';
import { parseLockTarget, profileLockHolder } from '../../src/profile-lock.js';
import { explainProfileInUse } from '../../src/tools/status.js';
import { clickIn, fakeButton, FakeEl } from '../helpers/fake-dom.js';

test('localeFrom: valid tags canonicalise, unset uses the fallback, invalid throws', () => {
  assert.equal(localeFrom('en-MY', 'id-ID'), 'en-MY');
  assert.equal(localeFrom(undefined, 'id-ID'), 'id-ID');
  assert.equal(localeFrom('  ', 'id-ID'), 'id-ID');
  // "id_ID" is how many systems spell it; Intl rejects the underscore, and a
  // bad locale would make every later number format throw anyway.
  assert.throws(() => localeFrom('id_ID', 'id-ID'), /not a valid locale/);
  assert.throws(() => localeFrom('not a locale', 'en-MY'), /not a valid locale/);
});

test('regionFor: tokopedia.com domains get Indonesian locale/timezone/currency', () => {
  const expected = { locale: 'id-ID', timezone: 'Asia/Jakarta', currency: 'IDR' };
  assert.deepEqual(regionFor('www.tokopedia.com'), expected);
  assert.deepEqual(regionFor('tokopedia.com'), expected);
});

test('regionFor: any non-Tokopedia domain is rejected', () => {
  assert.throws(() => regionFor('shopee.co.id'), /Unsupported VERDANZE_DOMAIN/);
  assert.throws(() => regionFor('tokopedia.com.evil.example'), /Unsupported VERDANZE_DOMAIN/);
  assert.throws(() => regionFor('example.com'), /Unsupported VERDANZE_DOMAIN/);
});

test('clickButton: matches by text or aria-label, ignoring case', async () => {
  const byText = fakeButton('  Tambah ke Keranjang ');
  const byLabel = fakeButton('', { 'aria-label': 'Increase' });
  assert.equal(await clickIn([byText, byLabel], 'add to cart|tambah ke keranjang'), true);
  assert.equal(await clickIn([byText, byLabel], '^(increase|tambah)$'), true);
  assert.deepEqual([byText.clicks, byLabel.clicks], [1, 1]);
});

test('clickButton: an exact label does not match a longer or regex-like one', async () => {
  const large = fakeButton('L (Large)');
  const l = fakeButton('L');
  assert.equal(await clickIn([large, l], exactly('L')), true);
  assert.deepEqual([large.clicks, l.clicks], [0, 1]);
  assert.equal(await clickIn([l], exactly('L (Large)')), false);
  assert.equal(await clickIn([large], exactly('L (Large)')), true);
});

test('clickButton: an exact label keeps its case, since "M" and "m" can be two options', async () => {
  const upper = fakeButton('M');
  const lower = fakeButton('m');
  assert.equal(await clickIn([upper, lower], exactly('m')), true);
  assert.deepEqual([upper.clicks, lower.clicks], [0, 1]);
  assert.equal(await clickIn([upper], exactly('m')), false);
  assert.equal(await clickIn([upper], exactly('S', 'M')), true);
});

test('clickButton: leaves a disabled or missing button alone', async () => {
  const soldOut = fakeButton('Biru', { 'aria-disabled': 'true' });
  const disabled = fakeButton('Merah', {}, true);
  assert.equal(await clickIn([soldOut, disabled], exactly('Biru')), false);
  assert.equal(await clickIn([soldOut, disabled], exactly('Merah')), false);
  assert.equal(await clickIn([soldOut, disabled], exactly('Hijau')), false);
  assert.deepEqual([soldOut.clicks, disabled.clicks], [0, 0]);
});

test('idleTimer: fires once the last call has been settled for the idle period', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let idles = 0;
    const track = idleTimer(1000, () => idles++);

    let finishSlow!: () => void;
    const slow = track(() => new Promise<void>((resolve) => (finishSlow = resolve)));
    await track(async () => {});
    mock.timers.tick(5000);
    assert.equal(idles, 0, 'never while a call is still in flight');

    finishSlow();
    await slow;
    mock.timers.tick(999);
    await track(async () => {});
    mock.timers.tick(999);
    assert.equal(idles, 0, 'a new call restarts the countdown');
    mock.timers.tick(1);
    assert.equal(idles, 1);
  } finally {
    mock.timers.reset();
  }
});

test('idleTimer: a failed call still counts as finished, and 0 never fires', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let idles = 0;
    const track = idleTimer(1000, () => idles++);
    await assert.rejects(
      track(() => Promise.reject(new Error('boom'))),
      /boom/,
    );
    mock.timers.tick(1000);
    assert.equal(idles, 1);

    const never = idleTimer(0, () => idles++);
    await never(async () => {});
    mock.timers.tick(10 ** 9);
    assert.equal(idles, 1);
  } finally {
    mock.timers.reset();
  }
});

test('parseLockTarget: host may contain dashes; junk is rejected', () => {
  assert.deepEqual(parseLockTarget('my-mac-book.local:+4242'), {
    host: 'my-mac-book.local',
    pid: 4242,
  });
  assert.deepEqual(parseLockTarget('127.0.1.1:+1076386'), {
    host: '127.0.1.1',
    pid: 1076386,
  });
  assert.equal(parseLockTarget('nohyphen'), null);
  assert.equal(parseLockTarget('host-abc'), null);
  assert.equal(parseLockTarget('-12'), null);
  assert.equal(parseLockTarget('host:+abc'), null);
});

test('a failure is blamed on a busy profile only when the browser could not start', async () => {
  const fail = async (): Promise<string> => {
    throw new Error('page.goto: Timeout 60000ms exceeded');
  };
  const holder = () => ({ host: 'laptop', pid: 4242 });
  // Our own browser is up, so the lock is ours: the real error has to surface.
  await assert.rejects(() => explainProfileInUse(fail, () => true, holder), /Timeout 60000ms/);
  // The launch failed and another process holds the profile.
  const text = await explainProfileInUse(fail, () => false, holder);
  assert.match(text, /already in use by another process \(pid 4242\)/);
  await assert.rejects(
    () =>
      explainProfileInUse(
        fail,
        () => false,
        () => null,
      ),
    /Timeout/,
  );
});

test('waitForCollected: waits for a response while ticking, and checks at once with no time to wait', async () => {
  const got: CollectedResponse[] = [];
  const arrives = setTimeout(() => got.push({ url: 'u', postData: '', json: 1 }), 40);
  let ticks = 0;
  const tick = async (): Promise<void> => void ticks++;
  assert.equal(await waitForCollected(got, (c) => c.length > 0, 2000, tick), true);
  assert.ok(ticks >= 1);
  clearTimeout(arrives);
  assert.equal(await waitForCollected([], (c) => c.length > 0, 0), false);
  assert.equal(await waitForCollected(got, (c) => c.length > 0, 0), true);
});

test('pollUntil: resolves on success and times out', async () => {
  let calls = 0;
  assert.equal(await pollUntil(async () => ++calls >= 3, { timeoutMs: 1000, intervalMs: 5 }), true);
  assert.equal(calls, 3);
  assert.equal(await pollUntil(async () => false, { timeoutMs: 30, intervalMs: 10 }), false);
});

test('buttons: waitForButton, clickForResponse success, miss and timeout', async () => {
  const btn = new FakeEl('button', {}, ['Add to Cart']);
  const body = new FakeEl('body', {}, [btn]);
  (globalThis as { document?: unknown }).document = body;
  const resp = { url: () => 'https://x/api/v4/cart/add_to_cart' };
  const page = {
    evaluate: async (fn: (arg: never) => unknown, arg: never) => fn(arg),
    waitForFunction: async (fn: (arg: never) => unknown, arg: never) => {
      if (!fn(arg)) throw new Error('timeout');
      return {};
    },
    waitForResponse: async (pred: (r: unknown) => boolean) => {
      if (!pred(resp)) throw new Error('no match');
      return resp;
    },
  } as unknown as Page;
  try {
    assert.equal(await waitForButton(page, 'add to cart'), true);
    assert.equal(await waitForButton(page, 'nope'), false);
    const got = await clickForResponse(page, 'add to cart', 'add_to_cart', 1000, 1);
    assert.ok(got && got.url().includes('add_to_cart'));
    assert.equal(await clickForResponse(page, 'missing', 'add_to_cart', 1000, 1), undefined);
    const slowPage = { ...page, waitForResponse: async () => { throw new Error('Timeout 1000ms exceeded'); } } as unknown as Page;
    assert.equal(await clickForResponse(slowPage, 'add to cart', 'add_to_cart', 1000, 1), null);
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});

test('profileLockHolder: alive pid holds, dead pid and missing lock are free', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'verdanze-lock-test-'));
  try {
    assert.equal(profileLockHolder(dir), null);
    symlinkSync(`127.0.1.1:+${process.pid}`, path.join(dir, 'lock'));
    assert.deepEqual(profileLockHolder(dir), { host: '127.0.1.1', pid: process.pid });
    rmSync(path.join(dir, 'lock'));
    const dead = spawnSync(process.execPath, ['-e', '']);
    symlinkSync(`127.0.1.1:+${dead.pid}`, path.join(dir, 'lock'));
    assert.equal(profileLockHolder(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('daemon client: attaches to a live daemon, surfaces errors, rejects pending on close', async () => {
  const prevHome = process.env.HOME;
  const home = mkdtempSync(path.join(os.tmpdir(), 'verdanze-dclient-test-'));
  process.env.HOME = home;
  const server = net.createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    // Like the real daemon: a client that vanishes mid-reply is not an error.
    sock.on('error', () => {});
    sock.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line) as { id: number; params?: { name?: string } };
        if (req.params?.name === 'boom') {
          sock.write(JSON.stringify({ id: req.id, error: { message: 'kaboom' } }) + '\n');
        } else if (req.params?.name !== 'hang') {
          sock.write(
            JSON.stringify({
              id: req.id,
              result: { content: [{ type: 'text', text: 'ok' }], structuredContent: { n: 1 } },
            }) + '\n',
          );
        }
      }
    });
  });
  try {
    const { callDaemon, closeDaemonConnection, ensureDaemon, DAEMON_SOCKET_PATH } =
      await import('../../src/daemon-client.js');
    mkdirSync(path.dirname(DAEMON_SOCKET_PATH), { recursive: true });
    await new Promise<void>((r) => server.listen(DAEMON_SOCKET_PATH, r));
    await ensureDaemon();
    const ok = await callDaemon('whatever', {});
    assert.equal((ok.structuredContent as { n: number }).n, 1);
    await assert.rejects(() => callDaemon('boom', {}), /kaboom/);
    const hanging = callDaemon('hang', {});
    closeDaemonConnection();
    await assert.rejects(hanging, /client shutting down/);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  }
});
